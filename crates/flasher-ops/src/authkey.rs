use std::time::Duration;

use reqwest::{RequestBuilder, StatusCode};
use serde::de::DeserializeOwned;
use serde::Deserialize;

pub const HEADSCALE_PREFIX: &str = "hskey-";
pub const TAILSCALE_PREFIX: &str = "tskey-";
const HEADSCALE_API_PREFIX: &str = "hskey-api-";
const TAILSCALE_API_PREFIX: &str = "tskey-api-";
const TAILSCALE_KEYS_URL: &str = "https://api.tailscale.com/api/v2/tailnet/-/keys";
const KEY_LIFETIME_DAYS: i64 = 90;
const TIMEOUT: Duration = Duration::from_secs(15);

pub fn is_headscale_api_key(key: &str) -> bool {
    key.trim().starts_with(HEADSCALE_API_PREFIX)
}

pub fn is_api_key(key: &str) -> bool {
    is_headscale_api_key(key) || key.trim().starts_with(TAILSCALE_API_PREFIX)
}

const TAILSCALE_KEY_ON_HEADSCALE: &str = "A Tailscale key only works with Tailscale, not a self-hosted control server — leave out the control server, or use a Headscale key (hskey-…)";
const HEADSCALE_KEY_ON_TAILSCALE: &str = "A Headscale key needs the Headscale control server URL";

pub fn provider_mismatch(control_server: &str, key: &str) -> Option<&'static str> {
    let key = key.trim();
    let self_hosted = !control_server.trim().is_empty();
    match (
        self_hosted,
        key.starts_with(TAILSCALE_PREFIX),
        key.starts_with(HEADSCALE_PREFIX),
    ) {
        (true, true, _) => Some(TAILSCALE_KEY_ON_HEADSCALE),
        (false, _, true) => Some(HEADSCALE_KEY_ON_TAILSCALE),
        _ => None,
    }
}

#[derive(Deserialize)]
struct User {
    id: String,
    name: String,
}

#[derive(Deserialize)]
struct Users {
    users: Vec<User>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeadscaleCreated {
    pre_auth_key: AuthKey,
}

#[derive(Deserialize)]
struct AuthKey {
    key: String,
}

async fn call<T: DeserializeOwned>(
    service: &str,
    request: RequestBuilder,
    api_key: &str,
    refused: &str,
) -> Result<T, String> {
    let response = request
        .bearer_auth(api_key.trim())
        .timeout(TIMEOUT)
        .send()
        .await
        .map_err(|e| {
            if e.is_connect() || e.is_timeout() {
                format!("Couldn't reach {service} — check the address and that this computer is online.")
            } else {
                format!("Couldn't reach {service}: {e}")
            }
        })?;
    match response.status() {
        StatusCode::UNAUTHORIZED => Err(refused.to_string()),
        status if !status.is_success() => Err(format!(
            "{service} answered {status}: {}",
            response.text().await.unwrap_or_default()
        )),
        _ => response
            .json()
            .await
            .map_err(|e| format!("Unexpected answer from {service}: {e}")),
    }
}

fn headscale_request(user_id: &str, now: chrono::DateTime<chrono::Utc>) -> serde_json::Value {
    serde_json::json!({
        "user": user_id,
        "reusable": false,
        "ephemeral": false,
        "expiration": (now + chrono::Duration::days(KEY_LIFETIME_DAYS)).to_rfc3339(),
    })
}

fn tailscale_request() -> serde_json::Value {
    serde_json::json!({
        "capabilities": {
            "devices": {
                "create": { "reusable": false, "ephemeral": false, "preauthorized": true }
            }
        },
        "expirySeconds": chrono::Duration::days(KEY_LIFETIME_DAYS).num_seconds(),
        "description": "Aircast Flasher",
    })
}

const HEADSCALE_REFUSED: &str = "Headscale refused the API key — it may have expired. Make a new one with `headscale apikeys create --expiration 365d`.";

fn headscale_base(control_server: &str) -> &str {
    control_server.trim().trim_end_matches('/')
}

async fn list_headscale_users(control_server: &str, api_key: &str) -> Result<Vec<User>, String> {
    let base = headscale_base(control_server);
    call::<Users>(
        "Headscale",
        crate::http().get(format!("{base}/api/v1/user")),
        api_key,
        HEADSCALE_REFUSED,
    )
    .await
    .map(|users| users.users)
}

pub async fn headscale_users(control_server: &str, api_key: &str) -> Result<Vec<String>, String> {
    list_headscale_users(control_server, api_key)
        .await
        .map(|users| users.into_iter().map(|u| u.name).collect())
}

async fn mint_headscale(control_server: &str, api_key: &str, user: &str) -> Result<String, String> {
    let base = headscale_base(control_server);
    let user = user.trim();
    let id = list_headscale_users(control_server, api_key)
        .await?
        .into_iter()
        .find(|u| u.name == user)
        .map(|u| u.id)
        .ok_or_else(|| format!("Headscale has no user named \"{user}\""))?;
    let created: HeadscaleCreated = call(
        "Headscale",
        crate::http()
            .post(format!("{base}/api/v1/preauthkey"))
            .json(&headscale_request(&id, chrono::Utc::now())),
        api_key,
        HEADSCALE_REFUSED,
    )
    .await?;
    Ok(created.pre_auth_key.key)
}

async fn mint_tailscale(api_key: &str) -> Result<String, String> {
    let created: AuthKey = call(
        "Tailscale",
        crate::http()
            .post(TAILSCALE_KEYS_URL)
            .json(&tailscale_request()),
        api_key,
        "Tailscale refused the API access token — tokens last at most 90 days. Generate a new one at https://login.tailscale.com/admin/settings/keys (Generate access token).",
    )
    .await?;
    Ok(created.key)
}

pub async fn resolve(control_server: &str, key: &str, user: &str) -> Result<String, String> {
    let key = key.trim();
    match provider_mismatch(control_server, key) {
        Some(problem) => Err(problem.to_string()),
        None if key.starts_with(HEADSCALE_API_PREFIX) => {
            mint_headscale(control_server, key, user).await
        }
        None if key.starts_with(TAILSCALE_API_PREFIX) => mint_tailscale(key).await,
        None => Ok(key.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_api_keys_mint() {
        assert!(is_api_key(" hskey-api-abc-def"));
        assert!(is_api_key("tskey-api-abc-def"));
        assert!(!is_api_key("hskey-auth-abc-def"));
        assert!(!is_api_key("tskey-auth-abc"));
    }

    #[test]
    fn headscale_keys_are_one_time_and_outlive_the_trip_to_first_boot() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-11-03T12:00:00Z")
            .unwrap()
            .to_utc();
        let body = headscale_request("1", now);
        assert_eq!(body["user"], "1");
        assert_eq!(body["reusable"], false);
        assert_eq!(body["ephemeral"], false);
        assert_eq!(body["expiration"], "2027-02-01T12:00:00+00:00");
    }

    #[test]
    fn tailscale_keys_are_one_time_preapproved_and_last_ninety_days() {
        let body = tailscale_request();
        let create = &body["capabilities"]["devices"]["create"];
        assert_eq!(create["reusable"], false);
        assert_eq!(create["ephemeral"], false);
        assert_eq!(create["preauthorized"], true);
        assert_eq!(body["expirySeconds"], 7_776_000);
    }

    #[tokio::test]
    async fn pre_auth_keys_pass_through_and_mismatched_api_keys_are_refused() {
        assert_eq!(
            resolve("", " tskey-auth-abc ", "").await,
            Ok("tskey-auth-abc".to_string())
        );
        assert_eq!(
            resolve("https://hs.example.com", "hskey-auth-abc", "").await,
            Ok("hskey-auth-abc".to_string())
        );
        assert!(resolve("", "hskey-api-abc-def", "pilots")
            .await
            .unwrap_err()
            .contains("control server URL"));
        assert!(resolve("https://hs.example.com", "tskey-api-abc", "")
            .await
            .unwrap_err()
            .contains("only works with Tailscale"));
    }

    #[test]
    fn a_key_must_belong_to_the_control_server_it_is_sent_to() {
        let headscale = "https://hs.example.com";
        assert!(provider_mismatch(headscale, " tskey-api-abc")
            .unwrap()
            .contains("only works with Tailscale"));
        assert!(provider_mismatch(headscale, "tskey-auth-abc")
            .unwrap()
            .contains("only works with Tailscale"));
        assert!(provider_mismatch(" ", "hskey-auth-abc")
            .unwrap()
            .contains("control server URL"));
        assert_eq!(provider_mismatch(headscale, "hskey-api-abc"), None);
        assert_eq!(provider_mismatch("", "tskey-api-abc"), None);
        assert_eq!(provider_mismatch(headscale, "0123456789abcdef"), None);
    }
}

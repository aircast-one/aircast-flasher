use std::time::Duration;

use serde::{Deserialize, Serialize};

const STATUS_TIMEOUT: Duration = Duration::from_secs(5);
const CHECK_TIMEOUT: Duration = Duration::from_secs(90);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(20);

const UNREACHABLE: &str = "Couldn't reach the drone — check it is powered on and on your network";
const TOO_OLD: &str =
    "This drone's aircastd is too old to update from here — update it from its device page";

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Software {
    pub version: String,
    pub candidate: String,
    pub channel: String,
    pub available: bool,
    pub phase: String,
    pub check_error: String,
}

#[derive(Deserialize)]
struct Refusal {
    error: String,
}

async fn answered(
    request: reqwest::RequestBuilder,
    timeout: Duration,
) -> Result<reqwest::Response, String> {
    let response = request
        .timeout(timeout)
        .send()
        .await
        .map_err(|_| UNREACHABLE.to_string())?;
    match response.status() {
        status if status.is_success() => Ok(response),
        reqwest::StatusCode::NOT_FOUND => Err(TOO_OLD.to_string()),
        status => Err(response
            .json::<Refusal>()
            .await
            .map(|refusal| refusal.error)
            .unwrap_or_else(|_| format!("The drone answered {status}"))),
    }
}

async fn software(response: reqwest::Response) -> Result<Software, String> {
    response
        .json::<Software>()
        .await
        .map_err(|_| "The drone's update answer made no sense — try again".to_string())
}

pub async fn status(url: &str) -> Result<Software, String> {
    software(
        answered(
            crate::http().get(format!("{url}/api/v1/update")),
            STATUS_TIMEOUT,
        )
        .await?,
    )
    .await
}

pub async fn check(url: &str) -> Result<Software, String> {
    software(
        answered(
            crate::http().post(format!("{url}/api/v1/update/check")),
            CHECK_TIMEOUT,
        )
        .await?,
    )
    .await
}

pub async fn install(url: &str) -> Result<(), String> {
    answered(
        crate::http().post(format!("{url}/api/v1/update")),
        INSTALL_TIMEOUT,
    )
    .await
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn serve(status: &'static str, body: &'static str) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf).await;
                let reply = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(reply.as_bytes()).await;
            }
        });
        url
    }

    #[tokio::test]
    async fn a_drone_reports_the_update_waiting_for_it() {
        let url = serve(
            "200 OK",
            r#"{"version":"v0.4.6-rc.82","candidate":"v0.4.6-rc.90","channel":"testing","available":true}"#,
        )
        .await;
        assert_eq!(
            status(&url).await.unwrap(),
            Software {
                version: "v0.4.6-rc.82".into(),
                candidate: "v0.4.6-rc.90".into(),
                channel: "testing".into(),
                available: true,
                ..Software::default()
            }
        );
    }

    #[tokio::test]
    async fn an_armed_drone_s_refusal_is_passed_on_in_its_own_words() {
        let url = serve("409 Conflict", r#"{"error":"the vehicle is armed"}"#).await;
        assert_eq!(install(&url).await.unwrap_err(), "the vehicle is armed");
    }

    #[tokio::test]
    async fn a_failed_check_says_why() {
        let url = serve(
            "422 Unprocessable Entity",
            r#"{"error":"Could not reach the update server."}"#,
        )
        .await;
        assert_eq!(
            check(&url).await.unwrap_err(),
            "Could not reach the update server."
        );
    }

    #[tokio::test]
    async fn an_aircastd_without_the_update_api_is_too_old() {
        let url = serve("404 Not Found", "").await;
        assert_eq!(status(&url).await.unwrap_err(), TOO_OLD);
        assert_eq!(install(&url).await.unwrap_err(), TOO_OLD);
    }

    #[tokio::test]
    async fn a_drone_that_is_off_is_unreachable() {
        assert_eq!(status("http://127.0.0.1:1").await.unwrap_err(), UNREACHABLE);
    }
}

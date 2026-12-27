use serde::Deserialize;

use crate::extensions::{community_package, ExtensionOffer, ON_EVERY_IMAGE};

const MAX_ZIP: u64 = 50 << 20;

#[derive(Deserialize)]
struct Catalog {
    extensions: Vec<Entry>,
}

#[derive(Deserialize)]
#[serde(default)]
#[derive(Default)]
struct Entry {
    id: String,
    package: String,
    version: String,
    name: String,
    author: String,
    summary: String,
    category: String,
    icon: String,
    permissions: Vec<String>,
    packages: Vec<String>,
    official: bool,
    sha256: String,
    size: u64,
}

fn entries(catalog: &str) -> Result<Vec<Entry>, String> {
    serde_json::from_str::<Catalog>(catalog)
        .map(|catalog| catalog.extensions)
        .map_err(|_| "the extension store sent something Flasher can't read".to_string())
}

pub fn found(catalog: &str) -> Result<Vec<String>, String> {
    entries(catalog).map(|all| all.into_iter().map(|entry| entry.id).collect())
}

pub fn community(catalog: &str) -> Result<Vec<ExtensionOffer>, String> {
    entries(catalog).map(|all| {
        all.into_iter()
            .filter(|entry| {
                !entry.official
                    && community_package(&entry.id).as_ref() == Some(&entry.package)
                    && semver::Version::parse(&entry.version).is_ok()
                    && entry.sha256.len() == 64
                    && entry.sha256.bytes().all(|b| b.is_ascii_hexdigit())
                    && entry.size <= MAX_ZIP
            })
            .map(|entry| ExtensionOffer {
                needs_internet: entry
                    .packages
                    .iter()
                    .any(|name| !ON_EVERY_IMAGE.contains(&name.as_str())),
                id: entry.id,
                package: entry.package,
                name: entry.name,
                summary: entry.summary,
                category: entry.category,
                icon: entry.icon,
                version: entry.version,
                size: entry.size,
                author: Some(entry.author),
                permissions: entry.permissions,
                setup: Vec::new(),
                debs: Vec::new(),
                zip_sha256: Some(entry.sha256.to_ascii_lowercase()),
            })
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn catalog(changes: serde_json::Value) -> String {
        let mut entry = serde_json::json!({
            "id": "@jane/thermal-view", "package": "ext-jane.thermal-view", "version": "1.0.0", "name": "Thermal view", "author": "Jane Doe",
            "permissions": ["Use the cameras"], "packages": ["python3"], "official": false,
            "sha256": "A".repeat(64), "size": 900,
        });
        entry
            .as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        serde_json::json!({ "extensions": [entry] }).to_string()
    }

    #[test]
    fn a_community_extension_is_offered_with_its_author_and_what_it_may_do() {
        let offer = community(&catalog(serde_json::json!({})))
            .unwrap()
            .remove(0);
        assert_eq!(offer.id, "@jane/thermal-view");
        assert_eq!(offer.package, "ext-jane.thermal-view");
        assert_eq!(offer.author.as_deref(), Some("Jane Doe"));
        assert_eq!(offer.permissions, ["Use the cameras"]);
        assert_eq!(offer.zip_sha256, Some("a".repeat(64)));
        assert!(!offer.needs_internet);
        let more = catalog(serde_json::json!({ "packages": ["python3-numpy"] }));
        assert!(community(&more).unwrap()[0].needs_internet);
    }

    #[test]
    fn entries_that_cannot_go_on_a_card_are_left_out() {
        [
            serde_json::json!({ "official": true }),
            serde_json::json!({ "id": "@jane/../../boot", "package": "ext-jane.../../boot" }),
            serde_json::json!({ "package": "ext-jane.../../boot" }),
            serde_json::json!({ "package": "ext-john.thermal-view" }),
            serde_json::json!({ "id": "@aircast/flightlog", "package": "aircast-flightlog" }),
            serde_json::json!({ "version": "../1" }),
            serde_json::json!({ "sha256": "abc" }),
            serde_json::json!({ "size": MAX_ZIP + 1 }),
        ]
        .into_iter()
        .for_each(|changes| {
            assert_eq!(
                community(&catalog(changes.clone())),
                Ok(vec![]),
                "{changes}"
            )
        });
        assert!(community("<html>").is_err());
    }

    #[test]
    fn a_search_answers_with_ids_in_the_stores_order() {
        assert_eq!(
            found(r#"{"extensions":[{"id":"@jane/b"},{"id":"@aircast/a"}]}"#),
            Ok(vec!["@jane/b".to_string(), "@aircast/a".to_string()])
        );
    }
}

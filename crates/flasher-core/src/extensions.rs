use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::aircastd::write_to_card;
use crate::apt::Deb;
use crate::engine::BlockDevice;

pub const REMOTE_ACCESS: &str = "@aircast/tailscale";
const REMOTE_ACCESS_PACKAGE: &str = "aircast-tailscale";
const OURS: &str = "aircast";

const CARD_DIR: &str = "aircast-extensions";
const CARD_SUPPORT: &str = "aircast-card-extensions";
pub(crate) const ON_EVERY_IMAGE: [&str; 5] =
    ["aircastd", "bash", "ca-certificates", "python3", "systemd"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionOffer {
    pub id: String,
    #[serde(skip)]
    pub package: String,
    pub name: String,
    pub summary: String,
    pub category: String,
    pub icon: String,
    pub version: String,
    pub size: u64,
    pub needs_internet: bool,
    pub author: Option<String>,
    pub permissions: Vec<String>,
    pub setup: Vec<SetupField>,
    #[serde(skip)]
    pub debs: Vec<Deb>,
    #[serde(skip)]
    pub zip_sha256: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SetupField {
    pub name: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub value: String,
    pub placeholder: String,
    pub hint: String,
    pub required: bool,
    pub options: Vec<SetupOption>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetupOption {
    pub value: String,
    pub label: String,
}

pub type SetupValues = BTreeMap<String, String>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardPackage {
    pub file: String,
    pub sha256: String,
    pub deb: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardExtension {
    pub name: String,
    pub packages: Vec<CardPackage>,
    pub settings: Option<CardFile>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardFile {
    pub file: String,
    pub contents: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionOutcome {
    pub name: String,
    pub skipped: Option<String>,
}

#[derive(Deserialize)]
struct Manifest {
    name: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    icon: String,
    #[serde(default)]
    setup: Vec<SetupField>,
}

pub fn community_package(id: &str) -> Option<String> {
    let (owner, name) = id.strip_prefix('@')?.split_once('/')?;
    (owner != OURS && is_name(owner) && is_name(name)).then(|| format!("ext-{owner}.{name}"))
}

fn public_name(package: &str) -> Option<String> {
    let (owner, name) = match package.strip_prefix("ext-") {
        Some(community) => community.split_once('.')?,
        None => (OURS, package.strip_prefix("aircast-")?),
    };
    Some(format!("@{owner}/{name}"))
}

fn is_name(part: &str) -> bool {
    part.starts_with(|c: char| c.is_ascii_lowercase())
        && part.split('-').all(|word| {
            !word.is_empty()
                && word
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

pub fn offers(index: &str) -> Option<Vec<ExtensionOffer>> {
    let debs = crate::apt::newest(index, |_| true);
    debs.iter()
        .any(|deb| deb.name == "aircastd" && deb.names("Provides").contains(&CARD_SUPPORT))
        .then(|| debs.iter().filter_map(|deb| offer(deb, &debs)).collect())
}

fn offer(deb: &Deb, debs: &[Deb]) -> Option<ExtensionOffer> {
    let manifest: Manifest = serde_json::from_str(deb.field("Aircast-Manifest")?).ok()?;
    let needs: Vec<&str> = deb
        .names("Depends")
        .into_iter()
        .filter(|name| !ON_EVERY_IMAGE.contains(name))
        .collect();
    let companions: Vec<Deb> = debs
        .iter()
        .filter(|other| needs.contains(&other.name.as_str()))
        .cloned()
        .collect();
    let carried = [vec![deb.clone()], companions].concat();
    Some(ExtensionOffer {
        id: public_name(&deb.name)?,
        package: deb.name.clone(),
        name: manifest.name,
        summary: manifest.summary,
        category: manifest.category,
        icon: manifest.icon,
        version: deb.version.to_string(),
        size: carried.iter().map(|deb| deb.size).sum(),
        needs_internet: carried.len() <= needs.len(),
        author: None,
        permissions: Vec::new(),
        setup: manifest.setup,
        debs: carried,
        zip_sha256: None,
    })
}

pub fn card_settings(
    offer: &ExtensionOffer,
    given: &SetupValues,
) -> Result<Option<CardFile>, String> {
    let name = &offer.name;
    if let Some(unknown) = given
        .keys()
        .find(|key| !offer.setup.iter().any(|field| &field.name == *key))
    {
        return Err(format!("{name} has no setting called {unknown}"));
    }
    let values = offer
        .setup
        .iter()
        .map(|field| {
            let value = given.get(&field.name).unwrap_or(&field.value).trim();
            let offered = field.options.is_empty()
                || field.options.iter().any(|option| option.value == value);
            match (value.is_empty(), offered) {
                (true, _) if field.required => Err(format!("{name} needs {}", field.label)),
                (false, false) => Err(format!("{name} can't use {value} for {}", field.label)),
                _ => Ok((field.name.clone(), value.to_string())),
            }
        })
        .collect::<Result<SetupValues, String>>()?;
    let changed = offer
        .setup
        .iter()
        .any(|field| values[&field.name] != field.value);
    changed
        .then(|| {
            serde_json::to_string(&values)
                .map(|contents| CardFile {
                    file: format!("{}.json", offer.package),
                    contents,
                })
                .map_err(|e| format!("couldn't encode the {name} settings: {e}"))
        })
        .transpose()
}

pub fn card_file(extension: &str, package: &str) -> String {
    match package == extension {
        true => format!("{extension}.deb"),
        false => format!("{extension}_{package}.deb"),
    }
}

pub(crate) fn unreachable_without(
    extension: &CardExtension,
    outcome: &ExtensionOutcome,
) -> Option<String> {
    let carries = card_file(REMOTE_ACCESS_PACKAGE, REMOTE_ACCESS_PACKAGE);
    outcome
        .skipped
        .as_ref()
        .filter(|_| extension.packages.iter().any(|p| p.file == carries))
        .map(|why| fight_mode_needs_it(why))
}

pub fn fight_mode_needs_it(why: &str) -> String {
    format!("No-trace mode needs Tailscale on the card, or nothing could reach the drone: {why}")
}

pub(crate) fn add_to_card(
    device: &mut dyn BlockDevice,
    first_block: &[u8],
    extension: &CardExtension,
) -> Result<ExtensionOutcome, String> {
    write_to_card(
        device,
        first_block,
        &extension.name,
        CARD_DIR,
        &extension.packages,
        extension.settings.as_ref(),
    )
    .map(|skipped| ExtensionOutcome {
        name: extension.name.clone(),
        skipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stanza(name: &str, version: &str, extra: &str) -> String {
        format!(
            "Package: {name}\nVersion: {version}\nArchitecture: arm64\nSize: 1000\nFilename: pool/{name}_{version}.deb\nSHA256: {}\n{extra}\n",
            "a".repeat(64)
        )
    }

    fn index(aircastd: &str) -> String {
        [
            stanza("aircastd", "1.1.0", aircastd),
            stanza("aircast-flightlog", "1.0.0", "Depends: aircastd\nAircast-Manifest: {\"name\":\"Old\"}\n"),
            stanza("aircast-flightlog", "1.0.1", "Depends: aircastd\nAircast-Manifest: {\"name\":\"Flight log\",\"summary\":\"Keeps flights.\",\"category\":\"Records\",\"icon\":\"<svg/>\"}\n"),
            stanza("aircast-tailscale", "1.0.0", "Depends: aircastd, tailscale (>= 1.100)\nAircast-Manifest: {\"name\":\"Tailscale\"}\n"),
            stanza("aircast-detect", "1.0.0~rc.4", "Depends: aircastd, python3, python3-opencv\nAircast-Manifest: {\"name\":\"Object detection\"}\n"),
            stanza("tailscale", "1.106.6", "Depends: iptables\n"),
            stanza("aircast-tool", "1.0.0", ""),
        ]
        .join("\n")
    }

    #[test]
    fn the_newest_of_each_extension_is_offered_with_the_packages_it_needs() {
        let offers = offers(&index("Provides: aircast-card-extensions\n")).unwrap();
        let seen: Vec<(&str, &str, u64, bool)> = offers
            .iter()
            .map(|o| {
                (
                    o.name.as_str(),
                    o.version.as_str(),
                    o.size,
                    o.needs_internet,
                )
            })
            .collect();
        assert_eq!(
            seen,
            [
                ("Flight log", "1.0.1", 1000, false),
                ("Tailscale", "1.0.0", 2000, false),
                ("Object detection", "1.0.0-rc.4", 1000, true),
            ]
        );
        assert_eq!(
            (offers[0].icon.as_str(), offers[1].icon.as_str()),
            ("<svg/>", "")
        );
        assert_eq!(
            offers[1]
                .debs
                .iter()
                .map(|deb| card_file(&offers[1].package, &deb.name))
                .collect::<Vec<_>>(),
            ["aircast-tailscale.deb", "aircast-tailscale_tailscale.deb"]
        );
        assert_eq!(offers[1].id, REMOTE_ACCESS);
        assert_eq!(offers[1].package, REMOTE_ACCESS_PACKAGE);
    }

    #[test]
    fn settings_go_on_the_card_whole_and_only_when_something_was_changed() {
        let manifest = r#"{"name":"4G modem","setup":[{"name":"apn","label":"APN"},{"name":"metered","label":"Data usage","type":"select","value":"auto","options":[{"value":"auto","label":"Automatic"},{"value":"yes","label":"Metered"}]}]}"#;
        let index = [
            stanza("aircastd", "1.1.0", "Provides: aircast-card-extensions\n"),
            stanza(
                "aircast-modem",
                "1.0.0",
                &format!("Aircast-Manifest: {manifest}\n"),
            ),
        ]
        .join("\n");
        let modem = offers(&index).unwrap().remove(0);
        let settings = |given: &[(&str, &str)]| {
            card_settings(
                &modem,
                &given
                    .iter()
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect(),
            )
        };
        assert_eq!(settings(&[]), Ok(None));
        assert_eq!(settings(&[("apn", " "), ("metered", "auto")]), Ok(None));
        assert_eq!(
            settings(&[("apn", " internet ")]),
            Ok(Some(CardFile {
                file: "aircast-modem.json".into(),
                contents: r#"{"apn":"internet","metered":"auto"}"#.into(),
            }))
        );
        assert!(settings(&[("pin", "1234")]).is_err_and(|why| why.contains("pin")));
        assert!(settings(&[("metered", "maybe")]).is_err_and(|why| why.contains("maybe")));

        let strict = ExtensionOffer {
            setup: vec![SetupField {
                required: true,
                ..modem.setup[0].clone()
            }],
            ..modem.clone()
        };
        assert!(
            card_settings(&strict, &SetupValues::new()).is_err_and(|why| why.contains("needs APN"))
        );
    }

    #[test]
    fn a_package_and_its_public_name_say_the_same() {
        assert_eq!(
            public_name("aircast-fc-tools").as_deref(),
            Some("@aircast/fc-tools")
        );
        assert_eq!(
            public_name("ext-jane.hello-drone").as_deref(),
            Some("@jane/hello-drone")
        );
        assert_eq!(public_name("tailscale"), None);
        assert_eq!(
            community_package("@jane/hello-drone").as_deref(),
            Some("ext-jane.hello-drone")
        );
        [
            "@aircast/siyi",
            "ext-rtk",
            "jane/hello",
            "@jane",
            "@jane/",
            "@jane/../boot",
            "@jane/a.b",
            "@jane/a--b",
            "@Jane/hello",
        ]
        .into_iter()
        .for_each(|id| assert_eq!(community_package(id), None, "{id}"));
    }

    #[test]
    fn an_aircastd_that_cannot_install_from_the_card_gets_no_offers() {
        assert_eq!(offers(&index("")), None);
    }
}

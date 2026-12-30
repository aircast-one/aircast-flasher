use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::aircastd::write_to_card;
use crate::apt::Deb;
use crate::engine::BlockDevice;

const OURS: &str = "aircast";
const NO_WAY_IN: &str =
    "No-trace mode needs a VPN extension with its key, or nothing could reach the drone";

const CARD_DIR: &str = "aircast-extensions";
const CARD_SUPPORT: &str = "aircast-card-extensions";
const SENT_TO_THE_STORE: (&str, &str) = ("Aircast-Store", "yes");
const ON_EVERY_IMAGE: [&str; 10] = [
    "aircastd",
    "bash",
    "ca-certificates",
    "dash",
    "iproute2",
    "iptables",
    "libstdc++6",
    "procps",
    "python3",
    "systemd",
];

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
    pub author: String,
    pub permissions: Vec<String>,
    pub setup: Vec<SetupField>,
    pub tunnel: bool,
    #[serde(skip)]
    pub debs: Vec<Deb>,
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
    pub way_in: bool,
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
    author: String,
    #[serde(default)]
    permissions: Vec<String>,
    #[serde(default)]
    setup: Vec<SetupField>,
    #[serde(default)]
    tunnel: Option<serde::de::IgnoredAny>,
}

pub fn package_name(id: &str) -> Option<String> {
    match id.strip_prefix('@')?.split_once('/')? {
        (OURS, name) => Some(format!("aircast-{name}")),
        (owner, name) => Some(format!("ext-{owner}.{name}")),
    }
}

fn public_name(package: &str) -> Option<String> {
    let (owner, name) = match package.strip_prefix("ext-") {
        Some(community) => community.split_once('.')?,
        None => (OURS, package.strip_prefix("aircast-")?),
    };
    Some(format!("@{owner}/{name}"))
}

pub fn offers(index: &str) -> Vec<ExtensionOffer> {
    let debs = crate::apt::newest(index, |deb| {
        deb.field("Aircast-Manifest").is_none() || sent_to_the_store(deb)
    });
    let supported = debs
        .iter()
        .any(|deb| deb.name == "aircastd" && deb.names("Provides").contains(&CARD_SUPPORT));
    debs.iter()
        .filter(|deb| supported && sent_to_the_store(deb))
        .filter_map(|deb| offer(deb, &debs))
        .collect()
}

fn sent_to_the_store(deb: &Deb) -> bool {
    let (field, yes) = SENT_TO_THE_STORE;
    deb.field(field) == Some(yes)
}

fn needs(deb: &Deb) -> Vec<&str> {
    deb.names("Depends")
        .into_iter()
        .filter(|name| !ON_EVERY_IMAGE.contains(name))
        .collect()
}

fn with_needs(carried: Vec<Deb>, debs: &[Deb]) -> Vec<Deb> {
    let has = |name: &str| carried.iter().any(|deb| deb.name == name);
    let wanted: Vec<&str> = carried.iter().flat_map(needs).collect();
    let more: Vec<Deb> = debs
        .iter()
        .filter(|deb| wanted.contains(&deb.name.as_str()) && !has(&deb.name))
        .cloned()
        .collect();
    match more.is_empty() {
        true => carried,
        false => with_needs([carried, more].concat(), debs),
    }
}

fn offer(deb: &Deb, debs: &[Deb]) -> Option<ExtensionOffer> {
    let manifest: Manifest = serde_json::from_str(deb.field("Aircast-Manifest")?).ok()?;
    let carried = with_needs(vec![deb.clone()], debs);
    let needs_internet = carried
        .iter()
        .flat_map(needs)
        .any(|name| !carried.iter().any(|deb| deb.name == name));
    Some(ExtensionOffer {
        id: public_name(&deb.name)?,
        package: deb.name.clone(),
        name: manifest.name,
        summary: manifest.summary,
        category: manifest.category,
        icon: manifest.icon,
        version: deb.version.to_string(),
        size: carried.iter().map(|deb| deb.size).sum(),
        needs_internet,
        author: manifest.author,
        permissions: manifest.permissions,
        setup: manifest.setup,
        tunnel: manifest.tunnel.is_some(),
        debs: carried,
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

pub fn joins_by_itself(offer: &ExtensionOffer, given: &SetupValues) -> bool {
    let filled = |field: &SetupField| {
        given
            .get(&field.name)
            .is_some_and(|value| !value.trim().is_empty())
    };
    offer.tunnel
        && offer
            .setup
            .iter()
            .filter(|field| field.kind == "password")
            .all(filled)
}

pub fn unreachable<'a>(ways_in: impl Iterator<Item = Option<&'a str>>) -> Option<String> {
    let skipped: Option<Vec<&str>> = ways_in.collect();
    skipped.map(|why| {
        [NO_WAY_IN]
            .into_iter()
            .chain(why)
            .collect::<Vec<_>>()
            .join(": ")
    })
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

    fn extension(name: &str, version: &str, depends: &str, manifest: &str) -> String {
        stanza(
            name,
            version,
            &format!("Depends: {depends}\nAircast-Manifest: {manifest}\nAircast-Store: yes\n"),
        )
    }

    fn index(aircastd: &str) -> String {
        [
            stanza("aircastd", "1.1.0", aircastd),
            extension("aircast-flightlog", "1.0.0", "aircastd", r#"{"name":"Old"}"#),
            extension(
                "aircast-flightlog",
                "1.0.1",
                "aircastd (>= 1.1.0~)",
                r#"{"name":"Flight log","author":"Aircast","permissions":["Use the drone"],"icon":"<svg/>"}"#,
            ),
            stanza(
                "aircast-flightlog",
                "9.0.0",
                "Depends: aircastd\nAircast-Manifest: {\"name\":\"Never sent\"}\n",
            ),
            extension(
                "aircast-precision-landing",
                "0.1.0",
                "python3, aircast-fc-tools (>= 0.1.0~), aircastd",
                r#"{"name":"Precision landing"}"#,
            ),
            extension("aircast-fc-tools", "0.1.0", "aircastd, tailscale", r#"{"name":"Tools"}"#),
            extension(
                "ext-jane.thermal-view",
                "1.0.0",
                "aircastd, python3-opencv",
                r#"{"name":"Thermal view","author":"Jane Doe"}"#,
            ),
            stanza("tailscale", "1.106.6", "Depends: iptables\n"),
            stanza("aircast-tool", "1.0.0", ""),
        ]
        .join("\n")
    }

    #[test]
    fn every_author_s_newest_version_in_the_store_is_offered_with_all_it_needs() {
        let offers = offers(&index("Provides: aircast-card-extensions\n"));
        let seen: Vec<(&str, &str, &str, u64, bool)> = offers
            .iter()
            .map(|o| {
                (
                    o.id.as_str(),
                    o.version.as_str(),
                    o.author.as_str(),
                    o.size,
                    o.needs_internet,
                )
            })
            .collect();
        assert_eq!(
            seen,
            [
                ("@aircast/flightlog", "1.0.1", "Aircast", 1000, false),
                ("@aircast/precision-landing", "0.1.0", "", 3000, false),
                ("@aircast/fc-tools", "0.1.0", "", 2000, false),
                ("@jane/thermal-view", "1.0.0", "Jane Doe", 1000, true),
            ]
        );
        assert_eq!(offers[0].permissions, ["Use the drone"]);
        assert_eq!(offers[0].icon, "<svg/>");
        assert_eq!(
            offers[1]
                .debs
                .iter()
                .map(|deb| card_file(&offers[1].package, &deb.name))
                .collect::<Vec<_>>(),
            [
                "aircast-precision-landing.deb",
                "aircast-precision-landing_aircast-fc-tools.deb",
                "aircast-precision-landing_tailscale.deb"
            ]
        );
    }

    #[test]
    fn settings_go_on_the_card_whole_and_only_when_something_was_changed() {
        let manifest = r#"{"name":"4G modem","setup":[{"name":"apn","label":"APN"},{"name":"metered","label":"Data usage","type":"select","value":"auto","options":[{"value":"auto","label":"Automatic"},{"value":"yes","label":"Metered"}]}]}"#;
        let index = [
            stanza("aircastd", "1.1.0", "Provides: aircast-card-extensions\n"),
            stanza(
                "aircast-modem",
                "1.0.0",
                &format!("Aircast-Manifest: {manifest}\nAircast-Store: yes\n"),
            ),
        ]
        .join("\n");
        let modem = offers(&index).remove(0);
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
        assert!(["aircast-fc-tools", "ext-jane.hello-drone"]
            .iter()
            .all(|package| public_name(package)
                .and_then(|id| package_name(&id))
                .as_deref()
                == Some(*package)));
    }

    #[test]
    fn any_vpn_with_its_key_lets_you_in() {
        let vpn = |manifest: &str| {
            let index = [
                stanza("aircastd", "1.1.0", "Provides: aircast-card-extensions\n"),
                extension("ext-acme.vpn", "1.0.0", "aircastd", manifest),
            ]
            .join("\n");
            offers(&index).remove(0)
        };
        let key = |value: &str| SetupValues::from([("key".to_string(), value.to_string())]);
        let keyed = vpn(
            r#"{"name":"VPN","tunnel":{"interface":"wt0"},"setup":[{"name":"key","label":"Key","type":"password"},{"name":"server","label":"Server"}]}"#,
        );
        assert!(joins_by_itself(&keyed, &key("abc")));
        assert!(!joins_by_itself(&keyed, &key(" ")));
        assert!(!joins_by_itself(&keyed, &SetupValues::new()));
        assert!(!joins_by_itself(
            &vpn(r#"{"name":"Not a VPN"}"#),
            &key("abc")
        ));

        let ways = |skipped: &[Option<&'static str>]| unreachable(skipped.iter().copied());
        assert_eq!(ways(&[Some("no space"), None]), None);
        assert!(ways(&[Some("no space")]).is_some_and(|why| why.ends_with(": no space")));
        assert!(ways(&[]).is_some());
    }

    #[test]
    fn an_aircastd_that_cannot_install_from_the_card_gets_no_offers() {
        assert_eq!(offers(&index("")), []);
    }
}

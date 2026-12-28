pub use flasher_core::extensions::REMOTE_ACCESS;

use flasher_core::aircastd::{channel, takes_extensions};
use serde::Serialize;
use std::collections::BTreeMap;

use crate::releases::{architecture, ARM64};
use flasher_core::extensions::{
    card_file, card_settings, community_package, fight_mode_needs_it, offers, CardFile, SetupValues,
};
use flasher_core::{AircastdPackage, CardExtension, CardPackage, ExtensionOffer, ExtensionOutcome};

pub type ExtensionSettings = BTreeMap<String, SetupValues>;

#[derive(Debug, Clone, Default)]
pub struct Picks {
    pub ids: Vec<String>,
    pub settings: ExtensionSettings,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub offers: Vec<ExtensionOffer>,
    pub store_problem: Option<String>,
}

pub async fn list(image: &str) -> Result<Listing, String> {
    let Some(channel) = channel(image).filter(|_| takes_extensions(image)) else {
        return Ok(Listing::default());
    };
    let architecture = architecture(image);
    let community = async {
        match architecture {
            ARM64 => crate::store::community().await,
            _ => Ok(Vec::new()),
        }
    };
    let (index, community) =
        futures_util::future::join(crate::aircastd::index(channel, architecture), community).await;
    Ok(listing(offers(&index?), community))
}

fn listing(
    official: Option<Vec<ExtensionOffer>>,
    community: Result<Vec<ExtensionOffer>, String>,
) -> Listing {
    let Some(official) = official else {
        return Listing::default();
    };
    let store_problem = community.as_ref().err().cloned();
    Listing {
        offers: [official, community.unwrap_or_default()].concat(),
        store_problem,
    }
}

pub async fn offers_remote_access(image: &str) -> bool {
    list(image)
        .await
        .is_ok_and(|all| all.offers.iter().any(|offer| offer.id == REMOTE_ACCESS))
}

pub async fn prepare(
    image: &str,
    Picks { ids, settings }: &Picks,
    remote_access: bool,
    fight_mode: bool,
) -> Result<Vec<Result<CardExtension, ExtensionOutcome>>, String> {
    if let Some(id) = settings.keys().find(|id| !ids.contains(id)) {
        return Err(format!("{id} has settings but isn't picked"));
    }
    if ids.is_empty() && !remote_access && !fight_mode {
        return Ok(Vec::new());
    }
    let (listed, store_problem) = match list(image).await {
        Ok(all) => (Ok(all.offers), all.store_problem),
        Err(why) => (Err(why), None),
    };
    let picks = with_remote_access(&listed, ids, remote_access || fight_mode);
    let none = SetupValues::new();
    let files = listed
        .iter()
        .flatten()
        .filter(|offer| picks.contains(&offer.id))
        .map(|offer| {
            card_settings(offer, settings.get(&offer.id).unwrap_or(&none))
                .map(|file| (offer.id.clone(), file))
        })
        .collect::<Result<BTreeMap<_, _>, _>>()?;
    let prepared = futures_util::future::join_all(picks.iter().map(|id| {
        let offer = listed.as_ref().map_err(Clone::clone).and_then(|all| {
            all.iter()
                .find(|offer| &offer.id == id)
                .ok_or_else(|| unavailable(id, store_problem.as_deref()))
        });
        let file = files.get(id).cloned().flatten();
        async move {
            let offer = offer.map_err(|why| skipped(id, why))?;
            download(offer, file)
                .await
                .map_err(|why| skipped(&offer.name, why))
        }
    }))
    .await;
    let missing = picks
        .iter()
        .zip(&prepared)
        .find(|(id, _)| fight_mode && *id == REMOTE_ACCESS)
        .and_then(|(_, tailscale)| tailscale.as_ref().err()?.skipped.as_deref());
    match missing {
        Some(why) => Err(fight_mode_needs_it(why)),
        None => Ok(prepared),
    }
}

fn unavailable(id: &str, store_problem: Option<&str>) -> String {
    store_problem
        .filter(|_| community_package(id).is_some())
        .unwrap_or("it isn't available for this image")
        .to_string()
}

fn with_remote_access(
    listed: &Result<Vec<ExtensionOffer>, String>,
    ids: &[String],
    needed: bool,
) -> Vec<String> {
    let offered = listed.as_ref().map_or(true, |all| {
        all.iter().any(|offer| offer.id == REMOTE_ACCESS)
    });
    let first = (needed && offered).then(|| REMOTE_ACCESS.to_string());
    let rest = ids.iter().filter(|id| Some(*id) != first.as_ref()).cloned();
    first.iter().cloned().chain(rest).collect()
}

fn skipped(name: &str, why: String) -> ExtensionOutcome {
    ExtensionOutcome {
        name: name.to_string(),
        skipped: Some(why),
    }
}

async fn download(
    offer: &ExtensionOffer,
    settings: Option<CardFile>,
) -> Result<CardExtension, String> {
    let dir = crate::paths::cache_dir()?.join("extensions");
    if let Some(sha256) = &offer.zip_sha256 {
        let file = format!("{}.zip", offer.package);
        let package = AircastdPackage {
            version: offer.version.clone(),
            filename: file.clone(),
            sha256: sha256.clone(),
        };
        let url = crate::store::zip_url(&offer.id);
        let path = crate::aircastd::fetch_from(&url, "zip", &dir, &offer.package, &package).await?;
        return Ok(CardExtension {
            name: offer.name.clone(),
            packages: vec![CardPackage {
                file,
                sha256: sha256.clone(),
                deb: path.to_string_lossy().into_owned(),
            }],
            settings,
        });
    }
    let packages = futures_util::future::try_join_all(offer.debs.iter().map(|deb| {
        let dir = &dir;
        async move {
            let package = AircastdPackage {
                version: deb.version.to_string(),
                filename: deb.filename.clone(),
                sha256: deb.sha256.clone(),
            };
            crate::aircastd::fetch(dir, &deb.name, &package)
                .await
                .map(|path| CardPackage {
                    file: card_file(&offer.package, &deb.name),
                    sha256: deb.sha256.clone(),
                    deb: path.to_string_lossy().into_owned(),
                })
        }
    }))
    .await?;
    Ok(CardExtension {
        name: offer.name.clone(),
        packages,
        settings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_image_that_cannot_take_extensions_says_so_for_each_one() {
        let picked = Picks {
            ids: vec!["@aircast/flightlog".to_string()],
            ..Picks::default()
        };
        assert_eq!(list("v0.3.5").await, Ok(Listing::default()));
        assert_eq!(list("v1.0.0").await, Ok(Listing::default()));
        assert_eq!(
            prepare("v1.0.0", &Picks::default(), true, true).await,
            Ok(vec![]),
            "Tailscale is built in, so no-trace mode needs nothing from the store"
        );
        assert_eq!(
            prepare("v0.3.5", &picked, true, true).await,
            Ok(vec![Err(skipped(
                "@aircast/flightlog",
                "it isn't available for this image".into()
            ))])
        );
        assert_eq!(
            prepare("v0.3.5", &Picks::default(), false, false).await,
            Ok(vec![])
        );
        let unpicked = Picks {
            settings: [("@aircast/modem".to_string(), SetupValues::new())].into(),
            ..picked.clone()
        };
        assert!(prepare("v0.3.5", &unpicked, false, false)
            .await
            .is_err_and(|why| why.contains("@aircast/modem")));
    }

    fn offer(id: &str) -> ExtensionOffer {
        ExtensionOffer {
            id: id.into(),
            package: String::new(),
            name: id.into(),
            summary: String::new(),
            category: String::new(),
            icon: String::new(),
            version: "1.0.0".into(),
            size: 1,
            needs_internet: false,
            author: None,
            permissions: Vec::new(),
            setup: Vec::new(),
            debs: Vec::new(),
            zip_sha256: None,
        }
    }

    #[test]
    fn a_store_that_does_not_answer_leaves_aircasts_own_extensions() {
        let ours = vec![offer("@aircast/flightlog")];
        let theirs = vec![offer("@jane/rtk")];
        assert_eq!(
            listing(Some(ours.clone()), Ok(theirs.clone())).offers.len(),
            2
        );
        assert_eq!(
            listing(Some(ours.clone()), Err("down".into())),
            Listing {
                offers: ours,
                store_problem: Some("down".into())
            }
        );
        assert_eq!(listing(None, Ok(theirs)), Listing::default());
        assert_eq!(unavailable("@jane/rtk", Some("down")), "down");
        assert_ne!(unavailable("@aircast/flightlog", Some("down")), "down");
    }

    #[test]
    fn remote_access_brings_tailscale_first_when_the_store_has_it() {
        let ids = ["@aircast/flightlog".to_string(), REMOTE_ACCESS.to_string()];
        let both = [REMOTE_ACCESS, "@aircast/flightlog"];
        let store = Ok(vec![offer("@aircast/flightlog"), offer(REMOTE_ACCESS)]);
        assert_eq!(with_remote_access(&store, &ids, true), both);
        assert_eq!(with_remote_access(&store, &ids[..1], true), both);
        assert_eq!(with_remote_access(&store, &ids[..1], false), ids[..1]);
        assert_eq!(
            with_remote_access(&Ok(vec![offer("@aircast/flightlog")]), &ids[..1], true),
            ids[..1],
            "an image that still has Tailscale built in needs nothing"
        );
        assert_eq!(
            with_remote_access(&Err("offline".into()), &[], true),
            [REMOTE_ACCESS],
            "without the store the result says Tailscale is missing"
        );
    }
}

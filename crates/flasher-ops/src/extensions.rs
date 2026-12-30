pub use flasher_core::extensions::ExtensionOffer;

use flasher_core::aircastd::{channel, takes_extensions};
use std::collections::BTreeMap;

use crate::releases::architecture;
use flasher_core::extensions::{
    card_file, card_settings, joins_by_itself, offers, unreachable, CardFile, SetupValues,
};
use flasher_core::{AircastdPackage, CardExtension, CardPackage, ExtensionOutcome};

pub type ExtensionSettings = BTreeMap<String, SetupValues>;

#[derive(Debug, Clone, Default)]
pub struct Picks {
    pub ids: Vec<String>,
    pub rejoining: Vec<String>,
    pub settings: ExtensionSettings,
}

pub async fn list(image: &str) -> Result<Vec<ExtensionOffer>, String> {
    let Some(channel) = channel(image).filter(|_| takes_extensions(image)) else {
        return Ok(Vec::new());
    };
    crate::aircastd::index(channel, architecture(image))
        .await
        .map(|index| offers(&index))
}

pub async fn prepare(
    image: &str,
    picks: &Picks,
    fight_mode: bool,
) -> Result<Vec<Result<CardExtension, ExtensionOutcome>>, String> {
    let Picks {
        settings,
        rejoining,
        ..
    } = picks;
    let ids = with_rejoining(picks);
    if let Some(id) = settings.keys().find(|id| !ids.contains(id)) {
        return Err(format!("{id} has settings but isn't picked"));
    }
    let listed = match ids.is_empty() {
        true => Ok(Vec::new()),
        false => list(image).await,
    };
    let none = SetupValues::new();
    let given = |id: &str| settings.get(id).unwrap_or(&none);
    let offers: Vec<_> = ids
        .iter()
        .map(|id| {
            listed.as_ref().map_err(Clone::clone).and_then(|all| {
                all.iter()
                    .find(|offer| &offer.id == id)
                    .ok_or_else(|| "it isn't available for this image".to_string())
            })
        })
        .collect();
    let files: Vec<_> = offers
        .iter()
        .map(|offer| match offer {
            Ok(offer) => card_settings(offer, given(&offer.id)),
            Err(_) => Ok(None),
        })
        .collect::<Result<_, _>>()?;
    let ways_in: Vec<bool> = offers
        .iter()
        .zip(&ids)
        .map(|(offer, id)| match offer {
            Ok(offer) => rejoining.contains(id) || joins_by_itself(offer, given(id)),
            Err(_) => rejoining.contains(id),
        })
        .collect();
    let prepared =
        futures_util::future::join_all(ids.iter().zip(offers).zip(files).zip(&ways_in).map(
            |(((id, offer), file), way_in)| async move {
                let offer = offer.map_err(|why| skipped(id, why))?;
                download(offer, file, *way_in)
                    .await
                    .map_err(|why| skipped(&offer.name, why))
            },
        ))
        .await;
    let reached = prepared
        .iter()
        .zip(&ways_in)
        .filter(|(_, way_in)| **way_in)
        .map(|(one, _)| one.as_ref().err().and_then(|out| out.skipped.as_deref()));
    match unreachable(reached).filter(|_| fight_mode) {
        Some(why) => Err(why),
        None => Ok(prepared),
    }
}

fn with_rejoining(Picks { ids, rejoining, .. }: &Picks) -> Vec<String> {
    let more = rejoining.iter().filter(|id| !ids.contains(id));
    ids.iter().chain(more).cloned().collect()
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
    way_in: bool,
) -> Result<CardExtension, String> {
    let dir = crate::paths::cache_dir()?.join("extensions");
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
        way_in,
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
        assert_eq!(list("v0.3.5").await, Ok(vec![]));
        assert_eq!(list("v1.0.0").await, Ok(vec![]));
        assert!(prepare("v1.0.0", &Picks::default(), true)
            .await
            .is_err_and(|why| why.contains("needs a VPN extension")));
        assert_eq!(
            prepare("v0.3.5", &picked, false).await,
            Ok(vec![Err(skipped(
                "@aircast/flightlog",
                "it isn't available for this image".into()
            ))])
        );
        assert_eq!(
            prepare("v0.3.5", &Picks::default(), false).await,
            Ok(vec![])
        );
        let unpicked = Picks {
            settings: [("@aircast/modem".to_string(), SetupValues::new())].into(),
            ..picked.clone()
        };
        assert!(prepare("v0.3.5", &unpicked, false)
            .await
            .is_err_and(|why| why.contains("@aircast/modem")));
    }

    #[test]
    fn a_restored_drone_gets_the_vpns_it_was_on() {
        let picks = Picks {
            ids: vec!["@aircast/flightlog".into(), "@aircast/netbird".into()],
            rejoining: vec!["@aircast/netbird".into(), "@acme/vpn".into()],
            ..Picks::default()
        };
        assert_eq!(
            with_rejoining(&picks),
            ["@aircast/flightlog", "@aircast/netbird", "@acme/vpn"]
        );
    }
}

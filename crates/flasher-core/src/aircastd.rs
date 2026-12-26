use std::io::Write;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::cache::CachedDevice;
use crate::engine::{fat_partition_extent, BlockDevice};
use crate::extensions::{CardFile, CardPackage};

pub const MIN_IMAGE: &str = "0.4.0-beta.4";

const UPDATE_DIR: &str = "aircast-update";
const DEB_FILE: &str = "aircastd.deb";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AircastdPackage {
    pub version: String,
    pub filename: String,
    pub sha256: String,
}

impl AircastdPackage {
    pub fn label(&self) -> String {
        match self.version.contains('-') {
            true => format!("{} (beta)", self.version),
            false => self.version.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AircastdUpdate {
    pub version: String,
    pub sha256: String,
    pub deb: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AircastdOutcome {
    Added(String),
    BuiltIn,
    Skipped(String),
}

impl std::fmt::Display for AircastdOutcome {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Added(version) => write!(
                f,
                "{version}, installed on first boot if it's newer than the image's"
            ),
            Self::BuiltIn => f.write_str("the version built into the image"),
            Self::Skipped(why) => write!(
                f,
                "{why} — the card will use the aircastd version built into the image"
            ),
        }
    }
}

pub fn channel(image: &str) -> Option<&'static str> {
    let version = image_version(image)?;
    let min = semver::Version::parse(MIN_IMAGE).expect("MIN_IMAGE is a version");
    (version >= min).then(|| match version.pre.as_str().split('.').next() {
        Some("") | None => "stable",
        Some("dev") => "development",
        Some("stage") => "staging",
        Some(_) => "testing",
    })
}

pub fn takes_extensions(image: &str) -> bool {
    image_version(image).is_some_and(|version| has_extensions(&version))
}

fn has_extensions(version: &semver::Version) -> bool {
    (version.major, version.minor) >= (1, 1)
}

fn image_version(image: &str) -> Option<semver::Version> {
    let name = image.rsplit(['/', '\\']).next()?;
    let stem = name.split(".img").next()?;
    let version = stem
        .rsplit_once("-v")
        .map_or_else(|| stem.strip_prefix('v'), |(_, version)| Some(version))?;
    semver::Version::parse(version).ok()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn newest(index: &str, image: &str) -> Option<AircastdPackage> {
    let extensions = takes_extensions(image);
    let usable = |deb: &crate::apt::Deb| {
        deb.name == "aircastd" && (extensions || !has_extensions(&deb.version))
    };
    crate::apt::newest(index, usable)
        .into_iter()
        .next()
        .map(|deb| AircastdPackage {
            version: format!("v{}", deb.version),
            filename: deb.filename,
            sha256: deb.sha256,
        })
}

pub(crate) fn add_to_card(
    device: &mut dyn BlockDevice,
    first_block: &[u8],
    update: &AircastdUpdate,
) -> Result<AircastdOutcome, String> {
    let package = CardPackage {
        file: DEB_FILE.into(),
        sha256: update.sha256.clone(),
        deb: update.deb.clone(),
    };
    write_to_card(
        device,
        first_block,
        "aircastd",
        UPDATE_DIR,
        &[package],
        None,
    )
    .map(|skipped| {
        skipped.map_or_else(
            || AircastdOutcome::Added(update.version.clone()),
            AircastdOutcome::Skipped,
        )
    })
}

pub(crate) fn write_to_card(
    device: &mut dyn BlockDevice,
    first_block: &[u8],
    what: &str,
    dir: &str,
    packages: &[CardPackage],
    settings: Option<&CardFile>,
) -> Result<Option<String>, String> {
    let mut cache = CachedDevice::new(device).map_err(|e| format!("open the card: {e}"))?;
    match stage(&mut cache, first_block, what, dir, packages, settings) {
        Err(reason) => Ok(Some(reason)),
        Ok(()) => {
            cache.dirty_mut().for_each(drop_lfn_from_dot_entries);
            cache
                .commit()
                .map(|()| None)
                .map_err(|e| format!("write {what} to the card: {e}"))
        }
    }
}

const ENTRY: usize = 32;
const DOT: &[u8; 11] = b".          ";
const DOTDOT: &[u8; 11] = b"..         ";
const LFN_ATTR: u8 = 0x0f;
const DELETED: u8 = 0xe5;

pub(crate) fn has_lfn_dot_entries(entries: &[u8]) -> bool {
    entries[11] == LFN_ATTR
        && entries[ENTRY..ENTRY + 11] == *DOT
        && entries[2 * ENTRY + 11] == LFN_ATTR
        && entries[3 * ENTRY..3 * ENTRY + 11] == *DOTDOT
}

fn drop_lfn_from_dot_entries(chunk: &mut [u8]) {
    let found = (0..chunk.len().saturating_sub(4 * ENTRY - 1))
        .step_by(ENTRY)
        .find(|&at| has_lfn_dot_entries(&chunk[at..at + 4 * ENTRY]));
    if let Some(at) = found {
        let entries = &mut chunk[at..at + 4 * ENTRY];
        let dot = entries[ENTRY..2 * ENTRY].to_vec();
        let dotdot: Vec<u8> = entries[3 * ENTRY..4 * ENTRY]
            .iter()
            .enumerate()
            .map(|(i, &b)| match i {
                20 | 21 | 26 | 27 => 0,
                _ => b,
            })
            .collect();
        entries[..ENTRY].copy_from_slice(&dot);
        entries[ENTRY..2 * ENTRY].copy_from_slice(&dotdot);
        entries[2 * ENTRY] = DELETED;
        entries[3 * ENTRY] = DELETED;
    }
}

fn read_package(what: &str, package: &CardPackage) -> Result<Vec<u8>, String> {
    let deb = std::fs::read(&package.deb)
        .map_err(|e| format!("couldn't read the {what} download ({e})"))?;
    match sha256_hex(&deb) == package.sha256 {
        true => Ok(deb),
        false => Err(format!("the {what} download doesn't match its checksum")),
    }
}

fn stage(
    cache: &mut CachedDevice<'_>,
    first_block: &[u8],
    what: &str,
    dir: &str,
    packages: &[CardPackage],
    settings: Option<&CardFile>,
) -> Result<(), String> {
    let debs = packages
        .iter()
        .map(|package| read_package(what, package))
        .collect::<Result<Vec<_>, _>>()?;
    let (offset, length) = fat_partition_extent(first_block)
        .map_err(|_| format!("the image has no boot partition to carry {what}"))?;
    let unreadable = |e: std::io::Error| format!("couldn't open the card's boot partition ({e})");
    let slice = fscommon::StreamSlice::new(cache, offset, offset + length).map_err(unreadable)?;
    let fs = fatfs::FileSystem::new(slice, fatfs::FsOptions::new()).map_err(unreadable)?;
    let stats = fs.stats().map_err(unreadable)?;
    let cluster = u64::from(stats.cluster_size());
    let needed = debs
        .iter()
        .map(|deb| (deb.len() as u64).div_ceil(cluster) + 2)
        .sum::<u64>()
        + settings.map_or(0, |s| (s.contents.len() as u64).div_ceil(cluster));
    let free = u64::from(stats.free_clusters());
    if free < needed {
        return Err(format!(
            "the card's boot partition has no room for {what} ({:.1} MB free, {:.1} MB needed)",
            (free * cluster) as f64 / 1e6,
            (needed * cluster) as f64 / 1e6
        ));
    }
    let failed = |e: std::io::Error| format!("couldn't write {what} to the boot partition ({e})");
    let written = {
        let root = fs.root_dir();
        root.create_dir(dir).and_then(|folder| {
            packages.iter().zip(&debs).try_for_each(|(package, deb)| {
                write_file(&folder, &package.file, deb)?;
                write_file(
                    &folder,
                    &format!("{}.sha256", package.file),
                    format!("{}\n", package.sha256).as_bytes(),
                )
            })?;
            settings.map_or(Ok(()), |s| {
                write_file(&folder, &s.file, s.contents.as_bytes())
            })
        })
    };
    written.map_err(failed)?;
    fs.unmount().map_err(failed)
}

fn write_file<T: fatfs::ReadWriteSeek>(
    folder: &fatfs::Dir<'_, T>,
    name: &str,
    bytes: &[u8],
) -> std::io::Result<()> {
    let mut file = folder.create_file(name)?;
    file.truncate()?;
    file.write_all(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHA_A: &str = "6585a7b573951977db2353ae00334dcf72ab8e9a7af5eed50891615d9dc23dd7";
    const SHA_B: &str = "84815793641c9cb64ad47511e6102e2857a17dd8e74e530c359c460c20933e44";

    fn stanza(package: &str, arch: &str, version: &str, sha: &str) -> String {
        format!(
            "Package: {package}\n\
             Priority: optional\n\
             Architecture: {arch}\n\
             Version: {version}\n\
             Depends: bash, ca-certificates, systemd\n\
             Filename: pool/main/a/{package}/{package}_{version}_linux_{arch}.deb\n\
             Size: 48730168\n\
             SHA256: {sha}\n\
             Description: aircastd is the on-device control plane:\n \
             Version: 9.9.9\n"
        )
    }

    #[test]
    fn picks_the_newest_arm64_aircastd_from_the_index() {
        let index = [
            stanza("aircastd", "arm64", "0.4.5", SHA_B),
            stanza("aircastd", "arm64", "0.4.6~rc.19", SHA_B),
            stanza("aircastd", "arm64", "0.4.6", SHA_A),
            stanza("aircastd", "arm64", "0.4.6~rc.2", SHA_B),
            stanza("aircastd", "amd64", "0.9.0", SHA_B),
            stanza("aircast-streamer", "arm64", "1.0.0", SHA_B),
        ]
        .join("\n");

        assert_eq!(
            newest(&index, "v1.0.0"),
            Some(AircastdPackage {
                version: "v0.4.6".into(),
                filename: "pool/main/a/aircastd/aircastd_0.4.6_linux_arm64.deb".into(),
                sha256: SHA_A.into(),
            })
        );
    }

    #[test]
    fn release_candidates_order_by_number_and_below_their_release() {
        let index = [
            stanza("aircastd", "arm64", "0.4.6~rc.9", SHA_B),
            stanza("aircastd", "arm64", "0.4.6~rc.19", SHA_A),
        ]
        .join("\r\n");
        assert_eq!(
            newest(&index, "v1.0.0").map(|p| p.version).as_deref(),
            Some("v0.4.6-rc.19")
        );
    }

    #[test]
    fn an_index_without_a_usable_aircastd_has_nothing_to_offer() {
        assert_eq!(newest("", "v1.0.0"), None);
        assert_eq!(newest("<html>404 Not Found</html>", "v1.0.0"), None);
        assert_eq!(
            newest(&stanza("aircastd", "arm64", "0.4.6", "abc"), "v1.0.0"),
            None
        );
        assert_eq!(
            newest(
                &stanza("aircastd", "arm64", "not-a-version", SHA_A),
                "v1.0.0"
            ),
            None
        );
        assert_eq!(
            newest(
                &stanza("aircastd", "arm64", "0.4.6", SHA_A)
                    .replace("Filename: pool/", "Filename: ../../pool/"),
                "v1.0.0"
            ),
            None
        );
    }

    #[test]
    fn the_checksum_is_lowercase_hex_of_the_bytes() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            newest(
                &stanza("aircastd", "arm64", "0.4.6", &SHA_A.to_ascii_uppercase()),
                "v1.0.0"
            )
            .map(|p| p.sha256),
            Some(SHA_A.to_string())
        );
    }

    #[test]
    fn only_images_from_v0_4_0_beta_4_take_an_aircastd_update() {
        let takes = |image: &str| channel(image).is_some();
        assert!(!takes("v0.3.5"));
        assert!(!takes("v0.4.0-beta.3"));
        assert!(takes("v0.4.0-beta.4"));
        assert!(takes("v0.4.0"));
        assert!(takes("v0.5.1"));
        assert!(!takes("my-own-build.img"));
        assert!(!takes("not-a-version"));
    }

    #[test]
    fn extensions_start_with_v1_1_0_and_its_betas() {
        let takes = |image: &str| takes_extensions(image);
        assert!(!takes("v1.0.0"));
        assert!(!takes("v1.0.9"));
        assert!(!takes("aircast-orangepi5-v1.0.0.img.xz"));
        assert!(!takes("my-own-build.img"));
        assert!(takes("v1.1.0-beta.1"));
        assert!(takes("aircast-lite-arm64-v1.1.0.img.xz"));
        assert!(takes("v2.0.0"));
    }

    #[test]
    fn an_image_before_extensions_stays_on_an_aircastd_before_them() {
        let index = ["1.0.0", "1.0.3", "1.1.0~rc.1", "1.1.0"]
            .map(|version| stanza("aircastd", "arm64", version, SHA_A))
            .join("\n");
        let version = |image| newest(&index, image).map(|p| p.version);
        assert_eq!(version("v1.0.0").as_deref(), Some("v1.0.3"));
        assert_eq!(version("v1.1.0-beta.1").as_deref(), Some("v1.1.0"));
    }

    #[test]
    fn aircastd_follows_the_channel_the_image_was_built_from() {
        assert_eq!(channel("v0.4.0"), Some("stable"));
        assert_eq!(channel("v0.4.0-beta.4"), Some("testing"));
        assert_eq!(channel("v0.4.1-rc.2"), Some("testing"));
        assert_eq!(channel("v0.4.1-dev.3"), Some("development"));
        assert_eq!(channel("v0.4.1-stage.1"), Some("staging"));
    }

    #[test]
    fn the_image_version_comes_from_a_release_or_its_file_name() {
        assert_eq!(
            channel("/cache/images/aircast-lite-arm64-v0.4.0-beta.4.img.xz"),
            Some("testing")
        );
        assert_eq!(
            channel(r"C:\cache\aircast-orangepi5-v0.4.1.img"),
            Some("stable")
        );
        assert_eq!(
            channel("aircast-lite-arm64-v0.4.1-dev.3.img.gz"),
            Some("development")
        );
        assert_eq!(channel("aircast-lite-arm64-v0.3.5.img.xz"), None);
    }

    #[test]
    fn a_beta_aircastd_says_so() {
        let package = |version: &str| AircastdPackage {
            version: version.into(),
            filename: String::new(),
            sha256: String::new(),
        };
        assert_eq!(package("v0.4.6-rc.19").label(), "v0.4.6-rc.19 (beta)");
        assert_eq!(package("v0.4.5").label(), "v0.4.5");
    }

    #[test]
    fn every_outcome_says_which_aircastd_the_card_runs() {
        assert_eq!(
            AircastdOutcome::Skipped("couldn't reach apt.aircast.one".into()).to_string(),
            "couldn't reach apt.aircast.one — the card will use the aircastd version built into the image"
        );
        assert_eq!(
            AircastdOutcome::BuiltIn.to_string(),
            "the version built into the image"
        );
        assert_eq!(
            serde_json::to_string(&AircastdOutcome::Added("v0.4.6".into())).unwrap(),
            r#"{"added":"v0.4.6"}"#
        );
    }
}

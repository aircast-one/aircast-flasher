use std::io::{Cursor, Read, Seek, SeekFrom, Write};
use std::time::{Duration, Instant};

use mbrman::MBR;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::aircastd::AircastdOutcome;
use crate::extensions::ExtensionOutcome;
use crate::provision::{ProvisionFile, ProvisionPlan};
use crate::ProvisionConfig;

pub const BLOCK: usize = 1024 * 1024;

const SECTOR: u64 = 512;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

const FAT_GPT_TYPES: [[u8; 16]; 3] = [
    [
        0x28, 0x73, 0x2a, 0xc1, 0x1f, 0xf8, 0xd2, 0x11, 0xba, 0x4b, 0x00, 0xa0, 0xc9, 0x3e, 0xc9,
        0x3b,
    ],
    [
        0xa2, 0xa0, 0xd0, 0xeb, 0xe5, 0xb9, 0x33, 0x44, 0x87, 0xc0, 0x68, 0xb6, 0xb7, 0x26, 0x99,
        0xc7,
    ],
    [
        0xff, 0xc2, 0x13, 0xbc, 0xe6, 0x59, 0x62, 0x42, 0xa3, 0x52, 0xb2, 0x75, 0xfd, 0x6f, 0x71,
        0x72,
    ],
];

pub trait BlockDevice: Read + Write + Seek {
    fn sync(&mut self) -> std::io::Result<()>;
}

impl BlockDevice for std::fs::File {
    fn sync(&mut self) -> std::io::Result<()> {
        self.sync_all()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlashStage {
    Write,
    Verify,
    Customize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardOutcome {
    pub aircastd: Option<AircastdOutcome>,
    pub extensions: Vec<ExtensionOutcome>,
}

pub struct FlashParams {
    pub image_len: u64,
    pub verify: bool,
}

pub fn flash(
    device: &mut dyn BlockDevice,
    image: &mut dyn Read,
    params: &FlashParams,
    provision: &ProvisionConfig,
    progress: &mut dyn FnMut(FlashStage, u64, u64),
) -> Result<CardOutcome, String> {
    let image_len = params.image_len;

    let mut first_block = vec![0u8; BLOCK];
    let first_len = read_full(image, &mut first_block).map_err(|e| ioerr("read image", e))?;
    first_block.truncate(first_len);

    let mut write_hash = Sha256::new();
    write_hash.update(&first_block);

    zero_tail(device)?;

    device
        .seek(SeekFrom::Start(BLOCK as u64))
        .map_err(|e| ioerr("seek past block 0", e))?;

    let mut written = first_len as u64;
    progress(FlashStage::Write, written, image_len);
    let mut last_tick = Instant::now();

    let mut buf = vec![0u8; BLOCK];
    loop {
        let n = read_full(image, &mut buf).map_err(|e| ioerr("read image", e))?;
        if n == 0 {
            break;
        }
        write_hash.update(&buf[..n]);
        device
            .write_all(&buf[..n])
            .map_err(|e| ioerr("write to device", e))?;
        written += n as u64;

        if last_tick.elapsed() >= PROGRESS_INTERVAL {
            progress(FlashStage::Write, written, image_len);
            last_tick = Instant::now();
        }
        if n < BLOCK {
            break;
        }
    }
    progress(FlashStage::Write, written, image_len);

    device.sync().map_err(|e| ioerr("sync after write", e))?;

    let write_digest = write_hash.finalize();

    if params.verify {
        let mut verify_hash = Sha256::new();
        verify_hash.update(&first_block);

        device
            .seek(SeekFrom::Start(BLOCK as u64))
            .map_err(|e| ioerr("seek for verify", e))?;

        let mut checked = first_len as u64;
        progress(FlashStage::Verify, checked, image_len);
        last_tick = Instant::now();

        let mut remaining = image_len.saturating_sub(first_len as u64);
        while remaining > 0 {
            let want = remaining.min(BLOCK as u64) as usize;
            let slice = &mut buf[..want];
            read_exact_from(device, slice).map_err(|e| ioerr("read back from device", e))?;
            verify_hash.update(&*slice);
            checked += want as u64;
            remaining -= want as u64;

            if last_tick.elapsed() >= PROGRESS_INTERVAL {
                progress(FlashStage::Verify, checked, image_len);
                last_tick = Instant::now();
            }
        }
        progress(FlashStage::Verify, checked, image_len);

        if verify_hash.finalize() != write_digest {
            return Err("Verification failed: the card does not match the image".to_string());
        }
    }

    progress(FlashStage::Customize, 0, 0);
    customize(device, &first_block, provision)?;
    let aircastd = add_packages(device, &first_block, provision)?;

    device
        .seek(SeekFrom::Start(0))
        .map_err(|e| ioerr("seek to block 0", e))?;
    device
        .write_all(&first_block)
        .map_err(|e| ioerr("write block 0", e))?;

    device.sync().map_err(|e| ioerr("final sync", e))?;

    Ok(aircastd)
}

fn zero_tail(device: &mut dyn BlockDevice) -> Result<(), String> {
    let end = device
        .seek(SeekFrom::End(0))
        .map_err(|e| ioerr("seek to end of device", e))?;
    if end <= BLOCK as u64 {
        return Ok(());
    }
    device
        .seek(SeekFrom::Start(end - BLOCK as u64))
        .map_err(|e| ioerr("seek to tail of device", e))?;
    device
        .write_all(&vec![0u8; BLOCK])
        .map_err(|e| ioerr("wipe tail of device", e))
}

pub fn customize_image(
    image: &mut dyn BlockDevice,
    provision: &ProvisionConfig,
) -> Result<CardOutcome, String> {
    image
        .seek(SeekFrom::Start(0))
        .map_err(|e| ioerr("seek to image start", e))?;
    let mut first_block = vec![0u8; BLOCK];
    let first_len = read_full(image, &mut first_block).map_err(|e| ioerr("read image", e))?;
    first_block.truncate(first_len);
    customize(image, &first_block, provision)?;
    add_packages(image, &first_block, provision)
}

fn add_packages(
    device: &mut dyn BlockDevice,
    first_block: &[u8],
    provision: &ProvisionConfig,
) -> Result<CardOutcome, String> {
    let aircastd = provision
        .aircastd
        .as_ref()
        .map(|update| crate::aircastd::add_to_card(device, first_block, update))
        .transpose()?;
    let extensions = provision
        .extensions
        .iter()
        .map(|extension| crate::extensions::add_to_card(device, first_block, extension))
        .collect::<Result<Vec<_>, _>>()?;
    let ways_in = provision
        .extensions
        .iter()
        .zip(&extensions)
        .filter(|(extension, _)| extension.way_in)
        .map(|(_, outcome)| outcome.skipped.as_deref());
    if let Some(why) = crate::extensions::unreachable(ways_in).filter(|_| provision.fight_mode) {
        return Err(why);
    }
    Ok(CardOutcome {
        aircastd,
        extensions,
    })
}

fn customize(
    device: &mut dyn BlockDevice,
    first_block: &[u8],
    provision: &ProvisionConfig,
) -> Result<(), String> {
    let plan = crate::provision::plan(provision);
    let markers = crate::provision::boot_markers(provision);
    if matches!(plan, ProvisionPlan::Noop) && markers.is_empty() {
        return Ok(());
    }

    let (offset, length) = fat_partition_extent(first_block)?;

    {
        let slice = fscommon::StreamSlice::new(&mut *device, offset, offset + length)
            .map_err(|e| ioerr("slice boot partition", e))?;
        let fs = fatfs::FileSystem::new(slice, fatfs::FsOptions::new())
            .map_err(|e| ioerr("open FAT filesystem", e))?;
        let root = fs.root_dir();

        match plan {
            ProvisionPlan::Noop => {}
            ProvisionPlan::CloudInit { files } => {
                for f in &files {
                    write_fat_file(&root, f)?;
                }
            }
            ProvisionPlan::FirstRun {
                script,
                cmdline_append,
            } => {
                write_fat_file(&root, &script)?;
                append_cmdline(&root, &cmdline_append)?;
            }
        }
        for f in &markers {
            write_fat_file(&root, f)?;
        }
    }

    device
        .sync()
        .map_err(|e| ioerr("sync after customize", e))?;
    Ok(())
}

fn write_fat_file<T: fatfs::ReadWriteSeek>(
    root: &fatfs::Dir<'_, T>,
    file: &ProvisionFile,
) -> Result<(), String> {
    let mut fh = root
        .create_file(&file.name)
        .map_err(|e| ioerr(&format!("create {}", file.name), e))?;
    fh.truncate()
        .map_err(|e| ioerr(&format!("truncate {}", file.name), e))?;
    fh.write_all(file.contents.as_bytes())
        .map_err(|e| ioerr(&format!("write {}", file.name), e))?;
    Ok(())
}

fn append_cmdline<T: fatfs::ReadWriteSeek>(
    root: &fatfs::Dir<'_, T>,
    fragment: &str,
) -> Result<(), String> {
    let mut current = String::new();
    if let Ok(mut fh) = root.open_file("cmdline.txt") {
        fh.read_to_string(&mut current)
            .map_err(|e| ioerr("read cmdline.txt", e))?;
    }
    if current.contains(fragment.trim()) {
        return Ok(());
    }

    let trimmed = current.trim_end_matches(['\r', '\n']);
    let updated = format!("{trimmed}{fragment}");

    let mut fh = root
        .create_file("cmdline.txt")
        .map_err(|e| ioerr("create cmdline.txt", e))?;
    fh.truncate()
        .map_err(|e| ioerr("truncate cmdline.txt", e))?;
    fh.write_all(updated.as_bytes())
        .map_err(|e| ioerr("write cmdline.txt", e))?;
    Ok(())
}

pub(crate) fn fat_partition_extent(first_block: &[u8]) -> Result<(u64, u64), String> {
    let mbr = MBR::read_from(&mut Cursor::new(first_block), SECTOR as u32)
        .map_err(|e| format!("parse MBR: {e}"))?;
    if mbr
        .iter()
        .any(|(_, part)| part.is_used() && part.sys == 0xee)
    {
        return gpt_fat_partition_extent(first_block);
    }
    let extent = mbr
        .iter()
        .find(|(_, part)| part.is_used() && is_fat(part.sys))
        .map(|(_, part)| {
            (
                u64::from(part.starting_lba) * SECTOR,
                u64::from(part.sectors) * SECTOR,
            )
        })
        .ok_or_else(|| "no FAT boot partition found in image MBR".to_string());
    extent
}

fn gpt_fat_partition_extent(first_block: &[u8]) -> Result<(u64, u64), String> {
    let gpt = gptman::GPT::read_from(&mut Cursor::new(first_block), SECTOR)
        .map_err(|e| format!("parse GPT: {e}"))?;
    let extent = gpt
        .iter()
        .find(|(_, part)| part.is_used() && FAT_GPT_TYPES.contains(&part.partition_type_guid))
        .map(|(_, part)| {
            (
                part.starting_lba * SECTOR,
                (part.ending_lba - part.starting_lba + 1) * SECTOR,
            )
        })
        .ok_or_else(|| "no FAT boot partition found in image GPT".to_string());
    extent
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImagePartition {
    pub name: String,
    pub offset: u64,
    pub len: u64,
    pub fat: bool,
}

pub fn image_partitions(image: &mut (impl Read + Seek)) -> Result<Vec<ImagePartition>, String> {
    image
        .seek(SeekFrom::Start(0))
        .map_err(|e| ioerr("seek to image start", e))?;
    let mut first_block = vec![0u8; BLOCK];
    let first_len = read_full(image, &mut first_block).map_err(|e| ioerr("read image", e))?;
    first_block.truncate(first_len);
    let gpt = gptman::GPT::read_from(&mut Cursor::new(&first_block), SECTOR)
        .map_err(|e| format!("parse GPT: {e}"))?;
    Ok(gpt
        .iter()
        .filter(|(_, part)| part.is_used())
        .map(|(_, part)| ImagePartition {
            name: part.partition_name.as_str().to_string(),
            offset: part.starting_lba * SECTOR,
            len: (part.ending_lba - part.starting_lba + 1) * SECTOR,
            fat: FAT_GPT_TYPES.contains(&part.partition_type_guid),
        })
        .collect())
}

fn is_fat(sys: u8) -> bool {
    matches!(sys, 0x01 | 0x04 | 0x06 | 0x0b | 0x0c | 0x0e | 0xea)
}

fn read_full(r: &mut dyn Read, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        match r.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(filled)
}

fn read_exact_from(r: &mut dyn Read, buf: &mut [u8]) -> std::io::Result<()> {
    let n = read_full(r, buf)?;
    if n < buf.len() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "device returned fewer bytes than the image length",
        ));
    }
    Ok(())
}

fn ioerr(ctx: &str, e: std::io::Error) -> String {
    format!("{ctx}: {e}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{InitFormat, WifiConfig};

    const PSK: &str = "f42c6fc52df0ebef9ebb4b90b38a5f902e83fe1b135a70e23aed762e9710a12e";

    struct MemDevice {
        cur: Cursor<Vec<u8>>,
    }

    impl MemDevice {
        fn zeroed(len: usize) -> Self {
            Self {
                cur: Cursor::new(vec![0u8; len]),
            }
        }
        fn into_bytes(self) -> Vec<u8> {
            self.cur.into_inner()
        }
    }

    impl Read for MemDevice {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.cur.read(buf)
        }
    }
    impl Write for MemDevice {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.cur.write(buf)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            self.cur.flush()
        }
    }
    impl Seek for MemDevice {
        fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
            self.cur.seek(pos)
        }
    }
    impl BlockDevice for MemDevice {
        fn sync(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    struct FlakyDevice {
        cur: Cursor<Vec<u8>>,
        corrupt_at: u64,
        corrupted: bool,
    }

    impl Read for FlakyDevice {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.cur.read(buf)
        }
    }
    impl Write for FlakyDevice {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            let pos = self.cur.position();
            let n = self.cur.write(buf)?;
            if !self.corrupted && self.corrupt_at >= pos && self.corrupt_at < pos + n as u64 {
                let inner = self.cur.get_mut();
                inner[self.corrupt_at as usize] ^= 0xff;
                self.corrupted = true;
            }
            Ok(n)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            self.cur.flush()
        }
    }
    impl Seek for FlakyDevice {
        fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
            self.cur.seek(pos)
        }
    }
    impl BlockDevice for FlakyDevice {
        fn sync(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    const PART_START_SECTOR: u32 = 2048;
    const FAT_SECTORS: u32 = 16 * 1024;
    const IMAGE_SECTORS: u32 = PART_START_SECTOR + FAT_SECTORS + 2048;

    fn mbr_table(image: &mut [u8]) {
        mbr_table_of_type(image, 0x0c);
    }

    fn boot_loader_mbr_table(image: &mut [u8]) {
        mbr_table_of_type(image, 0xea);
    }

    fn mbr_table_of_type(image: &mut [u8], sys: u8) {
        let mut cursor = Cursor::new(vec![0u8; image.len()]);
        let mut mbr =
            MBR::new_from(&mut cursor, SECTOR as u32, [0x12, 0x34, 0x56, 0x78]).expect("new MBR");
        mbr[1] = mbrman::MBRPartitionEntry {
            boot: 0,
            first_chs: mbrman::CHS::empty(),
            sys,
            last_chs: mbrman::CHS::empty(),
            starting_lba: PART_START_SECTOR,
            sectors: FAT_SECTORS,
        };
        let mut mbr_cursor = Cursor::new(vec![0u8; SECTOR as usize]);
        mbr.write_into(&mut mbr_cursor).expect("write MBR");
        image[..SECTOR as usize].copy_from_slice(&mbr_cursor.into_inner());
    }

    fn gpt_table(image: &mut [u8]) {
        let mut cursor = Cursor::new(image);
        let mut gpt = gptman::GPT::new_from(&mut cursor, SECTOR, [0x11; 16]).expect("new GPT");
        gpt[1] = gptman::GPTPartitionEntry {
            partition_type_guid: FAT_GPT_TYPES[2],
            unique_partition_guid: [0x22; 16],
            starting_lba: u64::from(PART_START_SECTOR),
            ending_lba: u64::from(PART_START_SECTOR + FAT_SECTORS - 1),
            attribute_bits: 0,
            partition_name: "bootfs".into(),
        };
        gptman::GPT::write_protective_mbr_into(&mut cursor, SECTOR).expect("protective MBR");
        gpt.write_into(&mut cursor).expect("write GPT");
    }

    #[test]
    fn a_gpt_image_lists_its_partitions_by_name() {
        let mut image = vec![0u8; IMAGE_SECTORS as usize * SECTOR as usize];
        gpt_table(&mut image);
        assert_eq!(
            image_partitions(&mut Cursor::new(image)),
            Ok(vec![ImagePartition {
                name: "bootfs".to_string(),
                offset: u64::from(PART_START_SECTOR) * SECTOR,
                len: u64::from(FAT_SECTORS) * SECTOR,
                fat: true,
            }])
        );
        assert!(image_partitions(&mut Cursor::new(vec![
            0u8;
            IMAGE_SECTORS as usize
                * SECTOR as usize
        ]))
        .is_err());
    }

    fn build_image() -> Vec<u8> {
        build_image_with(mbr_table)
    }

    fn build_image_with(table: fn(&mut [u8])) -> Vec<u8> {
        let total_bytes = IMAGE_SECTORS as usize * SECTOR as usize;
        let mut image = vec![0u8; total_bytes];
        table(&mut image);

        let part_off = PART_START_SECTOR as usize * SECTOR as usize;
        let part_len = FAT_SECTORS as usize * SECTOR as usize;
        {
            let slice = fscommon::StreamSlice::new(
                Cursor::new(&mut image[part_off..part_off + part_len]),
                0,
                part_len as u64,
            )
            .expect("slice for format");
            fatfs::format_volume(
                slice,
                fatfs::FormatVolumeOptions::new().fat_type(fatfs::FatType::Fat32),
            )
            .expect("format FAT");
        }

        {
            let slice = fscommon::StreamSlice::new(
                Cursor::new(&mut image[part_off..part_off + part_len]),
                0,
                part_len as u64,
            )
            .expect("slice for seed");
            let fs = fatfs::FileSystem::new(slice, fatfs::FsOptions::new()).expect("open seed fs");
            let mut f = fs
                .root_dir()
                .create_file("cmdline.txt")
                .expect("create cmdline");
            f.write_all(b"console=serial0,115200 root=PARTUUID=abcd rootwait")
                .expect("write cmdline");
        }

        image
    }

    fn cloud_init_config() -> ProvisionConfig {
        ProvisionConfig {
            hostname: Some("aircast".into()),
            wifi: Some(WifiConfig {
                ssid: "IEEE".into(),
                password: "password".into(),
                country: "US".into(),
            }),
            access: None,
            encryption: None,
            fight_mode: false,
            restore: None,
            cloud_enroll: None,
            aircastd: None,
            extensions: Vec::new(),
            init_format: InitFormat::CloudInit,
        }
    }

    fn read_fat_bytes(image: &[u8], name: &str) -> Option<Vec<u8>> {
        let part_off = PART_START_SECTOR as usize * SECTOR as usize;
        let part_len = FAT_SECTORS as usize * SECTOR as usize;
        let mut owned = image[part_off..part_off + part_len].to_vec();
        let slice = fscommon::StreamSlice::new(Cursor::new(&mut owned), 0, part_len as u64).ok()?;
        let fs = fatfs::FileSystem::new(slice, fatfs::FsOptions::new()).ok()?;
        let mut f = fs.root_dir().open_file(name).ok()?;
        let mut bytes = Vec::new();
        f.read_to_end(&mut bytes).ok()?;
        Some(bytes)
    }

    fn read_fat_file(image: &[u8], name: &str) -> Option<String> {
        read_fat_bytes(image, name).and_then(|bytes| String::from_utf8(bytes).ok())
    }

    fn aircastd_update(name: &str, deb: &[u8]) -> crate::AircastdUpdate {
        let path = std::env::temp_dir().join(format!("aircastd-{name}-{}.deb", std::process::id()));
        std::fs::write(&path, deb).expect("write deb");
        crate::AircastdUpdate {
            version: "v0.4.6-rc.19 (beta)".into(),
            sha256: crate::aircastd::sha256_hex(deb),
            deb: path.to_string_lossy().into(),
        }
    }

    fn flash_with_aircastd(update: crate::AircastdUpdate) -> (Vec<u8>, Option<AircastdOutcome>) {
        let (card, outcome) = flash_with(Some(update), Vec::new());
        (card, outcome.aircastd)
    }

    fn flash_with(
        aircastd: Option<crate::AircastdUpdate>,
        extensions: Vec<crate::CardExtension>,
    ) -> (Vec<u8>, CardOutcome) {
        let image = build_image();
        let mut device = MemDevice::zeroed(image.len());
        let params = FlashParams {
            image_len: image.len() as u64,
            verify: true,
        };
        let cfg = ProvisionConfig {
            aircastd,
            extensions,
            ..cloud_init_config()
        };
        let outcome = flash(
            &mut device,
            &mut Cursor::new(image),
            &params,
            &cfg,
            &mut |_, _, _| {},
        )
        .expect("a package problem must not fail the flash");
        (device.into_bytes(), outcome)
    }

    #[test]
    fn the_newest_aircastd_lands_in_aircast_update_with_its_checksum() {
        let deb: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        let (card, outcome) = flash_with_aircastd(aircastd_update("lands", &deb));

        assert_eq!(
            outcome,
            Some(AircastdOutcome::Added("v0.4.6-rc.19 (beta)".into()))
        );
        assert_eq!(
            read_fat_bytes(&card, "aircast-update/aircastd.deb"),
            Some(deb.clone())
        );
        assert_eq!(
            read_fat_file(&card, "aircast-update/aircastd.deb.sha256"),
            Some(format!("{}\n", crate::aircastd::sha256_hex(&deb)))
        );
        assert!(read_fat_file(&card, "user-data").is_some_and(|u| u.contains("hostname: aircast")));
    }

    fn card_package(file: &str, deb: &[u8]) -> crate::CardPackage {
        let update = aircastd_update(file, deb);
        crate::CardPackage {
            file: file.into(),
            sha256: update.sha256,
            deb: update.deb,
        }
    }

    #[test]
    fn extensions_land_next_to_the_packages_they_need() {
        let extension = |name: &str, packages| crate::CardExtension {
            name: name.into(),
            packages,
            settings: (name == "Flight log").then(|| crate::CardFile {
                file: "aircast-flightlog.json".into(),
                contents: r#"{"keep":"30"}"#.into(),
            }),
            way_in: false,
        };
        let (card, outcome) = flash_with(
            Some(aircastd_update("with-extensions", b"aircastd")),
            vec![
                extension(
                    "Tailscale",
                    vec![
                        card_package("aircast-tailscale.deb", b"extension"),
                        card_package("aircast-tailscale_tailscale.deb", b"tailscale"),
                    ],
                ),
                extension(
                    "Broken",
                    vec![crate::CardPackage {
                        sha256: "0".repeat(64),
                        ..card_package("aircast-broken.deb", b"broken")
                    }],
                ),
                extension(
                    "Flight log",
                    vec![card_package("aircast-flightlog.deb", b"flightlog")],
                ),
            ],
        );

        assert!(matches!(outcome.aircastd, Some(AircastdOutcome::Added(_))));
        assert_eq!(
            outcome
                .extensions
                .iter()
                .map(|e| (e.name.as_str(), e.skipped.is_some()))
                .collect::<Vec<_>>(),
            [
                ("Tailscale", false),
                ("Broken", true),
                ("Flight log", false)
            ]
        );
        [
            ("aircast-tailscale.deb", b"extension".as_slice()),
            ("aircast-tailscale_tailscale.deb", b"tailscale"),
            ("aircast-flightlog.deb", b"flightlog"),
        ]
        .into_iter()
        .for_each(|(file, deb)| {
            let path = format!("aircast-extensions/{file}");
            assert_eq!(read_fat_bytes(&card, &path).as_deref(), Some(deb), "{file}");
            assert_eq!(
                read_fat_file(&card, &format!("{path}.sha256")),
                Some(format!("{}\n", crate::aircastd::sha256_hex(deb)))
            );
        });
        assert_eq!(
            read_fat_file(&card, "aircast-extensions/aircast-flightlog.json").as_deref(),
            Some(r#"{"keep":"30"}"#)
        );
        assert_eq!(
            read_fat_bytes(&card, "aircast-extensions/aircast-broken.deb"),
            None
        );
        assert_eq!(
            read_fat_bytes(&card, "aircast-update/aircastd.deb").as_deref(),
            Some(b"aircastd".as_slice())
        );
        assert!(!card
            .as_chunks::<128>()
            .0
            .iter()
            .any(|entries| crate::aircastd::has_lfn_dot_entries(entries)));
    }

    #[test]
    fn fight_mode_fails_the_write_when_no_vpn_got_on_the_card() {
        let write = |fight_mode, second_works: bool| {
            let image = build_image();
            let mut device = MemDevice::zeroed(image.len());
            let params = FlashParams {
                image_len: image.len() as u64,
                verify: true,
            };
            let vpn = |name: &str, works: bool| {
                let package = card_package(&format!("fight-{name}-{fight_mode}-{works}"), b"vpn");
                crate::CardExtension {
                    name: name.into(),
                    packages: vec![crate::CardPackage {
                        sha256: match works {
                            true => package.sha256.clone(),
                            false => "0".repeat(64),
                        },
                        ..package
                    }],
                    settings: None,
                    way_in: true,
                }
            };
            let cfg = ProvisionConfig {
                fight_mode,
                extensions: vec![vpn("one", false), vpn("two", second_works)],
                ..cloud_init_config()
            };
            flash(
                &mut device,
                &mut Cursor::new(image),
                &params,
                &cfg,
                &mut |_, _, _| {},
            )
        };
        assert!(write(false, false).is_ok_and(|outcome| outcome.extensions[0].skipped.is_some()));
        assert!(write(true, true).is_ok(), "one VPN is enough to get in");
        assert!(write(true, false).is_err_and(|why| why.contains("No-trace mode needs a VPN")));
    }

    #[test]
    fn aircast_update_starts_with_plain_dot_entries_as_fsck_expects() {
        let (card, _) = flash_with_aircastd(aircastd_update("dots", b"deb"));
        let entries: Vec<&[u8; 32]> = card.as_chunks::<32>().0.iter().collect();
        let dots: Vec<usize> = entries
            .windows(2)
            .enumerate()
            .filter(|(_, pair)| {
                pair[0][..11] == *b".          " && pair[1][..11] == *b"..         "
            })
            .map(|(at, _)| at)
            .collect();

        assert_eq!(dots.len(), 1, "one new directory");
        let dotdot = entries[dots[0] + 1];
        assert_eq!(
            [dotdot[20], dotdot[21], dotdot[26], dotdot[27]],
            [0; 4],
            "its parent is the root"
        );
        assert!(!card
            .as_chunks::<128>()
            .0
            .iter()
            .any(|entries| crate::aircastd::has_lfn_dot_entries(entries)));
    }

    #[test]
    fn no_room_on_the_boot_partition_skips_aircastd_and_leaves_the_card_alone() {
        let deb = vec![7u8; FAT_SECTORS as usize * SECTOR as usize];
        let (card, outcome) = flash_with_aircastd(aircastd_update("full", &deb));

        assert!(
            matches!(&outcome, Some(AircastdOutcome::Skipped(why)) if why.contains("no room")),
            "{outcome:?}"
        );
        assert_eq!(read_fat_bytes(&card, "aircast-update/aircastd.deb"), None);
        assert!(read_fat_file(&card, "user-data").is_some());
    }

    #[test]
    fn a_download_that_is_missing_or_does_not_match_its_checksum_is_not_written() {
        let tampered = crate::AircastdUpdate {
            sha256: "0".repeat(64),
            ..aircastd_update("tampered", b"deb")
        };
        let missing = crate::AircastdUpdate {
            deb: "/nonexistent/aircastd.deb".into(),
            ..aircastd_update("missing", b"deb")
        };

        [(tampered, "checksum"), (missing, "couldn't read")]
            .into_iter()
            .for_each(|(update, why)| {
                let (card, outcome) = flash_with_aircastd(update);
                assert!(
                    matches!(&outcome, Some(AircastdOutcome::Skipped(said)) if said.contains(why)),
                    "{outcome:?}"
                );
                assert_eq!(read_fat_bytes(&card, "aircast-update/aircastd.deb"), None);
            });
    }

    #[test]
    fn flash_writes_verifies_and_customizes() {
        let image = build_image();
        let image_len = image.len() as u64;
        let mut device = MemDevice::zeroed(image.len());

        let cfg = cloud_init_config();
        let params = FlashParams {
            image_len,
            verify: true,
        };

        let mut reader = Cursor::new(image.clone());
        flash(&mut device, &mut reader, &params, &cfg, &mut |_, _, _| {})
            .expect("flash should succeed and verify");

        let written = device.into_bytes();

        assert_eq!(
            &written[..SECTOR as usize],
            &image[..SECTOR as usize],
            "MBR on device must match the image"
        );

        let net = read_fat_file(&written, "network-config").expect("network-config exists");
        assert!(net.contains(PSK), "network-config must contain derived PSK");
        assert!(
            !net.contains("password: \"password\""),
            "no plaintext passphrase"
        );

        let user = read_fat_file(&written, "user-data").expect("user-data exists");
        assert!(user.contains("hostname: aircast"));

        assert!(read_fat_file(&written, "meta-data").is_some());
    }

    #[test]
    fn a_gpt_image_gets_its_boot_partition_customized() {
        let image = build_image_with(gpt_table);
        let mut device = MemDevice::zeroed(image.len());
        let params = FlashParams {
            image_len: image.len() as u64,
            verify: true,
        };

        flash(
            &mut device,
            &mut Cursor::new(image),
            &params,
            &cloud_init_config(),
            &mut |_, _, _| {},
        )
        .expect("flash a GPT image");

        let written = device.into_bytes();
        let user = read_fat_file(&written, "user-data").expect("user-data exists");
        assert!(user.contains("hostname: aircast"));
    }

    #[test]
    fn a_boot_loader_mbr_partition_gets_customized() {
        let mut device = MemDevice {
            cur: Cursor::new(build_image_with(boot_loader_mbr_table)),
        };

        customize_image(&mut device, &cloud_init_config()).expect("customize image");

        let user = read_fat_file(&device.into_bytes(), "user-data").expect("user-data exists");
        assert!(user.contains("hostname: aircast"));
    }

    #[test]
    fn an_image_file_is_customized_in_place() {
        let path =
            std::env::temp_dir().join(format!("aircast-customize-{}.img", std::process::id()));
        std::fs::write(&path, build_image_with(gpt_table)).expect("write image");
        let mut file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .expect("open image");

        customize_image(&mut file, &cloud_init_config()).expect("customize image");

        let customized = std::fs::read(&path).expect("read image");
        let _ = std::fs::remove_file(&path);
        assert!(read_fat_file(&customized, "network-config").is_some_and(|n| n.contains(PSK)));
    }

    #[test]
    fn firstrun_appends_cmdline() {
        let image = build_image();
        let image_len = image.len() as u64;
        let mut device = MemDevice::zeroed(image.len());

        let cfg = ProvisionConfig {
            hostname: Some("aircast".into()),
            wifi: Some(WifiConfig {
                ssid: "IEEE".into(),
                password: "password".into(),
                country: "US".into(),
            }),
            access: None,
            encryption: None,
            fight_mode: false,
            restore: None,
            cloud_enroll: None,
            aircastd: None,
            extensions: Vec::new(),
            init_format: InitFormat::FirstRun,
        };
        let params = FlashParams {
            image_len,
            verify: false,
        };

        let mut reader = Cursor::new(image);
        flash(&mut device, &mut reader, &params, &cfg, &mut |_, _, _| {}).expect("flash firstrun");

        let written = device.into_bytes();
        let script = read_fat_file(&written, "firstrun.sh").expect("firstrun.sh exists");
        assert!(script.contains(&format!("psk={PSK}")));

        let cmdline = read_fat_file(&written, "cmdline.txt").expect("cmdline.txt exists");
        assert!(
            cmdline.contains("console=serial0,115200"),
            "kept original cmdline"
        );
        assert!(
            cmdline.contains("systemd.run=/boot/firstrun.sh"),
            "appended firstrun fragment"
        );
    }

    #[test]
    fn fight_mode_with_a_vpn_lands_its_flag_on_the_card() {
        let image = build_image();
        let image_len = image.len() as u64;
        let mut device = MemDevice::zeroed(image.len());

        let cfg = ProvisionConfig {
            hostname: None,
            wifi: None,
            access: None,
            encryption: None,
            fight_mode: true,
            restore: None,
            cloud_enroll: None,
            aircastd: None,
            extensions: vec![crate::CardExtension {
                name: "VPN".into(),
                packages: vec![card_package("fight-alone.deb", b"vpn")],
                settings: None,
                way_in: true,
            }],
            init_format: InitFormat::CloudInit,
        };
        let params = FlashParams {
            image_len,
            verify: false,
        };

        let mut reader = Cursor::new(image);
        flash(&mut device, &mut reader, &params, &cfg, &mut |_, _, _| {})
            .expect("flash a fight card");

        let written = device.into_bytes();
        assert_eq!(
            read_fat_file(&written, "aircast-fight-mode").as_deref(),
            Some("")
        );
        assert!(read_fat_file(&written, "user-data").is_none());
    }

    #[test]
    fn a_restore_bundle_lands_on_the_boot_partition_as_is() {
        let image = build_image_with(gpt_table);
        let mut device = MemDevice::zeroed(image.len());
        let bundle = r#"{"created":"2026-11-01T12:00:00Z","files":[{"data":"e30=","mode":384,"path":"/var/lib/aircastd/gimbal.json"}],"format":1,"hostname":"falcon","sameDrone":false}"#;
        let cfg = ProvisionConfig {
            hostname: None,
            wifi: None,
            access: None,
            encryption: None,
            fight_mode: false,
            restore: Some(bundle.into()),
            cloud_enroll: None,
            aircastd: None,
            extensions: Vec::new(),
            init_format: InitFormat::CloudInit,
        };
        let params = FlashParams {
            image_len: image.len() as u64,
            verify: false,
        };

        flash(
            &mut device,
            &mut Cursor::new(image),
            &params,
            &cfg,
            &mut |_, _, _| {},
        )
        .expect("flash a restore card");

        let written = device.into_bytes();
        assert_eq!(
            read_fat_file(&written, "aircast-restore.json").as_deref(),
            Some(bundle)
        );
        assert!(read_fat_file(&written, "user-data").is_none());
    }

    #[test]
    fn flash_wipes_the_tail_of_a_larger_card() {
        let image = build_image();
        let image_len = image.len() as u64;
        let card_len = image.len() + 4 * BLOCK;

        let mut device = MemDevice::zeroed(card_len);
        let last_sector = card_len - SECTOR as usize;
        device.cur.get_mut()[last_sector..last_sector + 8].copy_from_slice(b"EFI PART");

        let cfg = cloud_init_config();
        let params = FlashParams {
            image_len,
            verify: true,
        };

        let mut reader = Cursor::new(image);
        flash(&mut device, &mut reader, &params, &cfg, &mut |_, _, _| {})
            .expect("flash onto an oversized card");

        let written = device.into_bytes();
        assert_eq!(written.len(), card_len, "the card must not grow or shrink");
        assert!(
            written[card_len - BLOCK..].iter().all(|&b| b == 0),
            "a previous card's backup GPT must not survive the flash"
        );
    }

    #[test]
    fn verify_catches_corruption() {
        let image = build_image();
        let image_len = image.len() as u64;

        let corrupt_at = (PART_START_SECTOR as u64 + 100) * SECTOR;
        let mut device = FlakyDevice {
            cur: Cursor::new(vec![0u8; image.len()]),
            corrupt_at,
            corrupted: false,
        };

        let cfg = cloud_init_config();
        let params = FlashParams {
            image_len,
            verify: true,
        };

        let mut reader = Cursor::new(image);
        let err = flash(&mut device, &mut reader, &params, &cfg, &mut |_, _, _| {})
            .expect_err("verify must fail on a corrupted card");
        assert!(err.contains("Verification failed"), "got: {err}");
    }
}

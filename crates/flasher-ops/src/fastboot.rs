use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use android_sparse_image::split::{split_raw, Split};
use fastboot_protocol::nusb::NusbFastBoot;
use flasher_core::ImagePartition;

use super::{format_bytes, BlockDevice};

pub const TARGET: &str = "usb:fastboot";
const NO_BOARD: &str = "No board in fastboot mode is connected";

type Blob = Box<dyn Read + Send>;
type Sent<'a> = &'a mut (dyn FnMut(u64) -> Result<(), String> + Send);

pub fn is_target(path: &str) -> bool {
    path == TARGET
}

async fn find() -> Option<nusb::DeviceInfo> {
    fastboot_protocol::nusb::devices()
        .await
        .ok()
        .and_then(|mut devices| devices.next())
}

pub async fn boards() -> Vec<BlockDevice> {
    find()
        .await
        .map(|info| BlockDevice {
            path: TARGET.to_string(),
            name: format!(
                "{} in fastboot mode, built-in storage",
                info.product_string().unwrap_or("Board")
            ),
            size: 0,
            size_human: "Size checked before writing".to_string(),
            removable: true,
            mounted: false,
            mount_points: vec![],
        })
        .into_iter()
        .collect()
}

fn number(value: &str) -> Option<u64> {
    let value = value.trim();
    match value
        .strip_prefix("0x")
        .or_else(|| value.strip_prefix("0X"))
    {
        Some(hex) => u64::from_str_radix(hex, 16).ok(),
        None => value.parse().ok(),
    }
}

pub fn flashable(parts: Vec<ImagePartition>) -> Result<Vec<ImagePartition>, String> {
    match parts.is_empty() || parts.iter().any(|part| part.name.is_empty()) {
        true => Err(
            "This image can't be written over fastboot: its partitions aren't named after the board's"
                .to_string(),
        ),
        false => Ok(parts),
    }
}

#[allow(async_fn_in_trait)]
pub trait Board {
    async fn var(&mut self, name: &str) -> Option<String>;
    async fn flash(
        &mut self,
        partition: &str,
        size: u32,
        blob: Blob,
        sent: Sent<'_>,
    ) -> Result<(), String>;
    async fn reboot(&mut self) -> Result<(), String>;
}

impl Board for NusbFastBoot {
    async fn var(&mut self, name: &str) -> Option<String> {
        self.get_var(name).await.ok()
    }

    async fn flash(
        &mut self,
        partition: &str,
        size: u32,
        mut blob: Blob,
        sent: Sent<'_>,
    ) -> Result<(), String> {
        let failed = |e: &dyn std::fmt::Display| format!("Writing '{partition}' failed: {e}");
        let mut download = self.download(size).await.map_err(|e| failed(&e))?;
        while download.left() > 0 {
            let buf = download
                .get_mut_data(download.left() as usize)
                .await
                .map_err(|e| failed(&e))?;
            blob.read_exact(buf).map_err(|e| failed(&e))?;
            sent(buf.len() as u64)?;
        }
        download.finish().await.map_err(|e| failed(&e))?;
        NusbFastBoot::flash(self, partition)
            .await
            .map_err(|e| failed(&e))
    }

    async fn reboot(&mut self) -> Result<(), String> {
        NusbFastBoot::reboot(self)
            .await
            .map_err(|e| format!("Could not restart the board: {e}"))
    }
}

async fn size(board: &mut impl Board, partition: &str) -> Option<u64> {
    board
        .var(&format!("partition-size:{partition}"))
        .await
        .and_then(|value| number(&value))
}

async fn fits(board: &mut impl Board, part: &ImagePartition) -> Result<(), String> {
    let size = size(board, &part.name)
        .await
        .ok_or_else(|| format!("The board has no '{}' partition to write", part.name))?;
    match part.len > size {
        true => Err(format!(
            "The image's '{}' partition needs {} but the board's holds {}",
            part.name,
            format_bytes(part.len),
            format_bytes(size)
        )),
        false => Ok(()),
    }
}

async fn placed(board: &mut impl Board, parts: &[ImagePartition]) -> Vec<ImagePartition> {
    let mut placed: Vec<ImagePartition> = Vec::new();
    for part in parts {
        let rides = part.fat && size(board, &part.name).await.is_none();
        match placed.last_mut() {
            Some(host) if rides && host.offset + host.len == part.offset => host.len += part.len,
            _ => placed.push(part.clone()),
        }
    }
    placed
}

fn blob(image: &Path, part: &ImagePartition, split: &Split) -> Result<Blob, String> {
    let header: Blob = Box::new(std::io::Cursor::new(split.header.to_bytes()));
    split.chunks.iter().try_fold(header, |blob, chunk| {
        let real = chunk.size.min(part.len.saturating_sub(chunk.offset));
        let mut file =
            std::fs::File::open(image).map_err(|e| format!("Failed to open the image: {e}"))?;
        file.seek(SeekFrom::Start(part.offset + chunk.offset))
            .map_err(|e| format!("Failed to read the image: {e}"))?;
        Ok(Box::new(
            blob.chain(std::io::Cursor::new(chunk.header.to_bytes()))
                .chain(file.take(real))
                .chain(std::io::repeat(0).take(chunk.size - real)),
        ) as Blob)
    })
}

pub async fn write_to(
    board: &mut impl Board,
    image: &Path,
    parts: &[ImagePartition],
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(u64, u64) + Send),
) -> Result<(), String> {
    let max = board
        .var("max-download-size")
        .await
        .and_then(|value| number(&value))
        .ok_or("The board didn't say how much it takes at once")?;
    let parts = placed(board, parts).await;
    for part in &parts {
        fits(board, part).await?;
    }
    let total: u64 = parts.iter().map(|part| part.len).sum();
    let mut done = 0u64;
    for part in &parts {
        let splits = split_raw(part.len, max)
            .map_err(|e| format!("Can't split '{}' for the board: {e}", part.name))?;
        for split in &splits {
            board
                .flash(
                    &part.name,
                    split.sparse_size() as u32,
                    blob(image, part, split)?,
                    &mut |bytes| match cancel.load(Ordering::SeqCst) {
                        true => Err("Cancelled".to_string()),
                        false => {
                            done = (done + bytes).min(total);
                            progress(done, total);
                            Ok(())
                        }
                    },
                )
                .await?;
        }
    }
    board.reboot().await
}

pub async fn write(
    image: &Path,
    parts: &[ImagePartition],
    cancel: Arc<AtomicBool>,
    progress: &mut (dyn FnMut(u64, u64) + Send),
) -> Result<(), String> {
    let info = find().await.ok_or(NO_BOARD)?;
    let mut board = NusbFastBoot::from_info(&info)
        .await
        .map_err(|e| format!("Could not open the board over USB: {e}"))?;
    write_to(&mut board, image, parts, &cancel, progress).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use android_sparse_image::{
        ChunkHeader, ChunkType, FileHeader, CHUNK_HEADER_BYTES_LEN, FILE_HEADER_BYTES_LEN,
    };
    use std::collections::HashMap;

    const MAX: u64 = 64 * 1024;

    #[derive(Default)]
    struct FakeBoard {
        max: u64,
        sizes: HashMap<String, u64>,
        storage: HashMap<String, Vec<u8>>,
        downloads: Vec<u32>,
        rebooted: bool,
    }

    impl FakeBoard {
        fn with(partitions: &[(&str, u64)]) -> Self {
            Self {
                max: MAX,
                sizes: partitions
                    .iter()
                    .map(|(name, size)| (name.to_string(), *size))
                    .collect(),
                ..Self::default()
            }
        }
    }

    impl Board for FakeBoard {
        async fn var(&mut self, name: &str) -> Option<String> {
            match name.strip_prefix("partition-size:") {
                Some(partition) => Some(
                    self.sizes
                        .get(partition)
                        .map_or(String::new(), |size| format!("0x{size:x}")),
                ),
                None => (name == "max-download-size").then(|| self.max.to_string()),
            }
        }

        async fn flash(
            &mut self,
            partition: &str,
            size: u32,
            mut blob: Blob,
            sent: Sent<'_>,
        ) -> Result<(), String> {
            assert!(u64::from(size) <= self.max, "a piece is over the limit");
            let mut sparse = vec![0u8; size as usize];
            for piece in sparse.chunks_mut(4096) {
                blob.read_exact(piece).map_err(|e| e.to_string())?;
                sent(piece.len() as u64)?;
            }
            assert_eq!(blob.read(&mut [0u8; 1]).unwrap(), 0, "the piece is longer");
            let header =
                FileHeader::from_bytes(sparse[..FILE_HEADER_BYTES_LEN].try_into().unwrap())
                    .unwrap();
            let block = header.block_size.get() as usize;
            let storage = self.storage.entry(partition.to_string()).or_default();
            (0..header.chunks).fold((FILE_HEADER_BYTES_LEN, 0usize), |(at, out), _| {
                let chunk = ChunkHeader::from_bytes(
                    sparse[at..at + CHUNK_HEADER_BYTES_LEN].try_into().unwrap(),
                )
                .unwrap();
                let data = at + CHUNK_HEADER_BYTES_LEN;
                let len = chunk.chunk_size as usize * block;
                if chunk.chunk_type == ChunkType::Raw {
                    if storage.len() < out + len {
                        storage.resize(out + len, 0xee);
                    }
                    storage[out..out + len].copy_from_slice(&sparse[data..data + len]);
                }
                (at + chunk.total_size as usize, out + len)
            });
            self.downloads.push(size);
            Ok(())
        }

        async fn reboot(&mut self) -> Result<(), String> {
            self.rebooted = true;
            Ok(())
        }
    }

    struct Image {
        path: std::path::PathBuf,
        bytes: Vec<u8>,
        parts: Vec<ImagePartition>,
    }

    impl Drop for Image {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.path);
        }
    }

    fn image(name: &str, lens: &[(&str, u64)]) -> Image {
        let parts: Vec<ImagePartition> = lens
            .iter()
            .scan(1024u64, |offset, (name, len)| {
                let part = ImagePartition {
                    name: name.to_string(),
                    offset: *offset,
                    len: *len,
                    fat: false,
                };
                *offset += len;
                Some(part)
            })
            .collect();
        let end = parts.last().map_or(0, |part| part.offset + part.len) + 1024;
        let bytes: Vec<u8> = (0..end).map(|i| (i * 31 % 251) as u8 + 1).collect();
        let path = std::env::temp_dir().join(format!(
            "aircast-fastboot-test-{}-{name}.img",
            std::process::id()
        ));
        std::fs::write(&path, &bytes).unwrap();
        Image { path, bytes, parts }
    }

    fn of<'a>(image: &'a Image, name: &str) -> &'a [u8] {
        let part = image.parts.iter().find(|part| part.name == name).unwrap();
        &image.bytes[part.offset as usize..(part.offset + part.len) as usize]
    }

    fn part(name: &str) -> ImagePartition {
        ImagePartition {
            name: name.to_string(),
            offset: 0,
            len: 512,
            fat: false,
        }
    }

    #[test]
    fn only_the_fastboot_target_is_one() {
        assert!(is_target("usb:fastboot"));
        assert!(!is_target("usb:rk3588") && !is_target("/dev/disk4"));
        assert!(crate::usbboard::is_target(TARGET));
    }

    #[test]
    fn the_board_reports_sizes_in_hex_or_decimal() {
        assert_eq!(number("0x10000000"), Some(268_435_456));
        assert_eq!(number(" 4096 "), Some(4096));
        assert_eq!(number("lots"), None);
    }

    #[test]
    fn an_image_is_flashable_when_every_partition_is_named() {
        assert_eq!(
            flashable(vec![part("boot"), part("rootfs")]).map(|parts| parts.len()),
            Ok(2)
        );
        assert!(flashable(vec![part("boot"), part("")]).is_err());
        assert!(flashable(vec![]).is_err());
    }

    #[tokio::test]
    async fn a_settings_partition_the_board_lacks_rides_at_the_end_of_the_one_before_it() {
        let mut image = image(
            "rider",
            &[
                ("boot", 512 * 20),
                ("bootfs", 512 * 9),
                ("rootfs", 512 * 40),
            ],
        );
        image.parts[1].fat = true;
        let mut board = FakeBoard::with(&[("boot", 512 * 29), ("rootfs", 1 << 20)]);
        write_to(
            &mut board,
            &image.path,
            &image.parts,
            &AtomicBool::new(false),
            &mut |_, _| {},
        )
        .await
        .unwrap();
        assert_eq!(
            board.storage["boot"][..512 * 29],
            [of(&image, "boot"), of(&image, "bootfs")].concat()
        );
        assert_eq!(board.storage["rootfs"][..512 * 40], *of(&image, "rootfs"));
        assert!(!board.storage.contains_key("bootfs"));

        let mut small = FakeBoard::with(&[("boot", 512 * 28), ("rootfs", 1 << 20)]);
        let refused = write_to(
            &mut small,
            &image.path,
            &image.parts,
            &AtomicBool::new(false),
            &mut |_, _| {},
        )
        .await;
        assert!(refused.unwrap_err().contains("'boot' partition needs"));
        assert!(small.storage.is_empty());
    }

    #[tokio::test]
    async fn every_partition_lands_on_the_board_byte_for_byte() {
        let image = image("whole", &[("boot", 512 * 37), ("rootfs", 300 * 1024 + 512)]);
        let mut board = FakeBoard::with(&[("boot", 1 << 20), ("rootfs", 1 << 20)]);
        let mut seen = Vec::new();
        write_to(
            &mut board,
            &image.path,
            &image.parts,
            &AtomicBool::new(false),
            &mut |done, total| seen.push((done, total)),
        )
        .await
        .unwrap();

        ["boot", "rootfs"].iter().for_each(|name| {
            let (written, wanted) = (&board.storage[*name], of(&image, name));
            assert_eq!(&written[..wanted.len()], wanted, "{name}");
            assert!(written[wanted.len()..].iter().all(|&b| b == 0), "{name}");
        });
        assert!(board.downloads.len() > 2, "rootfs goes in several pieces");
        assert!(board.rebooted);
        let total = 512 * 37 + 300 * 1024 + 512;
        assert_eq!(seen.last(), Some(&(total, total)));
        assert!(seen.windows(2).all(|pair| pair[0].0 <= pair[1].0));
    }

    #[tokio::test]
    async fn nothing_is_written_when_the_board_lacks_a_partition_or_room() {
        let image = image("refused", &[("boot", 8192), ("rootfs", 16384)]);
        let quiet = &mut |_, _| {};
        let cancel = AtomicBool::new(false);

        let mut no_rootfs = FakeBoard::with(&[("boot", 1 << 20)]);
        let missing = write_to(&mut no_rootfs, &image.path, &image.parts, &cancel, quiet).await;
        assert!(missing.unwrap_err().contains("no 'rootfs' partition"));

        let mut small = FakeBoard::with(&[("boot", 1 << 20), ("rootfs", 4096)]);
        let tight = write_to(&mut small, &image.path, &image.parts, &cancel, quiet).await;
        assert!(tight.unwrap_err().contains("'rootfs' partition needs"));

        [no_rootfs, small].iter().for_each(|board| {
            assert!(board.storage.is_empty() && !board.rebooted);
        });
    }

    #[tokio::test]
    async fn cancelling_stops_the_write_and_leaves_the_board_in_fastboot() {
        let image = image("cancelled", &[("boot", 8192), ("rootfs", 300 * 1024)]);
        let mut board = FakeBoard::with(&[("boot", 1 << 20), ("rootfs", 1 << 20)]);
        let cancel = AtomicBool::new(false);
        let result = write_to(
            &mut board,
            &image.path,
            &image.parts,
            &cancel,
            &mut |done, _| cancel.store(done > 8192, Ordering::SeqCst),
        )
        .await;
        assert_eq!(result, Err("Cancelled".to_string()));
        assert!(!board.rebooted);
        assert_eq!(board.storage["boot"], of(&image, "boot"));
    }
}

---
name: aircast-flasher
description: Flash Aircast OS onto SD cards for Raspberry Pi drones and manage the fleet with aircast-flasher-cli or its MCP tools. Use this whenever someone wants to flash, write, burn or provision an SD card for an Aircast drone or Raspberry Pi; set a card's WiFi, hostname, SSH key, Tailscale or Headscale key, disk encryption (Tang / Aircast Cloud unlock) or fight mode; download an Aircast OS image; find a freshly flashed drone on the network; list drones on the tailnet or sign one in to Tailscale; back up a drone's settings and restore them onto a new card; or list Aircast Cloud cards and mark a lost one — even if they only say "set up a new drone card", "prep falcon-02" or "the card in falcon died".
---

# Aircast Flasher

`aircast-flasher-cli` does everything the Aircast Flasher app does, from a
terminal: list releases and SD cards, write a configured card, then find the
drone once it boots. `aircast-flasher-cli mcp` exposes the same operations as
MCP tools. Both write the same cards as the app, with the same image cache and
the same elevated write helper.

## Pick the interface

- If the `aircast-flasher` MCP server is connected (tools named `flash_card`,
  `list_cards`, …), use those tools: they return JSON and stream progress.
- Otherwise run `aircast-flasher-cli` with `--json` and parse the output.
- Find the binary in this order: `aircast-flasher-cli` on PATH; an existing
  build in an aircast-flasher checkout (`target/release/` or `target/debug/`);
  the latest release (`gh release download -R aircast-one/aircast-flasher -p
  'aircast-flasher-cli_*'`, then unpack the archive for this platform); or build
  it with `just cli` in the repo.

## Quick questions

"Is a card in?", "what's online?", "which releases are there?" need no
flashing and no confirmation — answer them straight from the read-only
commands:

| Command (`--json`) | MCP | Output |
|---|---|---|
| `cards` | `list_cards` | array of `{path, name, size, size_human, mounted, mount_points}`; empty means no card inserted |
| `devices` | `list_devices` | `{tailnet, devices: [{name, address, ip}], offline: [names], notAnswering: [names]}` |
| `releases` | `list_releases` | `{releases: [{version, prerelease, created_at, image}], min_card_bytes}` |
| `extensions` | `list_extensions` | array of `{id, name, summary, size, needsInternet}`; needs Aircast OS v1.1.0 or newer, empty for older ones |
| `find NAME` | `find_device` | `{address}` — `null` until the drone has booted |
| `backups list` | `list_backups` | array of `{id, hostname, created, card}`, newest first; `card` is `null` for backups from an older aircastd |

`devices` lists drones that answer as Aircast on this computer's tailnet.
`offline` names Linux machines on the tailnet that are offline — they may be
drones, servers or other Pis, so call them "offline machines", not drones.
`notAnswering` names online Linux machines that don't answer as Aircast
(a VPS, a Pi without Aircast, or a drone still booting).

## Flashing a card

Flashing erases the whole card, and the wrong disk can be someone's data, so
the disk always comes from what the computer reports — never from a guess.

1. **Find the card.** `aircast-flasher-cli cards --json` (MCP `list_cards`).
   Only removable SD cards are listed. If none, ask the person to insert one;
   if several, ask which, showing each `path`, `name` and `size_human`.
2. **Pick the image.** Default is the newest stable Aircast OS for a
   Raspberry Pi (`releases` shows them; prereleases are marked). For an
   Orange Pi or Radxa board pass its id from `boards` (`list_boards`), e.g.
   `--board orangepi5` (same flag on `releases` and `download`; ask which
   board when the person hasn't said and it isn't a Pi). `boards` also says
   which have no built-in WiFi: for those leave the WiFi flags out unless the
   person has a USB WiFi adapter (the CLI prints a note if WiFi is set anyway). Use `--release vX.Y.Z` for a specific
   version, `--channel staging|development` for other channels, or `--image`
   for a local `.img`, `.img.xz` or `.img.gz`. Fight mode and disk encryption
   need Aircast OS v0.3.6 or newer — older images ignore them, so the CLI
   refuses. If the newest stable is older and the person wants either, offer
   the newest release that qualifies and say when it is a prerelease.
3. **Gather the settings** the person asked for (table below). Leave out what
   they didn't mention — every option has a sensible default. If something
   needed is missing (a WiFi password, which card, a tailnet key for fight
   mode, a beta image), ask for all of it in one message rather than one
   question at a time.
4. **Confirm before erasing.** Tell the person which card will be erased
   (path, name, size) and what will be written, and get a clear yes for that
   disk. Only then pass `--yes` (CLI) or set `confirmErase` to the disk path
   (MCP). The CLI refuses to erase without `--yes` when there's no terminal,
   so the confirmation has to happen in the conversation.
5. **Flash.** Writing needs administrator rights: a password / Touch ID dialog
   appears on the person's screen unless the CLI runs as root (e.g. `sudo`).
   Tell them to approve it. A flash takes a few minutes (download, write,
   verify, configure); the image is cached after the first download.
6. **Hand over.** Report the result: the card is ready to go into the drone.
   If a hostname was set, `find <hostname>` locates the drone once it has
   booted (a few minutes after first power-on).

### Settings

| Want | CLI | MCP `flash_card` field |
|---|---|---|
| Hostname | `--hostname falcon-01` | `hostname` |
| WiFi | `--wifi-ssid NAME` + `AIRCAST_WIFI_PASSWORD` env, `--wifi-country GB` | `wifi: {ssid, password, country}` |
| Ethernet / cellular only | leave WiFi out | leave `wifi` out |
| SSH key | `--ssh-key ~/.ssh/id_ed25519.pub` or the key text | `ssh: {mode: "key", key}` |
| SSH password | `AIRCAST_DEVICE_PASSWORD` env (8+ chars, 12+ in fight mode) | `ssh: {mode: "password", password}` |
| SSH off | `--no-ssh` | `ssh: {mode: "off"}` |
| Tailscale | `AIRCAST_TAILSCALE_KEY` env | `tailscale: {authKey}` |
| Headscale | `AIRCAST_TAILSCALE_KEY` + `--control-server https://hs.example.com` | `tailscale: {authKey, controlServer}` |
| Tailscale, fresh key per card | `AIRCAST_TAILSCALE_KEY=tskey-api-…` | `tailscale: {authKey: "tskey-api-…"}` |
| Headscale, fresh key per card | `AIRCAST_TAILSCALE_KEY=hskey-api-…` + `--control-server URL` + `--headscale-user NAME` | `tailscale: {authKey: "hskey-api-…", controlServer, user}` |
| Disk encryption | `--tang http://10.0.0.5:7500` (repeatable), `--threshold N`, `--cloud-unlock`, `--recovery-file PATH` | `encryption: {tangServers, threshold, cloudUnlock, recoveryFile}` |
| Fight mode | `--fight` | `fightMode: true` |
| Extensions installed on first boot | `--extension ID`, repeat for more | `extensions: ["@aircast/flightlog"]` |
| Restore a backup | `--restore ID --same-drone` or `--new-drone` | `restore: {backup: ID, sameDrone}` |

Pass secrets (WiFi password, device password, tailnet key) through the
environment variables rather than as arguments, so they stay out of shell
history and process listings.

Defaults worth knowing:
- No SSH option: the only key in `~/.ssh` is used; with none or several, the
  image's default login (pi / raspberry) stays on. Say which happened.
- No WiFi country: this computer's country, else `US`.
- Hostnames: lowercase letters, numbers and hyphens.
- WiFi passwords are 8–63 characters. An empty password writes an **open**
  network, so when the person names a WiFi network without its password, ask
  for it — only leave it empty when they say the network is open.

Prefer an API key over a pasted pre-auth key. A Tailscale API access token
comes from https://login.tailscale.com/admin/settings/keys → "Generate access
token" and lasts at most 90 days; a Headscale API key from
`headscale apikeys create --expiration 365d`. The Flasher mints a one-time,
90-day key for each card, so a card booted days later still joins. A
pasted one-time or 1-hour key that is spent or expired by first boot leaves a
fight-mode drone unreachable — it joins WiFi but can never reach the tailnet.

Rules the CLI enforces, so check them before calling:
- **Fight mode** (no logs or video on the drone, reachable only over the
  tailnet) needs a tailnet key, Aircast OS v0.3.6+, and an SSH key, a device
  password of 12+ characters, or SSH turned off — never the image's default
  login. The only key in `~/.ssh` counts; with none or several, pass
  `--ssh-key`, `AIRCAST_DEVICE_PASSWORD` or `--no-ssh` explicitly.
- **Encryption** needs Aircast OS v0.3.6+, at least one key server (a Tang URL or
  `--cloud-unlock`), a threshold no higher than the server count, and a
  recovery file path that doesn't exist yet. The recovery key is written there
  before the card is, and it is the only copy — tell the person to keep it
  somewhere safe. Cloud unlock needs an Aircast Cloud sign-in first.

Every card with Aircast OS v0.4.0-beta.4 or newer also gets the newest aircastd
from the image's apt channel (stable for a stable image, testing for a beta),
installed on first boot if it's newer than the one baked in. The CLI prints
`aircastd: …` before and after the write (MCP: `aircastd` in the result); pass
it on when it says the card keeps the image's own aircastd.

When something is missing, the CLI lists every problem at once
("Fix this to continue: …"). Fix them all and retry rather than one at a time.

## After the flash

- `aircast-flasher-cli find falcon-01` (MCP `find_device`) probes
  `falcon-01.local` and the drone's own hotspot (`http://10.42.0.1`). Nothing
  found right after power-on is normal; it restarts once on first boot.
- `device status falcon-01.local` (MCP `device_status`) says whether it's on a
  tailnet. `device login falcon-01.local [--control-server URL]`
  (MCP `device_tailscale_login`) starts Tailscale sign-in on the drone and
  returns a URL the person must open to approve it.
- `devices` (MCP `list_devices`) lists Aircast drones answering on this
  computer's tailnet. It needs Tailscale installed and signed in here; the
  error says which is missing.

## Backups and restore

A backup is a drone's settings (WiFi, cloud link, tailnet identity, the rest
aircastd keeps), saved on this computer so a dead or replaced card can be
rebuilt.

- **Take one** while the drone is up: `device backup <target>` (MCP
  `backup_device`), where the target is what `devices` lists or
  `NAME.local`. Fight-mode drones answer only over the tailnet, so use their
  tailnet name. It prints the backup id.
- **Restore** when flashing: `--restore ID` plus exactly one of
  `--same-drone` (the card goes back into that aircraft and it returns as the
  same drone; the hostname defaults to the backup's) or `--new-drone` (copy
  the setup onto another aircraft, which gets its own identity). Ask which
  when the person hasn't said — two cards restored as the same drone fight
  over one identity; if `devices` shows that drone online, check they really
  are replacing its card. The drone restores on first boot and restarts once
  more, so give it about 15 minutes.
- A backup's `card` fills in what the person didn't set: fight mode, SSH
  password login (then a device password, `--ssh-key` or `--no-ssh` is
  needed), disk encryption with its key servers and threshold (a recovery
  file is still required), and the control server. Explicit flags win. Each
  setting taken is printed as `From the backup: …` (MCP: `fromBackup` in the
  result, or under the problems) — tell the person what came from the backup.
  For `--same-drone` with the tailnet node in the backup, no tailnet key is
  written or needed, fight mode included: it rejoins as the same node.
- `backups list` / `backups delete ID` (MCP `list_backups`, `delete_backup`)
  shows each backup's age and whether it records the card. Each drone keeps
  its newest 5; the app also backs drones up on its own once a day while it
  runs, and can keep running in the menu bar / system tray to do that. Backups hold secrets and stay on this computer; never print or
  copy their contents.

## Aircast Cloud

Cloud unlock lets an encrypted card unlock anywhere it gets online, until it
is marked lost.

- Sign in: `cloud login` opens the browser and waits for approval. Over MCP,
  `cloud_sign_in` returns the URL (and opens it), then `cloud_sign_in_finish`
  with the returned token waits up to 5 minutes. The session is kept on this
  computer and shared by the CLI and MCP.
- `cloud cards` / `cloud_list_cards`: each card's id, label, last unlock and
  whether it's lost.
- `cloud lost <id> --yes` / `cloud_mark_lost` (with `confirmLabel` set to the
  card's label) — permanent: the card never unlocks again. Only do this when
  the person has said that specific card is lost or stolen.
- "Signed out of Aircast Cloud — sign in again" means the session expired; run
  the sign-in again.

## Errors you'll meet

| Message | Meaning |
|---|---|
| `… isn't a removable SD card on this computer` | Wrong path or the card was removed — run `cards` again |
| `Refusing to erase … without a prompt — pass --yes` | Confirm the disk with the person, then add `--yes` |
| `Card too small` | The image needs a bigger card (about 4 GB minimum) |
| `Elevated flash failed (authorization declined or write error)` | The admin dialog was dismissed, or the card failed — retry, and try another card if it repeats |
| `Tailscale isn't signed in on this computer` | `devices` needs Tailscale running here |
| `… update aircastd on the drone first` | The drone's aircastd has no backup endpoint yet |
| `Couldn't reach … on your tailnet` | The drone is off, still booting, or not on this computer's tailnet |
| `This backup is format N …` | Made by a newer aircastd — update the Flasher before restoring it |
| `No backup named …` | Wrong id — run `backups list` |

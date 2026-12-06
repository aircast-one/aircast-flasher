import test from "node:test";
import assert from "node:assert/strict";

import { classify, dayBefore, isHistorical, summarize } from "./edge-usage.mjs";

const BROWSER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";
const UPDATER = "tauri-plugin-updater/2.11.0";

const row = (path, userAgent, country, ip, count = 1) => ({
  count,
  dimensions: { clientRequestPath: path, userAgent, clientCountryName: country, clientIP: ip },
});

test("an installed app asking for updates is an update check", () => {
  assert.deepEqual(classify("/flasher/latest.json", UPDATER), {
    kind: "update_check",
    os: null,
    version: null,
  });
});

test("a person downloading an installer is a download of that OS and version", () => {
  assert.deepEqual(
    classify("/flasher/v0.3.12/windows/Aircast.Flasher_0.3.12_x64-setup.exe", BROWSER),
    { kind: "download", os: "windows", version: "0.3.12" },
  );
});

test("the updater fetching a new build is an update download", () => {
  assert.deepEqual(
    classify("/flasher/v0.3.12/macos/Aircast.Flasher_universal.app.tar.gz", UPDATER),
    { kind: "update_download", os: "macos", version: "0.3.12" },
  );
});

test("crawlers, our own scripts, signatures and checksums are not people", () => {
  const ignored = [
    ["/flasher/v0.3.10/linux/Aircast.Flasher_0.3.10_amd64.AppImage", "Mozilla/5.0 (compatible; AhrefsBot/7.0)"],
    ["/flasher/v0.3.10/macos/Aircast.Flasher_0.3.10_universal.dmg", "facebookexternalhit/1.1"],
    ["/flasher/v0.3.12/linux/Aircast.Flasher_0.3.12_amd64.deb", "node"],
    ["/flasher/latest.json", "curl/8.7.1"],
    ["/flasher/latest.json", BROWSER],
    ["/flasher/v0.3.12/windows/Aircast.Flasher_0.3.12_x64-setup.exe.sig", BROWSER],
    ["/flasher/v0.3.12/linux/Aircast.Flasher_0.3.12_amd64.AppImage.sha256", BROWSER],
    ["/flasher/releases.json", BROWSER],
  ];
  assert.deepEqual(
    ignored.map(([path, ua]) => classify(path, ua)),
    ignored.map(() => null),
  );
});

test("a day's requests become one event per kind, OS, version and country, counting distinct addresses as installs", () => {
  const events = summarize(
    [
      row("/flasher/latest.json", UPDATER, "US", "1.1.1.1", 3),
      row("/flasher/latest.json", UPDATER, "US", "2.2.2.2"),
      row("/flasher/latest.json", UPDATER, "SG", "3.3.3.3"),
      row("/flasher/v0.3.12/windows/Aircast.Flasher_0.3.12_x64-setup.exe", BROWSER, "GB", "4.4.4.4"),
      row("/flasher/releases.json", "node", "DE", "5.5.5.5", 400),
    ],
    "2026-12-05",
  );
  assert.deepEqual(
    events.map((e) => [e.event, e.properties.country, e.properties.requests, e.properties.installs]),
    [
      ["edge_update_check", "US", 4, 2],
      ["edge_update_check", "SG", 1, 1],
      ["edge_download", "GB", 1, 1],
    ],
  );
  assert.ok(events.every((e) => e.timestamp === "2026-12-05T12:00:00Z"));
  assert.ok(events.every((e) => !JSON.stringify(e).includes("1.1.1.1")));
});

test("a rerun for the same day sends the same event ids, so nothing counts twice", () => {
  const rows = [row("/flasher/latest.json", UPDATER, "US", "1.1.1.1")];
  assert.equal(summarize(rows, "2026-12-05")[0].uuid, summarize(rows, "2026-12-05")[0].uuid);
  assert.notEqual(summarize(rows, "2026-12-05")[0].uuid, summarize(rows, "2026-12-04")[0].uuid);
});

test("days back count whole UTC days before today", () => {
  const now = new Date("2026-12-06T01:30:00Z");
  assert.equal(dayBefore(now, 1), "2026-12-05");
  assert.equal(dayBefore(now, 6), "2026-11-30");
});

test("days three or more back go through PostHog's historical import, newer ones through live capture", () => {
  const now = new Date("2026-12-06T02:17:00Z");
  assert.equal(isHistorical("2026-12-05", now), false);
  assert.equal(isHistorical("2026-12-04", now), false);
  assert.equal(isHistorical("2026-12-03", now), true);
});

test("aggregates never create a person in PostHog", () => {
  const [event] = summarize([row("/flasher/latest.json", UPDATER, "US", "1.1.1.1")], "2026-12-05");
  assert.equal(event.properties.$process_person_profile, false);
});

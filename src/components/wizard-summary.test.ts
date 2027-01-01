import assert from "node:assert/strict";
import { test } from "node:test";

import { buildSummary, type SummaryInput } from "./wizard-summary.ts";
import { defaultHostname } from "./default-hostname.ts";
import { NO_MARKS } from "./restore-card.ts";
import { STEP } from "./wizard-types.ts";

const base: SummaryInput = {
  image: "Aircast OS v0.3.0",
  aircastd: "builtIn",
  extensions: null,
  hostname: "falcon-01",
  ssid: "field-net",
  noWifi: false,
  wifilessBoard: null,
  sshMode: "key-only",
  sshKey: "",
  detectedKeys: [],
  devicePassword: "",
  encryption: null,
  fightMode: false,
  restore: null,
  vpn: false,
  marks: NO_MARKS,
};

const rowOf = (input: SummaryInput, label: string) =>
  buildSummary(input).find((i) => i.label === label);

const valueOf = (input: SummaryInput, label: string) =>
  rowOf(input, label)?.value;

test("names the aircastd going on the card, and that it isn't changed here", () => {
  const row = (aircastd: SummaryInput["aircastd"]) =>
    rowOf({ ...base, aircastd }, "aircastd");
  assert.equal(
    row({ added: "v0.4.6-rc.19 (beta)" })?.value,
    "v0.4.6-rc.19 (beta) · installs on first boot if newer",
  );
  assert.equal(
    row({ added: "v0.4.5" })?.value,
    "v0.4.5 · installs on first boot if newer",
  );
  assert.equal(row("builtIn")?.value, "The version built into the image");
  assert.equal(
    row({ skipped: "couldn't reach apt.aircast.one" })?.value,
    "The version built into the image · couldn't reach apt.aircast.one",
  );
  assert.equal(row(null)?.value, "Checking for the newest…");
  assert.equal(row(null)?.step, STEP.storage);
  assert.equal(row("builtIn")?.warn, undefined);
});

test("names the extensions going on the card", () => {
  const offers = [
    {
      id: "@aircast/flightlog",
      name: "Flight log",
      summary: "",
      category: "",
      icon: "",
      version: "1.0.1",
      size: 1,
      needsInternet: false,
      author: "Aircast",
      permissions: [],
      setup: [],
      tunnel: false,
    },
  ];
  const value = (extensions: SummaryInput["extensions"]) =>
    valueOf({ ...base, extensions }, "Extensions");
  assert.equal(value({ offers, picked: [] }), "None");
  assert.equal(
    value({ offers, picked: ["@aircast/flightlog"] }),
    "Flight log",
  );
  assert.equal(
    value({ offers: undefined, picked: ["@aircast/flightlog"] }),
    "@aircast/flightlog",
  );
  assert.equal(
    buildSummary({ ...base, extensions: null }).some(
      ({ label }) => label === "Extensions",
    ),
    false,
  );
});

test("reports the hostname as the address the device answers on", () => {
  assert.equal(valueOf(base, "Drone name"), "falcon-01.local");
  assert.equal(
    valueOf({ ...base, hostname: "  " }, "Drone name"),
    "Image default",
  );
});

test("says when WiFi is not configured, and flags it", () => {
  assert.equal(valueOf(base, "WiFi"), "field-net");
  assert.equal(rowOf(base, "WiFi")?.warn, undefined);
  assert.equal(valueOf({ ...base, ssid: "" }, "WiFi"), "Not configured");
  assert.equal(rowOf({ ...base, ssid: "" }, "WiFi")?.warn, true);
});

test("skipping WiFi on purpose is stated, not flagged", () => {
  const ethernet = { ...base, ssid: "", noWifi: true };
  assert.equal(valueOf(ethernet, "First connection"), "Ethernet cable");
  assert.equal(rowOf(ethernet, "First connection")?.warn, undefined);
  assert.equal(rowOf(ethernet, "WiFi"), undefined);
});

test("WiFi on a board without it is flagged with the adapter it needs", () => {
  const opi = { ...base, wifilessBoard: "Orange Pi 5" };
  assert.equal(
    valueOf(opi, "WiFi"),
    "field-net — Orange Pi 5 needs a USB WiFi adapter",
  );
  assert.equal(rowOf(opi, "WiFi")?.warn, true);
  assert.equal(
    valueOf({ ...opi, noWifi: true }, "First connection"),
    "Ethernet cable",
  );
});

test("the surviving image default login is flagged", () => {
  assert.equal(rowOf(base, "Device access")?.warn, true);
  assert.equal(
    rowOf({ ...base, sshKey: "ssh-rsa AAAAB3Nz" }, "Device access")?.warn,
    false,
  );
});

test("an empty key or password means the image default login survives", () => {
  assert.equal(
    valueOf(base, "Device access"),
    "Image default (pi / raspberry)",
  );
  assert.equal(
    valueOf({ ...base, sshMode: "password" }, "Device access"),
    "Image default (pi / raspberry)",
  );
});

test("names the key that will be written", () => {
  const key = "ssh-ed25519 AAAAC3Nz pavliha@mac";
  assert.equal(
    valueOf(
      {
        ...base,
        sshKey: key,
        detectedKeys: [{ label: "id_ed25519.pub", contents: key }],
      },
      "Device access",
    ),
    "SSH key · id_ed25519.pub",
  );
  assert.equal(
    valueOf({ ...base, sshKey: key }, "Device access"),
    "SSH key · pavliha@mac",
  );
  assert.equal(
    valueOf({ ...base, sshKey: "ssh-rsa AAAAB3Nz" }, "Device access"),
    "SSH key · pasted",
  );
});

test("reports a set password and a disabled SSH server", () => {
  assert.equal(
    valueOf(
      { ...base, sshMode: "password", devicePassword: "s3cret!" },
      "Device access",
    ),
    "Password for pi",
  );
  assert.equal(
    valueOf({ ...base, sshMode: "disabled" }, "Device access"),
    "SSH disabled",
  );
});

test("the default hostname is the lowest number not already in use", () => {
  assert.equal(defaultHostname(), "aircast-01");
  assert.equal(defaultHostname(["aircast-01"]), "aircast-02");
  assert.equal(defaultHostname(["aircast-01", "aircast-02"]), "aircast-03");
  assert.equal(defaultHostname(["AIRCAST-01", "aircast-03"]), "aircast-02");
  assert.equal(defaultHostname(["falcon", "owel-3"]), "aircast-01");
});

test("reports whether the data partition is encrypted", () => {
  assert.equal(valueOf(base, "Disk encryption"), "Off");
  assert.equal(
    valueOf({ ...base, encryption: { tang: true, cloud: false } }, "Disk encryption"),
    "LUKS2 · your key server",
  );
  assert.equal(
    valueOf({ ...base, encryption: { tang: false, cloud: true } }, "Disk encryption"),
    "LUKS2 · Aircast Cloud",
  );
  assert.equal(
    valueOf({ ...base, encryption: { tang: true, cloud: true } }, "Disk encryption"),
    "LUKS2 · your key server + Aircast Cloud",
  );
});

test("encryption with no usable key server is flagged", () => {
  const row = buildSummary({
    ...base,
    encryption: { tang: false, cloud: false },
  }).find((r) => r.label === "Disk encryption");
  assert.equal(row?.value, "On · no key server yet");
  assert.equal(row?.warn, true);
});

test("no-trace mode is stated either way", () => {
  assert.equal(valueOf(base, "No-trace mode"), "Off");
  assert.equal(
    valueOf({ ...base, fightMode: true, vpn: true }, "No-trace mode"),
    "On · no logs, VPN only",
  );
});

test("no-trace mode without a VPN is flagged as unreachable", () => {
  const stranded = { ...base, fightMode: true };
  assert.equal(valueOf(stranded, "No-trace mode"), "On · needs a VPN with its key");
  assert.equal(rowOf(stranded, "No-trace mode")?.warn, true);
});

test("a restore names the backup and which drone it is for", () => {
  const backup = {
    id: "falcon-20261101120000",
    hostname: "falcon",
    created: "2026-11-01T12:00:00Z",
    card: null,
  };
  assert.equal(valueOf(base, "Restore"), "Off");
  const same = { ...base, restore: { picked: true, backup, sameDrone: true, nameOnly: false } };
  assert.equal(
    valueOf(
      { ...base, restore: { picked: true, backup, sameDrone: true, nameOnly: true } },
      "Restore",
    ),
    `Only the name ${backup.hostname}, no settings`,
  );
  assert.match(valueOf(same, "Restore") ?? "", /^falcon · .+ · same drone$/);
  assert.equal(rowOf(same, "Restore")?.warn, undefined);
  assert.match(
    valueOf({ ...base, restore: { picked: true, backup, sameDrone: false, nameOnly: false } }, "Restore") ??
      "",
    /· new drone$/,
  );
  assert.equal(
    rowOf({ ...base, restore: { picked: true, backup, sameDrone: null, nameOnly: false } }, "Restore")?.warn,
    true,
  );
  assert.equal(
    valueOf({ ...base, restore: { picked: true, backup: null, sameDrone: true, nameOnly: false } }, "Restore"),
    "Backup no longer on this computer",
  );
  const unpicked = {
    ...base,
    restore: { picked: false, backup: null, sameDrone: null, nameOnly: false },
  };
  assert.equal(valueOf(unpicked, "Restore"), "No drone picked yet");
  assert.equal(rowOf(unpicked, "Restore")?.warn, true);
});

test("rows the backup preset say so, and only those", () => {
  const marked = {
    ...base,
    marks: { encryption: true, fight: true, ssh: true },
  };
  assert.deepEqual(
    buildSummary(marked)
      .filter((row) => row.fromBackup)
      .map((row) => row.label),
    ["Device access", "Disk encryption", "No-trace mode"],
  );
  assert.deepEqual(
    buildSummary(base).filter((row) => row.fromBackup),
    [],
  );
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  defaultSshMode,
  isInvalidWifiPassword,
  isWeakDevicePassword,
  joinsOpenNetwork,
  listsNetwork,
  networkChoices,
  networkProblems,
} from "./step-network.validation.ts";

test("networks in range come first, then the ones this computer saved", () => {
  assert.deepEqual(
    networkChoices(["Tenda", "cafe"], ["home", "Tenda", "office"]),
    ["Tenda", "cafe", "home", "office"],
  );
  assert.deepEqual(networkChoices([], ["home"]), ["home"]);
});

test("a network already picked still lists every other one", () => {
  const known = ["home", "Workshop", "iPhone"];
  assert.deepEqual(
    known.filter((n) => listsNetwork(n, "home", known)),
    known,
  );
  assert.deepEqual(
    known.filter((n) => listsNetwork(n, "wORK", known)),
    ["Workshop"],
  );
  assert.deepEqual(
    known.filter((n) => listsNetwork(n, "", known)),
    known,
  );
});

test("an open network needs no password", () => {
  assert.equal(isInvalidWifiPassword(""), false);
});

test("an empty password is called out only for a WiFi the drone will join", () => {
  const wifi = { noWifi: false, ssid: "home", password: "" };
  assert.equal(joinsOpenNetwork(wifi), true);
  assert.equal(joinsOpenNetwork({ ...wifi, password: "hunter22" }), false);
  assert.equal(joinsOpenNetwork({ ...wifi, ssid: " " }), false);
  assert.equal(joinsOpenNetwork({ ...wifi, noWifi: true }), false);
});

test("rejects passphrases WPA cannot hold", () => {
  assert.equal(isInvalidWifiPassword("short"), true);
  assert.equal(isInvalidWifiPassword("z".repeat(64)), true);
});

test("accepts a real passphrase and a raw 64-hex key", () => {
  assert.equal(isInvalidWifiPassword("hunter22"), false);
  assert.equal(isInvalidWifiPassword("a".repeat(63)), false);
  assert.equal(isInvalidWifiPassword("0123456789abcdef".repeat(4)), false);
});

test("SSH starts off unless this computer has a key to install", () => {
  assert.equal(defaultSshMode(""), "disabled");
  assert.equal(defaultSshMode("  "), "disabled");
  assert.equal(defaultSshMode("ssh-ed25519 AAAA me@host"), "key-only");
});

test("no-trace mode takes a longer device password, and never the default", () => {
  assert.equal(isWeakDevicePassword("", false), false);
  assert.equal(isWeakDevicePassword("drone-p1", false), false);
  assert.equal(isWeakDevicePassword("", true), true);
  assert.equal(isWeakDevicePassword("drone-pass1", true), true);
  assert.equal(isWeakDevicePassword("  drone-pass1  ", true), true);
  assert.equal(isWeakDevicePassword("drone-pass12", true), false);
});

test("lists every network problem, in page order", () => {
  const fields = networkProblems({
    noWifi: false,
    ssid: " ",
    password: "short",
    hostname: "Falcon_01",
  }).map((p) => p.field);
  assert.deepEqual(fields, ["ssid", "password", "hostname"]);
});

test("a wired device with a good name has no network problems", () => {
  assert.deepEqual(
    networkProblems({ noWifi: true, ssid: "", password: "short", hostname: "falcon-01" }),
    [],
  );
});

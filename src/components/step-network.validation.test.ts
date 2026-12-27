import assert from "node:assert/strict";
import { test } from "node:test";

import {
  defaultSshMode,
  fightModeUnreachable,
  isInvalidWifiPassword,
  isWeakDevicePassword,
  joinsOpenNetwork,
  keyProviderMismatch,
  listsNetwork,
  networkChoices,
  needsControlServer,
  mintsKeys,
  needsHeadscaleUser,
  networkProblems,
  reusedKeyNotice,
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

test("a blank control server is only a problem once a key exists", () => {
  assert.equal(needsControlServer(true, "", ""), false);
  assert.equal(needsControlServer(true, "", "hskey-auth-abc"), true);
  assert.equal(
    needsControlServer(true, "https://hs.example.com", "hskey-auth-abc"),
    false,
  );
  assert.equal(needsControlServer(false, "", "hskey-auth-abc"), false);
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

test("no-trace mode is unreachable until the drone joins a tailnet", () => {
  assert.equal(fightModeUnreachable(false, "", ""), false);
  assert.equal(fightModeUnreachable(true, "", ""), true);
  assert.equal(fightModeUnreachable(true, "  ", ""), true);
  assert.equal(fightModeUnreachable(true, "hskey-auth-abc", "hs.example.com"), true);
  assert.equal(fightModeUnreachable(true, "tskey-auth-abc", ""), false);
  assert.equal(
    fightModeUnreachable(true, "hskey-auth-abc", "https://hs.example.com"),
    false,
  );
});

test("warns when the saved key already went onto a card", () => {
  const written = { hostname: "pizero2", at: "2026-11-01T00:24:00.000Z" };
  const notice = reusedKeyNotice(written, "hskey-auth-abc") ?? "";
  assert.match(notice, /^Already written to pizero2 on /);
  assert.match(notice, /unless this key is reusable/);
  assert.match(
    reusedKeyNotice({ ...written, hostname: "" }, "hskey-auth-abc") ?? "",
    /^Already written to a card on /,
  );
});

test("a fresh key, or no key, carries no reuse warning", () => {
  assert.equal(reusedKeyNotice(null, "hskey-auth-abc"), null);
  const written = { hostname: "pizero2", at: "2026-11-01T00:24:00.000Z" };
  assert.equal(reusedKeyNotice(written, " "), null);
});

test("a Headscale API key mints per card and needs the user it joins as", () => {
  assert.equal(needsHeadscaleUser(true, "hskey-api-abc-def", " "), true);
  assert.equal(needsHeadscaleUser(true, "hskey-api-abc-def", "pilots"), false);
  assert.equal(needsHeadscaleUser(true, "hskey-auth-abc-def", ""), false);
  assert.equal(needsHeadscaleUser(false, "hskey-api-abc-def", ""), false);
});

test("a key from the other control server is refused on the Access step", () => {
  assert.match(
    keyProviderMismatch(true, " tskey-api-abc-def") ?? "",
    /Tailscale key, but the control server is Headscale/,
  );
  assert.match(keyProviderMismatch(true, "tskey-auth-abc") ?? "", /pick Tailscale/);
  assert.match(
    keyProviderMismatch(false, "hskey-api-abc-def") ?? "",
    /Headscale key, but the control server is Tailscale/,
  );
  assert.match(keyProviderMismatch(false, "hskey-auth-abc") ?? "", /pick Headscale/);
  assert.equal(keyProviderMismatch(false, "tskey-api-abc-def"), null);
  assert.equal(keyProviderMismatch(true, "hskey-api-abc-def"), null);
  assert.equal(keyProviderMismatch(true, "0123456789abcdef"), null);
  assert.equal(keyProviderMismatch(true, ""), null);
});

test("API keys from either control server mint keys, pre-auth keys don't", () => {
  assert.equal(mintsKeys(" tskey-api-abc-def"), true);
  assert.equal(mintsKeys("hskey-api-abc-def"), true);
  assert.equal(mintsKeys("tskey-auth-abc-def"), false);
  assert.equal(mintsKeys("hskey-auth-abc-def"), false);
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

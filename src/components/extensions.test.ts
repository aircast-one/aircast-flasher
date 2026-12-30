import assert from "node:assert/strict";
import { test } from "node:test";

import {
  foundOffers,
  missingSettings,
  optionalSummary,
  pickedExtensions,
  isPassword,
  pickedSettings,
  searchOffers,
  sortOffers,
  isMain,
  takesExtensions,
  togglePick,
  vpns,
  wayInField,
  withPasswords,
  withSetting,
} from "./extensions.ts";

test("extensions exist only from Aircast OS v1.1.0", () => {
  assert.equal(takesExtensions(null), false);
  assert.equal(takesExtensions("v1.0.0"), false);
  assert.equal(takesExtensions("my-own-build.img"), false);
  assert.equal(takesExtensions("aircast-orangepi5-v1.0.0.img.xz"), false);
  assert.equal(takesExtensions("v1.1.0-beta.1"), true);
  assert.equal(takesExtensions("aircast-lite-arm64-v1.1.0.img.xz"), true);
  assert.equal(takesExtensions("v2.0.0"), true);
});

const offer = (id: string, name: string) => ({
  id,
  name,
  summary: "",
  category: "",
  icon: "",
  version: "1.0.0",
  size: 1,
  needsInternet: false,
  author: "Aircast",
  permissions: [],
  setup: [],
  tunnel: false,
});

const offers = [
  offer("@aircast/wfb", "Packet radio"),
  offer("@aircast/modem", "4G modem"),
  offer("@aircast/flightlog", "Flight log"),
];

test("added extensions come first, then the recommended, the rest by name", () => {
  const names = (picked: string[]) =>
    sortOffers(offers, picked).map((o) => o.name);
  assert.deepEqual(names([]), ["Flight log", "4G modem", "Packet radio"]);
  assert.deepEqual(names(["@aircast/wfb"]), [
    "Packet radio",
    "Flight log",
    "4G modem",
  ]);
  assert.deepEqual(names(["@aircast/wfb", "@aircast/flightlog"]), [
    "Flight log",
    "Packet radio",
    "4G modem",
  ]);
});

test("search looks in the name, summary, category and id, for every word", () => {
  const store = [
    ...offers,
    {
      ...offer("@jane/rtk", "RTK corrections"),
      summary: "Feeds a base station to the GPS.",
      category: "Navigation",
    },
  ];
  const found = (query: string) => searchOffers(store, query).map((o) => o.id);
  assert.deepEqual(
    found("  "),
    store.map((o) => o.id),
  );
  assert.deepEqual(found("RADIO"), ["@aircast/wfb"]);
  assert.deepEqual(found("wfb"), ["@aircast/wfb"]);
  assert.deepEqual(found("navigation station"), ["@jane/rtk"]);
  assert.deepEqual(found("navigation radio"), []);
});

test("the store's best matches come first, then what matches here", () => {
  const found = (query: string, fromStore: string[]) =>
    foundOffers(offers, query, fromStore).map((o) => o.id);
  assert.deepEqual(found("radio", ["@aircast/modem", "@aircast/gone"]), [
    "@aircast/modem",
    "@aircast/wfb",
  ]);
  assert.deepEqual(found("raido", ["@aircast/wfb"]), ["@aircast/wfb"]);
  assert.deepEqual(found("raido", []), []);
});

test("a saved pick this image does not offer is not written", () => {
  const saved = ["@aircast/modem", "@aircast/gone"];
  assert.deepEqual(pickedExtensions(offers, saved, []), ["@aircast/modem"]);
  assert.deepEqual(pickedExtensions([], saved, ["@aircast/netbird"]), []);
});

test("picks survive a store that did not answer, so the write can say so", () => {
  assert.deepEqual(pickedExtensions(undefined, ["@aircast/modem"], []), [
    "@aircast/modem",
  ]);
});

test("picking twice keeps one, unpicking removes it", () => {
  assert.deepEqual(togglePick(["a"], "a", true), ["a"]);
  assert.deepEqual(togglePick(["a", "b"], "a", false), ["b"]);
});

test("a drone rejoining its VPNs brings them along without saving them as picks", () => {
  const store = [
    ...offers,
    offer("@aircast/tailscale", "Tailscale"),
    offer("@aircast/netbird", "NetBird"),
  ];
  const saved = ["@aircast/modem"];
  const networks = ["@aircast/tailscale", "@aircast/netbird"];
  assert.deepEqual(pickedExtensions(store, saved, networks), [
    "@aircast/modem",
    ...networks,
  ]);
  assert.deepEqual(pickedExtensions(store, saved, []), saved);
  assert.deepEqual(pickedExtensions(offers, saved, networks), saved);
});

const field = (name: string, more = {}) => ({
  name,
  label: name.toUpperCase(),
  type: "",
  value: "",
  placeholder: "",
  hint: "",
  required: false,
  options: [],
  ...more,
});

const modem = {
  ...offer("@aircast/modem", "4G modem"),
  setup: [
    field("apn", { required: true }),
    field("metered", {
      value: "auto",
      options: [
        { value: "auto", label: "Automatic" },
        { value: "yes", label: "Metered" },
      ],
    }),
  ],
};

test("only picked extensions get their settings, with defaults filled in", () => {
  const saved = {
    "@aircast/modem": { apn: "internet", metered: "gone", old: "x" },
    "@aircast/wfb": { channel: "161" },
  };
  assert.deepEqual(pickedSettings([modem], ["@aircast/modem"], saved), {
    "@aircast/modem": { apn: "internet", metered: "auto" },
  });
  assert.deepEqual(pickedSettings([modem], [], saved), {});
  assert.deepEqual(pickedSettings(undefined, ["@aircast/modem"], saved), {});
});

test("a required setting is asked for only while its extension is picked", () => {
  const missing = (picked: string[], saved = {}) =>
    missingSettings([modem], picked, saved).map(({ message }) => message);
  assert.deepEqual(missing(["@aircast/modem"]), ["4G modem: fill in APN"]);
  assert.deepEqual(missing([]), []);
  assert.deepEqual(
    missing(["@aircast/modem"], withSetting({}, "@aircast/modem", "apn", "web")),
    [],
  );
});

test("folded settings show only what was changed, and never a password", () => {
  const fields = [
    field("apn"),
    modem.setup[1],
    field("pin", { type: "password" }),
  ];
  assert.equal(optionalSummary(fields, undefined), "APN, METERED, PIN");
  assert.equal(
    optionalSummary(fields, { apn: "web", metered: "yes", pin: "4821" }),
    "APN: web, METERED: Metered, PIN",
  );
});

test("a password goes on the card without joining the remembered settings", () => {
  const radio = {
    ...modem,
    id: "@aircast/wfb",
    setup: [
      ...modem.setup,
      { ...modem.setup[0], name: "password", type: "password", required: false },
    ],
  };
  assert.equal(isPassword([radio], "@aircast/wfb", "password"), true);
  assert.equal(isPassword([radio], "@aircast/wfb", "apn"), false);
  assert.equal(isPassword([radio], "@aircast/modem", "password"), false);
  assert.equal(isPassword(undefined, "@aircast/wfb", "password"), false);

  const saved = { "@aircast/wfb": { apn: "web" }, "@aircast/modem": { apn: "x" } };
  const typed = withSetting({}, "@aircast/wfb", "password", "fleet-password");
  assert.deepEqual(withPasswords(saved, typed), {
    "@aircast/wfb": { apn: "web", password: "fleet-password" },
    "@aircast/modem": { apn: "x" },
  });
  assert.deepEqual(saved["@aircast/wfb"], { apn: "web" });
});

test("any VPN with its key lets you in, whoever made it", () => {
  const vpn = (id: string) => ({
    ...offer(id, id),
    tunnel: true,
    setup: [field("key", { type: "password" }), field("server")],
  });
  const store = [modem, vpn("@aircast/netbird"), vpn("@acme/vpn")];
  const keyed = withSetting({}, "@acme/vpn", "key", "abc");
  const both = ["@aircast/netbird", "@acme/vpn"];
  assert.deepEqual(vpns(store, both, keyed, []), ["@acme/vpn"]);
  assert.deepEqual(vpns(store, ["@aircast/modem"], keyed, []), []);
  assert.deepEqual(
    vpns(store, both, {}, ["@aircast/netbird"]),
    ["@aircast/netbird"],
    "a restored identity needs no key",
  );
  assert.deepEqual(vpns(undefined, both, keyed, []), []);
  assert.equal(wayInField(store, [], {}), "add-@aircast/netbird");
  assert.equal(wayInField(store, ["@acme/vpn"], {}), "@acme/vpn-key");
  assert.equal(isMain(store[2], store[2].setup[0]), true);
  assert.equal(isMain(store[2], store[2].setup[1]), false);
});

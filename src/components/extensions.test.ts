import assert from "node:assert/strict";
import { test } from "node:test";

import {
  foundOffers,
  missingSettings,
  pickedExtensions,
  pickedSettings,
  searchOffers,
  sortOffers,
  takesExtensions,
  togglePick,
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
  author: null,
  permissions: [],
  setup: [],
});

const offers = [
  offer("aircast-wfb", "Packet radio"),
  offer("aircast-modem", "4G modem"),
  offer("aircast-flightlog", "Flight log"),
];

test("recommended extensions come first, the rest by name", () => {
  assert.deepEqual(
    sortOffers(offers).map((o) => o.name),
    ["Flight log", "4G modem", "Packet radio"],
  );
});

test("search looks in the name, summary, category and id, for every word", () => {
  const store = [
    ...offers,
    {
      ...offer("ext-rtk", "RTK corrections"),
      summary: "Feeds a base station to the GPS.",
      category: "Navigation",
    },
  ];
  const found = (query: string) => searchOffers(store, query).map((o) => o.id);
  assert.deepEqual(
    found("  "),
    store.map((o) => o.id),
  );
  assert.deepEqual(found("RADIO"), ["aircast-wfb"]);
  assert.deepEqual(found("wfb"), ["aircast-wfb"]);
  assert.deepEqual(found("navigation station"), ["ext-rtk"]);
  assert.deepEqual(found("navigation radio"), []);
});

test("the store's best matches come first, then what matches here", () => {
  const found = (query: string, fromStore: string[]) =>
    foundOffers(offers, query, fromStore).map((o) => o.id);
  assert.deepEqual(found("radio", ["aircast-modem", "aircast-gone"]), [
    "aircast-modem",
    "aircast-wfb",
  ]);
  assert.deepEqual(found("raido", ["aircast-wfb"]), ["aircast-wfb"]);
  assert.deepEqual(found("raido", []), []);
});

test("a saved pick this image does not offer is not written", () => {
  const saved = ["aircast-modem", "aircast-gone"];
  assert.deepEqual(pickedExtensions(offers, saved, false), ["aircast-modem"]);
  assert.deepEqual(pickedExtensions([], saved, true), []);
});

test("picks survive a store that did not answer, so the write can say so", () => {
  assert.deepEqual(pickedExtensions(undefined, ["aircast-modem"], true), [
    "aircast-modem",
  ]);
});

test("picking twice keeps one, unpicking removes it", () => {
  assert.deepEqual(togglePick(["a"], "a", true), ["a"]);
  assert.deepEqual(togglePick(["a", "b"], "a", false), ["b"]);
});

test("remote access brings Tailscale along without saving it as a pick", () => {
  const store = [...offers, offer("aircast-tailscale", "Tailscale")];
  const saved = ["aircast-modem"];
  assert.deepEqual(pickedExtensions(store, saved, true), [
    "aircast-modem",
    "aircast-tailscale",
  ]);
  assert.deepEqual(pickedExtensions(store, saved, false), ["aircast-modem"]);
  assert.deepEqual(pickedExtensions(offers, saved, true), ["aircast-modem"]);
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
  ...offer("aircast-modem", "4G modem"),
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
    "aircast-modem": { apn: "internet", metered: "gone", old: "x" },
    "aircast-wfb": { channel: "161" },
  };
  assert.deepEqual(pickedSettings([modem], ["aircast-modem"], saved), {
    "aircast-modem": { apn: "internet", metered: "auto" },
  });
  assert.deepEqual(pickedSettings([modem], [], saved), {});
  assert.deepEqual(pickedSettings(undefined, ["aircast-modem"], saved), {});
});

test("a required setting is asked for only while its extension is picked", () => {
  const missing = (picked: string[], saved = {}) =>
    missingSettings([modem], picked, saved).map(({ message }) => message);
  assert.deepEqual(missing(["aircast-modem"]), ["4G modem: fill in APN"]);
  assert.deepEqual(missing([]), []);
  assert.deepEqual(
    missing(["aircast-modem"], withSetting({}, "aircast-modem", "apn", "web")),
    [],
  );
});

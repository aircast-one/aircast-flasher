import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canUpdate,
  cloudUrls,
  fleetRows,
  isArmed,
  presence,
  versionLabel,
} from "./fleet.ts";
import type { CloudDevice, Software, TailnetPeer } from "../types.ts";

const peer = (hostName: string, ip: string): TailnetPeer => ({
  hostName,
  dnsName: `${hostName}.tail.ts.net`,
  os: "linux",
  online: true,
  ip,
  sameTailnet: true,
});

const drone = (
  name: string,
  addresses: string[],
  status: CloudDevice["status"] = null,
): CloudDevice => ({ id: `id-${name}`, name, addresses, orgName: "Recon", status });

const reported = (online: boolean, armed: boolean): CloudDevice["status"] => ({
  version: "v0.4.6",
  online,
  at: "2026-12-05T10:00:00Z",
  vehicle: { armed },
});

const software = (patch: Partial<Software>): Software => ({
  version: "v0.4.6",
  candidate: "",
  channel: "testing",
  available: false,
  phase: "",
  checkError: "",
  ...patch,
});

test("a tailnet drone and its cloud record are one row, matched by address or by name", () => {
  const peers = [peer("falcon", "100.64.0.18"), peer("Owel", "100.64.0.20")];
  const devices = [
    drone("renamed-in-cloud", ["192.168.1.7", "100.64.0.18"]),
    drone("owel", []),
  ];
  const rows = fleetRows(peers, devices, peers.map((p) => `http://${p.dnsName}`));
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((row) => [row.name, row.cloud?.name, row.url]),
    [
      ["falcon", "renamed-in-cloud", "http://falcon.tail.ts.net"],
      ["Owel", "owel", "http://Owel.tail.ts.net"],
    ],
  );
  assert.deepEqual(cloudUrls(peers, devices), []);
});

test("a cloud drone off the tailnet is probed on the addresses it reported and reached on the one that answers", () => {
  const devices = [drone("lan-only", ["192.168.1.9", "fd7a::1"])];
  assert.deepEqual(cloudUrls([], devices), [
    "http://192.168.1.9",
    "http://[fd7a::1]",
  ]);
  const [row] = fleetRows([], devices, ["http://[fd7a::1]"]);
  assert.equal(row.url, "http://[fd7a::1]");
  assert.equal(presence(row), "here");
});

test("drones this computer can reach list first, the rest by what the cloud last heard", () => {
  const rows = fleetRows(
    [peer("zulu", "100.64.0.2")],
    [drone("alpha", [], reported(true, false)), drone("bravo", [])],
    ["http://zulu.tail.ts.net"],
  );
  assert.deepEqual(
    rows.map((row) => [row.name, presence(row)]),
    [
      ["zulu", "here"],
      ["alpha", "cloud"],
      ["bravo", "offline"],
    ],
  );
});

test("a tailnet peer that did not answer as aircastd is not a row", () => {
  assert.deepEqual(fleetRows([peer("laptop", "100.64.0.3")], [], []), []);
});

test("the version comes from the drone itself, else from its last cloud report", () => {
  const [row] = fleetRows([], [drone("falcon", [], reported(false, false))], []);
  assert.equal(versionLabel(row, undefined), "v0.4.6");
  assert.equal(
    versionLabel(row, software({ version: "v0.4.7" })),
    "v0.4.7 · testing",
  );
  const [bare] = fleetRows([peer("new", "100.64.0.4")], [], ["http://new.tail.ts.net"]);
  assert.equal(versionLabel(bare, undefined), null);
});

test("only a reachable, disarmed drone with an update waiting can be updated", () => {
  const waiting = software({ available: true, candidate: "v0.4.7" });
  const reach = ["http://falcon.tail.ts.net"];
  const peers = [peer("falcon", "100.64.0.18")];
  const [idle] = fleetRows(peers, [drone("falcon", [], reported(true, false))], reach);
  const [flying] = fleetRows(peers, [drone("falcon", [], reported(true, true))], reach);
  const [stale] = fleetRows(peers, [drone("falcon", [], reported(false, true))], reach);
  const [away] = fleetRows([], [drone("falcon", [], reported(true, false))], []);
  assert.equal(canUpdate(idle, waiting), true);
  assert.equal(canUpdate(flying, waiting), false);
  assert.equal(isArmed(stale), false);
  assert.equal(canUpdate(stale, waiting), true);
  assert.equal(canUpdate(away, waiting), false);
  assert.equal(canUpdate(idle, software({})), false);
  assert.equal(canUpdate(idle, software({ available: true, phase: "installing" })), false);
  assert.equal(canUpdate(idle, undefined), false);
});

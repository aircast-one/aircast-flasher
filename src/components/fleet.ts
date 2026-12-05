import type { CloudDevice, Software, TailnetPeer } from "@/types";

export interface FleetRow {
  key: string;
  name: string;
  url: string | null;
  peer: TailnetPeer | null;
  cloud: CloudDevice | null;
}

export type Presence = "here" | "cloud" | "offline";

export const peerUrl = (peer: TailnetPeer) => `http://${peer.dnsName}`;

const addressUrl = (address: string) =>
  address.split(":").length > 2 ? `http://[${address}]` : `http://${address}`;

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const isPeer = (device: CloudDevice, peer: TailnetPeer) =>
  device.addresses.includes(peer.ip) || sameName(device.name, peer.hostName);

export const cloudUrls = (
  peers: TailnetPeer[],
  devices: CloudDevice[],
): string[] =>
  devices
    .filter((device) => !peers.some((peer) => isPeer(device, peer)))
    .flatMap((device) => device.addresses.map(addressUrl));

export const fleetRows = (
  peers: TailnetPeer[],
  devices: CloudDevice[],
  reachable: readonly string[],
): FleetRow[] => {
  const answering = peers.filter((peer) => reachable.includes(peerUrl(peer)));
  const onTailnet: FleetRow[] = answering.map((peer) => ({
    key: peerUrl(peer),
    name: peer.hostName,
    url: peerUrl(peer),
    peer,
    cloud: devices.find((device) => isPeer(device, peer)) ?? null,
  }));
  const cloudOnly: FleetRow[] = devices
    .filter((device) => !answering.some((peer) => isPeer(device, peer)))
    .map((device) => ({
      key: device.id,
      name: device.name,
      url:
        device.addresses
          .map(addressUrl)
          .find((url) => reachable.includes(url)) ?? null,
      peer: null,
      cloud: device,
    }));
  return [...onTailnet, ...cloudOnly].sort(
    (a, b) =>
      Number(a.url === null) - Number(b.url === null) ||
      a.name.localeCompare(b.name),
  );
};

export const presence = (row: FleetRow): Presence =>
  row.url !== null
    ? "here"
    : row.cloud?.status?.online === true
      ? "cloud"
      : "offline";

export const isArmed = (row: FleetRow): boolean =>
  row.cloud?.status?.online === true &&
  row.cloud.status.vehicle?.armed === true;

export const versionLabel = (
  row: FleetRow,
  software: Software | undefined,
): string | null => {
  const version = software?.version || row.cloud?.status?.version || "";
  const channel = software?.channel ?? "";
  return version === ""
    ? null
    : channel === ""
      ? version
      : `${version} · ${channel}`;
};

export const isUpdating = (software: Software | undefined): boolean =>
  software?.phase === "installing";

export const canUpdate = (
  row: FleetRow,
  software: Software | undefined,
): boolean =>
  row.url !== null &&
  software?.available === true &&
  !isUpdating(software) &&
  !isArmed(row);

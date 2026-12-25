import type { KeyWrite, SshMode } from "@/types";

export interface FieldProblem {
  field: string;
  message: string;
}

const HOSTNAME_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function networkChoices(
  nearby: readonly string[],
  known: readonly string[],
): string[] {
  return [...nearby, ...known.filter((n) => !nearby.includes(n))];
}

export function listsNetwork(
  network: string,
  query: string,
  known: readonly string[],
): boolean {
  return (
    known.includes(query) ||
    network.toLowerCase().includes(query.trim().toLowerCase())
  );
}

export function isValidHostname(value: string): boolean {
  return HOSTNAME_PATTERN.test(value.trim());
}

export function isValidControlServer(value: string): boolean {
  const v = value.trim();
  return v === "" || /^https?:\/\/.+/.test(v);
}

export function needsControlServer(
  selfHosted: boolean,
  controlServer: string,
  authKey: string,
): boolean {
  return selfHosted && controlServer.trim() === "" && authKey.trim() !== "";
}

export function joinsTailnet(authKey: string, controlServer: string): boolean {
  return authKey.trim() !== "" && isValidControlServer(controlServer);
}

export const isHeadscaleApiKey = (authKey: string): boolean =>
  authKey.trim().startsWith("hskey-api-");

export const mintsKeys = (authKey: string): boolean =>
  /^(hskey|tskey)-api-/.test(authKey.trim());

export function keyProviderMismatch(
  selfHosted: boolean,
  authKey: string,
): string | null {
  const key = authKey.trim();
  return selfHosted && key.startsWith("tskey-")
    ? "This is a Tailscale key, but the control server is Headscale — pick Tailscale, or paste a Headscale key (hskey-…)"
    : !selfHosted && key.startsWith("hskey-")
      ? "This is a Headscale key, but the control server is Tailscale — pick Headscale, or paste a Tailscale key (tskey-…)"
      : null;
}

export const needsHeadscaleUser = (
  selfHosted: boolean,
  authKey: string,
  user: string,
): boolean => selfHosted && isHeadscaleApiKey(authKey) && user.trim() === "";

export const keyCardName = (written: KeyWrite): string =>
  written.hostname === "" ? "a card" : written.hostname;

export function reusedKeyNotice(
  written: KeyWrite | null,
  authKey: string,
): string | null {
  if (written === null || authKey.trim() === "") return null;
  const when = new Date(written.at).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `Already written to ${keyCardName(written)} on ${when}. A one-time or short-lived key won't let another card in — paste a fresh one unless this key is reusable.`;
}

export function fightModeUnreachable(
  fightMode: boolean,
  authKey: string,
  controlServer: string,
): boolean {
  return fightMode && !joinsTailnet(authKey, controlServer);
}

export function remoteAccessProblems({
  fighting,
  selfHosted,
  controlServer,
  authKey,
  headscaleUser,
}: {
  fighting: boolean;
  selfHosted: boolean;
  controlServer: string;
  authKey: string;
  headscaleUser: string;
}): FieldProblem[] {
  const mismatch = keyProviderMismatch(selfHosted, authKey);
  const unreachable =
    fightModeUnreachable(fighting, authKey, selfHosted ? controlServer : "") ||
    (fighting && needsControlServer(selfHosted, controlServer, authKey));
  return [
    ...(unreachable
      ? [
          authKey.trim() === ""
            ? {
                message:
                  "Add a pre-auth key — in no-trace mode the tailnet is the only way in",
                field: "auth-key",
              }
            : {
                message:
                  "Enter your control server URL — in no-trace mode the tailnet is the only way in",
                field: "control-server",
              },
        ]
      : []),
    ...(mismatch === null ? [] : [{ message: mismatch, field: "auth-key" }]),
    ...(needsHeadscaleUser(selfHosted, authKey, headscaleUser)
      ? [
          {
            message: "Pick the Headscale user the drone joins as",
            field: "headscale-user",
          },
        ]
      : []),
  ];
}

export function needsSsid(noWifi: boolean, ssid: string): boolean {
  return !noWifi && ssid.trim() === "";
}

const SSH_KEY_PATTERN = /^[a-z][a-z0-9@.-]*\s+[A-Za-z0-9+/]+=*(\s.*)?$/i;

export function isInvalidSshKey(value: string): boolean {
  const v = value.trim();
  return v !== "" && !SSH_KEY_PATTERN.test(v);
}

const RAW_PSK = /^[0-9a-f]{64}$/i;

export const joinsOpenNetwork = (p: {
  noWifi: boolean;
  ssid: string;
  password: string;
}): boolean => !p.noWifi && p.ssid.trim() !== "" && p.password === "";

export function isInvalidWifiPassword(value: string): boolean {
  return (
    value !== "" &&
    (value.length < 8 || value.length > 63) &&
    !RAW_PSK.test(value)
  );
}

export const defaultSshMode = (sshKey: string): SshMode =>
  sshKey.trim() === "" ? "disabled" : "key-only";

export const MIN_DEVICE_PASSWORD = 8;
export const MIN_FIGHT_PASSWORD = 12;

export const minDevicePassword = (fighting: boolean): number =>
  fighting ? MIN_FIGHT_PASSWORD : MIN_DEVICE_PASSWORD;

export function isWeakDevicePassword(value: string, fighting: boolean): boolean {
  return fighting
    ? value.trim().length < MIN_FIGHT_PASSWORD
    : value !== "" && value.length < MIN_DEVICE_PASSWORD;
}

export const networkProblems = (p: {
  noWifi: boolean;
  ssid: string;
  password: string;
  hostname: string;
}): FieldProblem[] => [
  ...(needsSsid(p.noWifi, p.ssid)
    ? [
        {
          field: "ssid",
          message:
            "Enter the WiFi network the drone joins",
        },
      ]
    : []),
  ...(!p.noWifi && isInvalidWifiPassword(p.password)
    ? [{ field: "password", message: "Make the WiFi password 8–63 characters" }]
    : []),
  ...(p.hostname.trim() === ""
    ? [{ field: "hostname", message: "Enter a drone name" }]
    : isValidHostname(p.hostname)
      ? []
      : [
          {
            field: "hostname",
            message:
              "Use only lowercase letters, numbers and hyphens in the drone name",
          },
        ]),
];

import type {
  AircastdOutcome,
  Backup,
  ExtensionOffer,
  SshMode,
  SshPublicKey,
} from "@/types";
import { backupLabel } from "@/lib/format";
import { STEP, type WizardStep } from "@/components/wizard-types";
import type { BackupMarks } from "@/components/restore-card";

export interface SummaryItem {
  label: string;
  value: string;
  warn?: boolean;
  fromBackup?: boolean;
  step: WizardStep;
}

export interface SummaryInput {
  image: string;
  aircastd: AircastdOutcome | null;
  extensions: {
    offers: ExtensionOffer[] | undefined;
    picked: string[];
  } | null;
  hostname: string;
  ssid: string;
  noWifi: boolean;
  wifilessBoard: string | null;
  sshMode: SshMode;
  sshKey: string;
  detectedKeys: SshPublicKey[];
  devicePassword: string;
  encryption: { tang: boolean; cloud: boolean } | null;
  fightMode: boolean;
  restore: {
    picked: boolean;
    backup: Backup | null;
    sameDrone: boolean | null;
    nameOnly: boolean;
  } | null;
  vpn: boolean;
  marks: BackupMarks;
}

const IMAGE_DEFAULT_LOGIN = "Image default (pi / raspberry)";

const BUILT_IN = "The version built into the image";

function aircastd(outcome: AircastdOutcome | null): SummaryItem {
  const row = { label: "aircastd", step: STEP.storage };
  if (outcome === null) return { ...row, value: "Checking for the newest…" };
  if (outcome === "builtIn") return { ...row, value: BUILT_IN };
  if ("skipped" in outcome)
    return { ...row, value: `${BUILT_IN} · ${outcome.skipped}` };
  return {
    ...row,
    value: `${outcome.added} · installs on first boot if newer`,
  };
}

function extensions({ offers, picked }: NonNullable<SummaryInput["extensions"]>): SummaryItem {
  const names = picked.map(
    (id) => offers?.find((offer) => offer.id === id)?.name ?? id,
  );
  return {
    label: "Extensions",
    value: names.length === 0 ? "None" : names.join(", "),
    step: STEP.extensions,
  };
}

function keyName(sshKey: string, detectedKeys: SshPublicKey[]): string {
  const key = sshKey.trim();
  const known = detectedKeys.find((k) => k.contents.trim() === key);
  if (known) return `SSH key · ${known.label}`;
  const comment = key.split(/\s+/)[2];
  return comment === undefined ? "SSH key · pasted" : `SSH key · ${comment}`;
}

function deviceAccess(
  sshMode: SshMode,
  sshKey: string,
  detectedKeys: SshPublicKey[],
  devicePassword: string,
): string {
  if (sshMode === "disabled") return "SSH disabled";
  if (sshMode === "key-only") {
    return sshKey.trim() === ""
      ? IMAGE_DEFAULT_LOGIN
      : keyName(sshKey, detectedKeys);
  }
  return devicePassword === "" ? IMAGE_DEFAULT_LOGIN : "Password for pi";
}

function wifi(
  noWifi: boolean,
  ssid: string,
  wifilessBoard: string | null,
): SummaryItem {
  const row = { label: "WiFi", step: STEP.network };
  if (noWifi)
    return { ...row, label: "First connection", value: "Ethernet cable" };
  return ssid === ""
    ? { ...row, value: "Not configured", warn: true }
    : wifilessBoard !== null
      ? {
          ...row,
          value: `${ssid} — ${wifilessBoard} needs a USB WiFi adapter`,
          warn: true,
        }
      : { ...row, value: ssid };
}

function encryption(
  e: SummaryInput["encryption"],
  fromBackup: boolean,
): SummaryItem {
  const row = { label: "Disk encryption", step: STEP.access, fromBackup };
  if (e === null) return { ...row, value: "Off" };
  if (e.tang && e.cloud)
    return { ...row, value: "LUKS2 · your key server + Aircast Cloud" };
  if (e.cloud) return { ...row, value: "LUKS2 · Aircast Cloud" };
  if (e.tang) return { ...row, value: "LUKS2 · your key server" };
  return { ...row, value: "On · no key server yet", warn: true };
}

function fight(input: SummaryInput): SummaryItem {
  const row = {
    label: "No-trace mode",
    step: STEP.access,
    fromBackup: input.marks.fight,
  };
  if (!input.fightMode) return { ...row, value: "Off" };
  return input.vpn
    ? { ...row, value: "On · no logs, VPN only" }
    : { ...row, value: "On · needs a VPN with its key", warn: true };
}

function restore(r: SummaryInput["restore"]): SummaryItem {
  const row = { label: "Restore", step: STEP.network };
  if (r === null) return { ...row, value: "Off" };
  if (!r.picked) return { ...row, value: "No drone picked yet", warn: true };
  if (r.backup === null)
    return { ...row, value: "Backup no longer on this computer", warn: true };
  if (r.nameOnly)
    return { ...row, value: `Only the name ${r.backup.hostname}, no settings` };
  if (r.sameDrone === null)
    return {
      ...row,
      value: `${backupLabel(r.backup)} · same or new drone not chosen`,
      warn: true,
    };
  return {
    ...row,
    value: `${backupLabel(r.backup)} · ${r.sameDrone ? "same drone" : "new drone"}`,
  };
}

export function buildSummary(input: SummaryInput): SummaryItem[] {
  const hostname = input.hostname.trim();
  const access = deviceAccess(
    input.sshMode,
    input.sshKey,
    input.detectedKeys,
    input.devicePassword,
  );
  return [
    { label: "Image", value: input.image, step: STEP.os },
    aircastd(input.aircastd),
    ...(input.extensions === null ? [] : [extensions(input.extensions)]),
    {
      label: "Drone name",
      value: hostname === "" ? "Image default" : `${hostname}.local`,
      step: STEP.network,
    },
    wifi(input.noWifi, input.ssid.trim(), input.wifilessBoard),
    {
      label: "Device access",
      value: access,
      warn: access === IMAGE_DEFAULT_LOGIN,
      fromBackup: input.marks.ssh,
      step: STEP.access,
    },
    encryption(input.encryption, input.marks.encryption),
    fight(input),
    restore(input.restore),
  ];
}

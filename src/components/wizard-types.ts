import type {
  AccessConfig,
  DownloadProgress,
  EncryptionConfig,
  ExtensionSettings,
  FlashProgress,
  Release,
  RestoreChoice,
  TailscaleConfig,
  WifiConfig,
} from "@/types";

export type SourceKind = "aircast" | "local";

export type FleetView = "devices" | "cloud";

export type WizardStep = 1 | 2 | 3 | 4 | 5 | 6;

export const STEP = {
  os: 1,
  network: 2,
  access: 3,
  extensions: 4,
  storage: 5,
  write: 6,
} as const satisfies Record<string, WizardStep>;

export type FlashProgressState =
  | { phase: "idle" }
  | { phase: "downloading"; progress: DownloadProgress | null }
  | { phase: "flashing"; progress: FlashProgress | null };

export interface FlashVars {
  jobId: string;
  sourceKind: SourceKind;
  release: Release | null;
  localPath: string | null;
  targetDisk: string;
  wifi: WifiConfig | null;
  hostname: string;
  tailscale: TailscaleConfig | null;
  headscaleUser: string;
  access: AccessConfig | null;
  encryption: EncryptionConfig | null;
  cloudKeyServer: boolean;
  fightMode: boolean;
  restore: RestoreChoice | null;
  cloudAccount: string | null;
  extensions: string[];
  extensionSettings: ExtensionSettings;
}

export interface RestoreDraft {
  backup: string | null;
  sameDrone: boolean | null;
  nameOnly: boolean;
}

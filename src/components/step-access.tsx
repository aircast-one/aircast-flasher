import { useState } from "react";
import { EyeOff, Globe, Lock, SquareTerminal } from "lucide-react";

import { AdvancedSection } from "@/components/advanced-section";
import { StepShell, focusField, type Problem } from "@/components/step-shell";
import { SettingCard } from "@/components/setting-card";
import { HelpPopover } from "@/components/help-popover";
import type { BackupMarks } from "@/components/restore-card";
import { Switch } from "@/components/ui/switch";
import {
  RemoteAccessSection,
  type RemoteAccessProps,
} from "@/components/remote-access-section";
import {
  DeviceAccessSection,
  SshModePicker,
  type DeviceAccessProps,
} from "@/components/device-access-section";
import {
  DiskEncryptionSection,
  type DiskEncryptionProps,
} from "@/components/disk-encryption-section";
import {
  ENCRYPTION_MIN_IMAGE,
  FIGHT_MIN_IMAGE,
  encryptionProblems,
} from "@/components/encryption";
import {
  isInvalidSshKey,
  isWeakDevicePassword,
  minDevicePassword,
  remoteAccessProblems,
} from "@/components/step-network.validation";

type RemoteAccessInputs = RemoteAccessProps & {
  enabled: boolean;
  onEnabled: (v: boolean) => void;
};

type DeviceAccessInputs = Pick<
  DeviceAccessProps,
  | "sshMode"
  | "onSshMode"
  | "sshKey"
  | "onSshKey"
  | "detectedKeys"
  | "onChooseKeyFile"
  | "devicePassword"
  | "onDevicePassword"
>;

export function StepAccess({
  remote,
  access,
  encryption,
  encryptionAvailable,
  fight,
  marks,
  onBack,
  onNext,
}: {
  remote: RemoteAccessInputs | null;
  access: DeviceAccessInputs;
  encryption: DiskEncryptionProps;
  encryptionAvailable: boolean;
  fight: { enabled: boolean; available: boolean; onEnabled: (v: boolean) => void };
  marks: BackupMarks;
  onBack: () => void;
  onNext: () => void;
}) {
  const rejoins = remote?.rejoins ?? null;
  const tailnetKey = remote?.enabled && rejoins === null ? remote.authKey : "";
  const remoteProblems =
    remote === null || rejoins !== null
      ? []
      : remoteAccessProblems({
          ...remote,
          authKey: tailnetKey,
          fighting: fight.enabled,
        });

  const sshKeyInvalid =
    access.sshMode === "key-only" && isInvalidSshKey(access.sshKey);
  const devicePasswordWeak =
    access.sshMode === "password" &&
    isWeakDevicePassword(access.devicePassword, fight.enabled);
  const [submitted, setSubmitted] = useState(false);
  const fightKeyMissing =
    fight.enabled &&
    access.sshMode === "key-only" &&
    access.sshKey.trim() === "";
  const problems: Problem[] = [
    ...(sshKeyInvalid
      ? [
          {
            message:
              "Paste a full SSH public key — it starts with ssh-ed25519, ssh-rsa, …",
            fix: focusField("ssh-key"),
          },
        ]
      : []),
    ...(devicePasswordWeak
      ? [
          {
            message: `Make the device password at least ${minDevicePassword(fight.enabled)} characters`,
            fix: focusField("device-password"),
          },
        ]
      : []),
    ...(fightKeyMissing
      ? [
          {
            message:
              "Add an SSH key, pick Password, or turn SSH off — in no-trace mode the image's default login would stay on",
            fix: focusField("ssh-key"),
          },
        ]
      : []),
    ...remoteProblems.map(({ field, message }) => ({
      message,
      fix: focusField(field),
    })),
    ...encryptionProblems(encryption).map(({ field, message }) => ({
      message,
      fix: focusField(field),
    })),
  ];
  const advancedNeeded =
    remoteProblems.length > 0 ||
    tailnetKey.trim() !== "" ||
    rejoins !== null ||
    encryption.enabled ||
    fight.enabled ||
    (remote !== null && marks.remote) ||
    marks.encryption ||
    marks.fight;

  return (
    <StepShell
      heading="Access"
      description="How you log in to the drone. The defaults suit most drones."
      back={{ onClick: onBack }}
      next={{
        label: "Next",
        onClick: onNext,
        onBlocked: () => setSubmitted(true),
        problems,
      }}
    >
      <div className="flex max-w-xl flex-col gap-4">
        <SettingCard
          icon={<SquareTerminal />}
          title="SSH login"
          fromBackup={marks.ssh}
          description="Log in to the drone's shell as the user pi"
          action={
            <SshModePicker value={access.sshMode} onChange={access.onSshMode} />
          }
        >
          <DeviceAccessSection
            {...access}
            sshKeyInvalid={sshKeyInvalid}
            devicePasswordWeak={devicePasswordWeak && submitted}
            fighting={fight.enabled}
            fromBackup={marks.ssh}
          />
        </SettingCard>

        <AdvancedSection
          id="access-advanced"
          forceOpen={advancedNeeded}
          summary={
            <span className="font-normal">· Disk encryption, no-trace mode</span>
          }
        >
          {remote === null ? null : (
            <SettingCard
              icon={<Globe />}
              title="Remote access"
              fromBackup={marks.remote}
              description={
                rejoins !== null
                  ? "Restored from the backup — no key needed"
                  : fight.enabled
                    ? "The only way in while no-trace mode is on"
                    : `Reach it from anywhere over ${remote.selfHosted ? "Headscale" : "Tailscale"}`
              }
              action={
                <Switch
                  aria-label="Remote access"
                  checked={remote.enabled || rejoins !== null}
                  disabled={fight.enabled || rejoins !== null}
                  onCheckedChange={remote.onEnabled}
                />
              }
            >
              {remote.enabled || rejoins !== null ? (
                <RemoteAccessSection {...remote} />
              ) : null}
            </SettingCard>
          )}

          <SettingCard
            icon={<Lock />}
            title="Disk encryption"
            fromBackup={marks.encryption}
            description={
              encryptionAvailable
                ? "A pulled card gives nothing away"
                : `Needs Aircast OS v${ENCRYPTION_MIN_IMAGE} or newer — pick it in Operating system`
            }
            action={
              <Switch
                aria-label="Disk encryption"
                disabled={!encryptionAvailable}
                checked={encryption.enabled}
                onCheckedChange={encryption.onEnabled}
              />
            }
          >
            {encryption.enabled ? <DiskEncryptionSection {...encryption} /> : null}
          </SettingCard>

          <SettingCard
            icon={<EyeOff />}
            title="No-trace mode"
            help={
              <HelpPopover label="About no-trace mode" id="fight-mode-about">
                <p>
                  No video is recorded, and the flight log, journal and flight
                  controller logs are wiped on every start. Only the tailnet gets
                  in.
                </p>
              </HelpPopover>
            }
            fromBackup={marks.fight}
            description={
              fight.available
                ? "Keeps no video or logs, and only your tailnet gets in"
                : `Needs Aircast OS v${FIGHT_MIN_IMAGE} or newer — pick it in Operating system`
            }
            action={
              <Switch
                aria-label="No-trace mode"
                checked={fight.enabled}
                disabled={!fight.available}
                onCheckedChange={fight.onEnabled}
              />
            }
          >
            {fight.enabled && remote === null ? (
              <p id="fight-mode-help" className="text-sm">
                The tailnet is the only way into this drone, so it needs
                Tailscale from the Extensions step.
              </p>
            ) : fight.enabled && remoteProblems.length > 0 ? (
              <p id="fight-mode-help" className="text-sm text-destructive">
                Finish Remote access above to continue. In no-trace mode the
                tailnet is the only way into this drone.
              </p>
            ) : null}
          </SettingCard>
        </AdvancedSection>
      </div>
    </StepShell>
  );
}

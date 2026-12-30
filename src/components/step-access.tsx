import { useState } from "react";
import { EyeOff, Lock, SquareTerminal } from "lucide-react";

import { AdvancedSection } from "@/components/advanced-section";
import { StepShell, focusField, type Problem } from "@/components/step-shell";
import { SettingCard } from "@/components/setting-card";
import { HelpPopover } from "@/components/help-popover";
import type { BackupMarks } from "@/components/restore-card";
import { Switch } from "@/components/ui/switch";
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
  encryptionProblems,
} from "@/components/encryption";
import { FIRST_WITH_EXTENSIONS } from "@/components/extensions";
import {
  isInvalidSshKey,
  isWeakDevicePassword,
  minDevicePassword,
} from "@/components/step-network.validation";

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
  access,
  encryption,
  encryptionAvailable,
  fight,
  marks,
  onBack,
  onNext,
}: {
  access: DeviceAccessInputs;
  encryption: DiskEncryptionProps;
  encryptionAvailable: boolean;
  fight: { enabled: boolean; available: boolean; onEnabled: (v: boolean) => void };
  marks: BackupMarks;
  onBack: () => void;
  onNext: () => void;
}) {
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
    ...encryptionProblems(encryption).map(({ field, message }) => ({
      message,
      fix: focusField(field),
    })),
  ];
  const advancedNeeded =
    encryption.enabled ||
    fight.enabled ||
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
                  controller logs are wiped on every start. Only a VPN gets in.
                </p>
              </HelpPopover>
            }
            fromBackup={marks.fight}
            description={
              fight.available
                ? "Keeps no video or logs, and only your VPN gets in"
                : `Needs Aircast OS v${FIRST_WITH_EXTENSIONS} or newer — pick it in Operating system`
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
            {fight.enabled ? (
              <p id="fight-mode-help" className="text-sm">
                A VPN is the only way into this drone. Add one with its key on
                the Extensions step.
              </p>
            ) : null}
          </SettingCard>
        </AdvancedSection>
      </div>
    </StepShell>
  );
}

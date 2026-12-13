import { useState } from "react";
import { Globe, Lock, SquareTerminal, Swords } from "lucide-react";

import { AdvancedSection } from "@/components/advanced-section";
import { StepShell, focusField, type Problem } from "@/components/step-shell";
import { FromBackup, SettingCard } from "@/components/setting-card";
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
  sshModeLabel,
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
  fightModeUnreachable,
  isInvalidSshKey,
  isValidControlServer,
  isWeakDevicePassword,
  keyProviderMismatch,
  minDevicePassword,
  needsControlServer,
  needsHeadscaleUser,
} from "@/components/step-network.validation";

type RemoteAccessInputs = Pick<
  RemoteAccessProps,
  | "controlServer"
  | "onControlServer"
  | "authKey"
  | "onAuthKey"
  | "keyWrittenTo"
  | "selfHosted"
  | "onSelfHosted"
  | "headscaleUser"
  | "onHeadscaleUser"
> & {
  enabled: boolean;
  onEnabled: (v: boolean) => void;
  rejoins: string | null;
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
  remote: RemoteAccessInputs;
  access: DeviceAccessInputs;
  encryption: DiskEncryptionProps;
  encryptionAvailable: boolean;
  fight: { enabled: boolean; available: boolean; onEnabled: (v: boolean) => void };
  marks: BackupMarks;
  onBack: () => void;
  onNext: () => void;
}) {
  const {
    enabled: remoteOn,
    onEnabled: onRemoteOn,
    rejoins,
    ...remoteFields
  } = remote;
  const tailnetKey = remoteOn && rejoins === null ? remote.authKey : "";
  const tailnetServer = remote.selfHosted ? remote.controlServer : "";

  const keyMismatch = keyProviderMismatch(remote.selfHosted, tailnetKey);
  const controlServerValid = isValidControlServer(remote.controlServer);
  const controlServerMissing = needsControlServer(
    remote.selfHosted,
    remote.controlServer,
    tailnetKey,
  );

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
  const unreachable =
    rejoins === null &&
    (fightModeUnreachable(fight.enabled, tailnetKey, tailnetServer) ||
      (fight.enabled && controlServerMissing));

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
              "Add an SSH key, pick Password, or turn SSH off — in fight mode the image's default login would stay on",
            fix: focusField("ssh-key"),
          },
        ]
      : []),
    ...(unreachable
      ? [
          tailnetKey.trim() === ""
            ? {
                message:
                  "Add a pre-auth key — in fight mode the tailnet is the only way in",
                fix: focusField("auth-key"),
              }
            : {
                message:
                  "Enter your control server URL — in fight mode the tailnet is the only way in",
                fix: focusField("control-server"),
              },
        ]
      : []),
    ...(keyMismatch === null
      ? []
      : [{ message: keyMismatch, fix: focusField("auth-key") }]),
    ...(needsHeadscaleUser(remote.selfHosted, tailnetKey, remote.headscaleUser)
      ? [
          {
            message: "Pick the Headscale user the drone joins as",
            fix: focusField("headscale-user"),
          },
        ]
      : []),
    ...encryptionProblems(encryption).map(({ field, message }) => ({
      message,
      fix: focusField(field),
    })),
  ];
  const advancedNeeded =
    problems.length > 0 ||
    tailnetKey.trim() !== "" ||
    rejoins !== null ||
    encryption.enabled ||
    fight.enabled ||
    marks.remote ||
    marks.encryption ||
    marks.fight ||
    marks.ssh;

  return (
    <StepShell
      heading="Access"
      description="Most drones need nothing here. Click Next."
      back={{ onClick: onBack }}
      next={{
        label: "Next",
        onClick: onNext,
        onBlocked: () => setSubmitted(true),
        problems,
      }}
    >
      <div className="flex max-w-xl flex-col gap-4">
        <AdvancedSection
          id="access-advanced"
          forceOpen={advancedNeeded}
          summary={
            <>
              <span className="font-normal">
                · SSH login: {sshModeLabel(access.sshMode)}
              </span>
              {marks.ssh ? <FromBackup /> : null}
            </>
          }
        >
          <SettingCard
            icon={<Globe />}
            title="Remote access"
            fromBackup={marks.remote}
            description={
              rejoins !== null
                ? "Restored from the backup — no key needed"
                : fight.enabled
                  ? "The only way in while fight mode is on"
                  : `Reach it from anywhere over ${remote.selfHosted ? "Headscale" : "Tailscale"}`
            }
            action={
              <Switch
                aria-label="Remote access"
                checked={remoteOn || rejoins !== null}
                disabled={fight.enabled || rejoins !== null}
                onCheckedChange={onRemoteOn}
              />
            }
          >
            {rejoins !== null ? (
              <p id="remote-rejoins" className="text-sm text-muted-foreground">
                The backup holds {rejoins}'s tailnet identity, so on first boot
                it rejoins your tailnet as the same node. No key is written. To
                give it a new identity, choose New drone on the Network step.
              </p>
            ) : remoteOn ? (
              <RemoteAccessSection
                {...remoteFields}
                controlServerValid={controlServerValid}
                controlServerMissing={controlServerMissing}
              />
            ) : null}
          </SettingCard>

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
            icon={<Swords />}
            title="Fight mode"
            help={
              <HelpPopover label="About fight mode" id="fight-mode-about">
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
                ? "No logs on the drone"
                : `Needs Aircast OS v${FIGHT_MIN_IMAGE} or newer — pick it in Operating system`
            }
            action={
              <Switch
                aria-label="Fight mode"
                checked={fight.enabled}
                disabled={!fight.available}
                onCheckedChange={fight.onEnabled}
              />
            }
          >
            {fight.enabled && unreachable ? (
              <p id="fight-mode-help" className="text-sm text-destructive">
                Finish Remote access above to continue. In fight mode the
                tailnet is the only way into this drone.
              </p>
            ) : null}
          </SettingCard>

          <SettingCard
            icon={<SquareTerminal />}
            title="SSH login"
            fromBackup={marks.ssh}
            description="Log in to the drone's shell"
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
        </AdvancedSection>
      </div>
    </StepShell>
  );
}

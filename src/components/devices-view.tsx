import { useState } from "react";
import {
  keepPreviousData,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ArchiveRestore,
  Check,
  CircleArrowUp,
  Copy,
  DatabaseBackup,
  ExternalLink,
  HardDriveDownload,
  Loader2,
  MonitorDown,
  RefreshCw,
  Share2,
  Trash2,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";

import {
  backupDevice,
  checkDeviceSoftware,
  cloudListDevices,
  deleteBackup,
  deviceSoftware,
  openDeviceWindow,
  probeDevices,
  track,
  updateDevice,
} from "@/api";
import {
  CloudSignInButton,
  useCloudAccount,
} from "@/components/cloud-cards-view";
import {
  canUpdate,
  cloudUrls,
  fleetRows,
  isArmed,
  isUpdating,
  peerUrl,
  presence,
  versionLabel,
  type FleetRow,
} from "@/components/fleet";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { errorMessage, formatDateTime, timeAgo } from "@/lib/format";
import { BACKUPS_KEY, useBackups } from "@/lib/use-backups";
import { useLocalTailscale } from "@/lib/use-local-tailscale";
import type { Backup, Software } from "@/types";

const COPIED_FEEDBACK_MS = 2000;
const PROBE_STALE_MS = 30_000;
const CLOUD_POLL_MS = 10_000;
const SOFTWARE_POLL_MS = 60_000;
const UPDATING_POLL_MS = 3000;
const CLOUD_DEVICES_KEY = ["cloud-devices"];
const SOFTWARE_KEY = ["device-software"];
const HELP_URL = "https://aircast.one/docs/software/tailscale";

export interface BackgroundMode {
  on: boolean | null;
  set: (on: boolean) => Promise<boolean>;
  decline: () => void;
}

const trayName = () =>
  navigator.userAgent.includes("Mac") ? "menu bar" : "system tray";

function useBackgroundToggle(background: BackgroundMode) {
  return useMutation({
    mutationFn: (on: boolean) => {
      track("background_backups", { on });
      return background.set(on);
    },
  });
}

function BackgroundPrompt({ background }: { background: BackgroundMode }) {
  const toggle = useBackgroundToggle(background);
  return (
    <div
      id="background-prompt"
      className="flex flex-col gap-3 rounded-xl border border-primary/40 bg-primary/5 px-4 py-3"
    >
      <div className="flex items-start gap-3">
        <MonitorDown className="mt-0.5 size-4 shrink-0 text-primary" />
        <p className="text-sm">
          Keep backing up your drones in the background? It starts with your
          computer and lives in the {trayName()}.
        </p>
      </div>
      <div className="flex items-center gap-2 pl-7">
        <Button
          type="button"
          size="sm"
          disabled={toggle.isPending}
          onClick={() => toggle.mutate(true)}
        >
          {toggle.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
          Turn on
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={toggle.isPending}
          onClick={background.decline}
        >
          Not now
        </Button>
      </div>
      {toggle.isError ? (
        <p className="pl-7 text-sm text-destructive" role="alert">
          {errorMessage(toggle.error, "Couldn't turn background backups on.")}
        </p>
      ) : null}
    </div>
  );
}

function BackgroundToggle({ background }: { background: BackgroundMode }) {
  const toggle = useBackgroundToggle(background);
  const on = toggle.isPending ? toggle.variables : background.on === true;
  return (
    <div className="flex flex-col items-end gap-1">
      <label className="flex shrink-0 items-center gap-2 text-xs whitespace-nowrap text-muted-foreground">
        In the background
        <Switch
          aria-label="Keep backing up drones in the background"
          checked={on}
          disabled={toggle.isPending}
          onCheckedChange={(next) => toggle.mutate(next)}
        />
      </label>
      {toggle.isError ? (
        <p className="text-xs text-destructive" role="alert">
          {errorMessage(toggle.error, "Couldn't change background backups.")}
        </p>
      ) : toggle.data === false && background.on === true ? (
        <p className="max-w-64 text-right text-xs text-muted-foreground">
          No {trayName()} here, so closing the window minimizes it instead.
        </p>
      ) : null}
    </div>
  );
}

function CopyButton({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      aria-label={`Copy ${address}`}
      onClick={() => {
        navigator.clipboard
          ?.writeText(address)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
          })
          .catch(() => setCopied(false));
      }}
    >
      {copied ? (
        <Check className="size-4 text-green-500 dark:text-green-400" />
      ) : (
        <Copy className="size-4" />
      )}
    </Button>
  );
}

function presenceText(row: FleetRow): string | null {
  const state = presence(row);
  const status = row.cloud?.status ?? null;
  return state === "here"
    ? null
    : state === "cloud"
      ? "Online in Aircast Cloud · not reachable from this computer"
      : status === null
        ? "Offline · never reported to Aircast Cloud"
        : `Offline · last reported ${timeAgo(status.at, Date.now())}`;
}

function SoftwareAction({
  row,
  software,
  starting,
  onUpdate,
}: {
  row: FleetRow;
  software: Software | undefined;
  starting: boolean;
  onUpdate: () => void;
}) {
  if (software === undefined || row.url === null) return null;
  if (starting || isUpdating(software)) {
    return (
      <span
        className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground"
        data-updating
      >
        <Loader2 className="size-4 animate-spin" />
        Updating{software.candidate === "" ? "" : ` to ${software.candidate}`}…
      </span>
    );
  }
  if (!software.available) return null;
  if (isArmed(row)) {
    return (
      <span className="shrink-0 text-xs text-muted-foreground">
        Armed — update after landing
      </span>
    );
  }
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      className="shrink-0"
      onClick={onUpdate}
    >
      <CircleArrowUp className="size-4" />
      Update to {software.candidate}
    </Button>
  );
}

function DeviceRow({
  row,
  software,
  softwareError,
  updateError,
  starting,
  selectable,
  picked,
  onPick,
  onUpdate,
  lastBackup,
}: {
  selectable: boolean;
  row: FleetRow;
  software: Software | undefined;
  softwareError: string | null;
  updateError: string | null;
  starting: boolean;
  picked: boolean;
  onPick: (on: boolean) => void;
  onUpdate: () => void;
  lastBackup: Backup | undefined;
}) {
  const queryClient = useQueryClient();
  const url = row.url;
  const backup = useMutation({
    mutationFn: () => backupDevice(url ?? ""),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: BACKUPS_KEY }),
  });
  const state = presence(row);
  const address = row.peer?.dnsName ?? url?.replace("http://", "") ?? null;
  const version = versionLabel(row, software);
  const details = [
    presenceText(row),
    url === null
      ? null
      : lastBackup === undefined
        ? "Never backed up"
        : `Backed up ${timeAgo(lastBackup.created, Date.now())}`,
  ].filter(Boolean);
  const trouble =
    updateError ??
    (software?.phase === "failed"
      ? "The last update failed — open the device to see why."
      : software?.checkError || softwareError);

  return (
    <div
      className="flex flex-col gap-2 rounded-xl border border-border px-4 py-3"
      data-device={row.name}
    >
      <div className="flex items-center gap-3">
        {canUpdate(row, software) ? (
          <input
            type="checkbox"
            className="size-4 shrink-0 accent-primary"
            aria-label={`Include ${row.name} in the update`}
            checked={picked}
            onChange={(e) => onPick(e.currentTarget.checked)}
          />
        ) : selectable ? (
          <span className="size-4 shrink-0" />
        ) : null}
        <span
          className={
            state === "offline"
              ? "size-2 shrink-0 rounded-full bg-muted-foreground/40"
              : "size-2 shrink-0 rounded-full bg-green-500 dark:bg-green-400"
          }
          aria-label={state === "offline" ? "Offline" : "Online"}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-2 truncate text-sm font-medium">
            {row.name}
            {row.peer === null || row.peer.sameTailnet ? null : (
              <Share2
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-label="Shared from another tailnet"
              />
            )}
          </span>
          {address === null ? null : (
            <span className="truncate font-mono text-xs text-muted-foreground">
              {address}
            </span>
          )}
          <span className="text-xs text-muted-foreground" data-backup-age>
            {version === null ? null : (
              <>
                <span className="font-mono" data-version>
                  {version}
                </span>
                {details.length > 0 ? " · " : null}
              </>
            )}
            {details.join(" · ")}
          </span>
        </div>
        <SoftwareAction
          row={row}
          software={software}
          starting={starting}
          onUpdate={onUpdate}
        />
        {url === null || address === null ? null : (
          <>
            <CopyButton address={address} />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="shrink-0"
              disabled={backup.isPending}
              onClick={() => {
                track("device_backup");
                backup.mutate();
              }}
            >
              {backup.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : backup.isSuccess ? (
                <Check className="size-4 text-green-500 dark:text-green-400" />
              ) : (
                <DatabaseBackup className="size-4" />
              )}
              {backup.isPending
                ? "Backing up…"
                : backup.isSuccess
                  ? "Backed up"
                  : "Back up settings"}
            </Button>
            <Button
              type="button"
              size="sm"
              className="shrink-0"
              onClick={() => {
                track("device_open_from_list");
                void openDeviceWindow(url, row.name);
              }}
            >
              <ExternalLink className="size-4" />
              Open
            </Button>
          </>
        )}
      </div>
      {backup.isError ? (
        <p className="text-sm text-destructive" role="alert">
          {errorMessage(backup.error, "The backup failed.")}
        </p>
      ) : null}
      {trouble ? (
        <p className="text-xs text-muted-foreground" role="status" data-software-trouble>
          {trouble}
        </p>
      ) : null}
    </div>
  );
}

function UpdateBar({
  count,
  pending,
  onUpdate,
}: {
  count: number;
  pending: boolean;
  onUpdate: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const drones = `${count} drone${count === 1 ? "" : "s"}`;
  return (
    <div
      id="update-bar"
      className="flex items-center gap-3 rounded-xl border border-primary/40 bg-primary/5 px-4 py-3"
    >
      <CircleArrowUp className="size-4 shrink-0 text-primary" />
      <p className="min-w-0 flex-1 text-sm">
        {confirming
          ? `Update ${drones}? Each one restarts its software and drops its video for a moment.`
          : "Updates are waiting. Untick the drones to leave as they are."}
      </p>
      {confirming ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setConfirming(false)}
        >
          Cancel
        </Button>
      ) : null}
      <Button
        type="button"
        size="sm"
        disabled={count === 0 || pending}
        onClick={() => {
          if (!confirming) return setConfirming(true);
          setConfirming(false);
          onUpdate();
        }}
      >
        {pending ? <Loader2 className="size-4 animate-spin" /> : null}
        {confirming ? "Update now" : `Update ${drones}`}
      </Button>
    </div>
  );
}

function BackupRow({
  backup,
  onRestore,
}: {
  backup: Backup;
  onRestore: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => deleteBackup(backup.id),
    onSettled: () => {
      setConfirming(false);
      void queryClient.invalidateQueries({ queryKey: BACKUPS_KEY });
    },
  });

  return (
    <div
      className="flex flex-col gap-2 rounded-xl border border-border px-4 py-3"
      data-backup={backup.id}
    >
      <div className="flex items-center gap-3">
        <ArchiveRestore className="size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium">
            {backup.hostname}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            Backed up {formatDateTime(backup.created)}
          </span>
        </div>
        {confirming ? (
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {remove.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              Delete backup
            </Button>
          </div>
        ) : (
          <>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="shrink-0"
              aria-label={`Delete the ${backup.hostname} backup`}
              onClick={() => setConfirming(true)}
            >
              <Trash2 className="size-4" />
              Delete
            </Button>
            <Button
              type="button"
              size="sm"
              className="shrink-0"
              onClick={() => {
                track("backup_restore_from_list");
                onRestore(backup.id);
              }}
            >
              <HardDriveDownload className="size-4" />
              Restore onto a card
            </Button>
          </>
        )}
      </div>
      {remove.isError ? (
        <p className="text-sm text-destructive" role="alert">
          {errorMessage(remove.error, "Couldn't delete the backup.")}
        </p>
      ) : null}
    </div>
  );
}

function SavedBackups({
  onRestore,
  background,
}: {
  onRestore: (id: string) => void;
  background: BackgroundMode;
}) {
  const backups = useBackups();
  return (
    <section
      aria-labelledby="saved-backups"
      className="mt-4 flex flex-col gap-3"
    >
      <div className="flex items-start justify-between gap-4 px-1">
        <div className="flex flex-col gap-1">
          <h2 id="saved-backups" className="text-sm font-medium">
            Saved backups
          </h2>
          <p className="text-xs text-muted-foreground">
            Kept on this computer only — they hold the drone's WiFi passwords
            and tailnet identity. Each drone on your tailnet is backed up once a
            day while the Flasher runs, keeping its newest 5.
          </p>
        </div>
        <BackgroundToggle background={background} />
      </div>
      {backups.length === 0 ? (
        <Empty>
          No backups yet. Back up a device above to keep its settings.
        </Empty>
      ) : (
        backups.map((backup) => (
          <BackupRow key={backup.id} backup={backup} onRestore={onRestore} />
        ))
      )}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border px-4 py-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

function tailnetSummary(silent: number, offline: number): string | null {
  const parts = [
    silent > 0
      ? `${silent} online machine${silent === 1 ? "" : "s"} did not answer as an Aircast device`
      : null,
    offline > 0 ? `${offline} offline` : null,
  ].filter(Boolean);
  return parts.length === 0 ? null : `${parts.join(" · ")}.`;
}

function HelpButton({ label }: { label: string }) {
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      onClick={() => void openUrl(HELP_URL)}
    >
      <ExternalLink className="size-4" />
      {label}
    </Button>
  );
}

function NoDevices({
  summary,
  onFlash,
}: {
  summary: string | null;
  onFlash: () => void;
}) {
  return (
    <Empty>
      <p>No Aircast device is answering right now.</p>
      <p className="mt-1 text-xs">
        {summary ?? "Your tailnet has no other machines yet."}
      </p>
      <div className="mt-4 flex justify-center gap-2">
        <Button type="button" size="sm" onClick={onFlash}>
          Flash a card
        </Button>
        <HelpButton label="Why isn't my device here?" />
      </div>
    </Empty>
  );
}

const startedOrWhy = (url: string) =>
  updateDevice(url).then(
    () => [url, null] as const,
    (e: unknown) => [url, errorMessage(e, "The update didn't start.")] as const,
  );

export function DevicesView({
  onFlash,
  onRestore,
  background,
}: {
  onFlash: () => void;
  onRestore: (id: string) => void;
  background: BackgroundMode;
}) {
  const local = useLocalTailscale();
  const backups = useBackups();
  const queryClient = useQueryClient();
  const account = useCloudAccount();
  const signedIn = typeof account.data === "string";
  const cloud = useQuery({
    queryKey: CLOUD_DEVICES_KEY,
    queryFn: cloudListDevices,
    enabled: signedIn,
    refetchInterval: CLOUD_POLL_MS,
  });
  const cloudDevices = signedIn ? (cloud.data ?? []) : [];

  const candidates = (local?.peers ?? []).filter(
    (peer) => peer.online && peer.os.toLowerCase() === "linux",
  );
  const addresses = [
    ...candidates.map(peerUrl),
    ...cloudUrls(candidates, cloudDevices),
  ];

  const probe = useQuery({
    queryKey: ["aircast-devices", addresses],
    queryFn: () => probeDevices(addresses),
    enabled: addresses.length > 0,
    staleTime: PROBE_STALE_MS,
    placeholderData: keepPreviousData,
  });

  const rows = fleetRows(candidates, cloudDevices, probe.data ?? []);
  const urls = rows.flatMap((row) => row.url ?? []);
  const software = useQueries({
    queries: urls.map((url) => ({
      queryKey: [...SOFTWARE_KEY, url],
      queryFn: () => deviceSoftware(url),
      retry: false,
      refetchIntervalInBackground: true,
      refetchInterval: (query: { state: { data?: Software } }) =>
        isUpdating(query.state.data) ? UPDATING_POLL_MS : SOFTWARE_POLL_MS,
    })),
  });
  const softwareOf = (row: FleetRow) =>
    row.url === null ? undefined : software[urls.indexOf(row.url)];

  const updatable = rows
    .filter((row) => canUpdate(row, softwareOf(row)?.data))
    .flatMap((row) => row.url ?? []);
  const [unticked, setUnticked] = useState<string[]>([]);
  const ticked = updatable.filter((url) => !unticked.includes(url));

  const refreshSoftware = () =>
    queryClient.invalidateQueries({ queryKey: SOFTWARE_KEY });
  const update = useMutation({
    mutationFn: (targets: string[]) => {
      track("device_update", { count: targets.length });
      return Promise.all(targets.map(startedOrWhy));
    },
    onSettled: refreshSoftware,
  });
  const updateErrors = new Map(update.data ?? []);
  const check = useMutation({
    mutationFn: (targets: string[]) =>
      Promise.allSettled(targets.map(checkDeviceSoftware)),
    onSettled: refreshSoftware,
  });

  const offline = (local?.peers ?? []).filter(
    (peer) => !peer.online && peer.os.toLowerCase() === "linux",
  ).length;
  const others =
    candidates.length - rows.filter((row) => row.peer !== null).length;
  const summary = tailnetSummary(others, offline);
  const idle = rows.filter((row) => row.url !== null && !isArmed(row));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start justify-between gap-4 px-8 pt-7 pb-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-bold tracking-tight">Devices</h1>
          <p className="text-sm text-muted-foreground">
            Your drones: the ones answering on your tailnet or network, and the
            ones linked to your Aircast Cloud account.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={check.isPending || idle.length === 0}
            onClick={() => check.mutate(idle.flatMap((row) => row.url ?? []))}
          >
            {check.isPending ? (
              <Loader2 className="animate-spin" />
            ) : (
              <CircleArrowUp />
            )}
            Check for updates
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={probe.isFetching}
            onClick={() => {
              void queryClient.invalidateQueries({
                queryKey: ["local-tailscale"],
              });
              void queryClient.invalidateQueries({
                queryKey: CLOUD_DEVICES_KEY,
              });
              void refreshSoftware();
              void probe.refetch();
            }}
          >
            <RefreshCw
              className={probe.isFetching ? "animate-spin" : undefined}
            />
            Refresh
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-8 pb-8">
        {background.on === null && backups.length > 0 ? (
          <BackgroundPrompt background={background} />
        ) : null}
        {updatable.length > 0 ? (
          <UpdateBar
            count={ticked.length}
            pending={update.isPending}
            onUpdate={() => update.mutate(ticked)}
          />
        ) : null}
        {rows.length > 0 ? (
          rows.map((row) => {
            const query = softwareOf(row);
            const url = row.url ?? "";
            return (
              <DeviceRow
                key={row.key}
                row={row}
                software={query?.data}
                softwareError={
                  query?.isError === true
                    ? errorMessage(query.error, "Couldn't read its software version.")
                    : null
                }
                updateError={updateErrors.get(url) ?? null}
                starting={
                  update.isPending && (update.variables ?? []).includes(url)
                }
                selectable={updatable.length > 0}
                picked={ticked.includes(url)}
                onPick={(on) =>
                  setUnticked((current) =>
                    on
                      ? current.filter((other) => other !== url)
                      : [...current, url],
                  )
                }
                onUpdate={() => update.mutate([url])}
                lastBackup={backups.find(
                  (b) => b.hostname.toLowerCase() === row.name.toLowerCase(),
                )}
              />
            );
          })
        ) : local === null ? (
          <Empty>Checking Tailscale…</Empty>
        ) : !local.installed ? (
          <Empty>
            <p>
              Tailscale isn't installed on this computer, so there is no tailnet
              to look at.
            </p>
            <div className="mt-4 flex justify-center">
              <HelpButton label="Get Tailscale" />
            </div>
          </Empty>
        ) : !local.running ? (
          <Empty>
            <p>
              Tailscale isn't signed in on this computer. Sign in to see your
              devices.
            </p>
            <div className="mt-4 flex justify-center">
              <HelpButton label="How to sign in" />
            </div>
          </Empty>
        ) : addresses.length > 0 && probe.isPending ? (
          <Empty>
            <Loader2 className="mr-2 inline size-4 animate-spin" />
            Looking for Aircast devices…
          </Empty>
        ) : (
          <NoDevices summary={summary} onFlash={onFlash} />
        )}

        {rows.length > 0 && summary ? (
          <p className="px-1 text-xs text-muted-foreground">{summary}</p>
        ) : null}

        {account.data === null ? (
          <div
            id="cloud-drones-sign-in"
            className="flex items-center justify-between gap-4 rounded-xl border border-border px-4 py-3"
          >
            <p className="text-sm text-muted-foreground">
              Sign in to Aircast Cloud to also list the drones this computer
              can't reach right now.
            </p>
            <CloudSignInButton />
          </div>
        ) : cloud.isError ? (
          <p className="px-1 text-xs text-destructive" role="alert">
            {errorMessage(cloud.error, "Couldn't list your Aircast Cloud drones.")}
          </p>
        ) : null}

        <SavedBackups onRestore={onRestore} background={background} />
      </div>
    </div>
  );
}

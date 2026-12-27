import { AlertTriangle, Cpu, HardDrive, LoaderCircle } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Switch } from "@/components/ui/switch";
import { CloudSignInButton } from "@/components/cloud-cards-view";
import {
  cloudLinkSummary,
  linkedAccount,
  type CloudLink,
} from "@/components/cloud";
import { SelectableCard } from "@/components/selectable-card";
import { StepShell, type Problem } from "@/components/step-shell";
import { FromBackup } from "@/components/setting-card";
import { cn } from "@/lib/utils";
import type { SummaryItem } from "@/components/wizard-summary";
import { STEP, type WizardStep } from "@/components/wizard-types";
import {
  connectHint,
  fitsBoard,
  flashingModeSteps,
  isUsbTarget,
  onlyOverUsb,
  usbFamily,
} from "@/components/usb-target";
import type { BlockDevice, Board } from "@/types";

export type { SummaryItem };

function FlashingModeSteps({
  board,
  running,
}: {
  board: Board;
  running: boolean;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border p-4">
      <h2 className="text-sm font-medium">
        {running
          ? `Your ${board.name} is connected, but it's running its own system`
          : onlyOverUsb(board)
            ? `Put the ${board.name} in flashing mode`
            : "No SD card? Write straight to the board over USB"}
      </h2>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        {flashingModeSteps(board).map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" />
        Waiting for the {board.name} in flashing mode…
      </p>
    </div>
  );
}

export function StepStorage({
  board,
  runningBoards,
  devices,
  devicesLoading,
  selectedDisk,
  onSelectDisk,
  requiredCardBytes,
  summary,
  cloudLink,
  onCloudLink,
  problems,
  onBack,
  onEditStep,
  onFlash,
}: {
  board: Board | null;
  runningBoards: string[];
  devices: BlockDevice[];
  devicesLoading: boolean;
  selectedDisk: string;
  onSelectDisk: (path: string) => void;
  requiredCardBytes: number | undefined;
  summary: SummaryItem[];
  cloudLink: CloudLink;
  onCloudLink: (on: boolean) => void;
  problems: Problem[];
  onBack: () => void;
  onEditStep: (step: WizardStep) => void;
  onFlash: () => void;
}) {
  const selected = devices.find((d) => d.path === selectedDisk) ?? null;
  const tooSmall = (d: BlockDevice) =>
    requiredCardBytes !== undefined && d.size > 0 && d.size < requiredCardBytes;
  const writesBoard = selected !== null && isUsbTarget(selected.path);
  const boardName = board?.name ?? "board";
  const usbCapable = usbFamily(board) !== null;
  const boardOnUsb = devices.some(
    (d) => isUsbTarget(d.path) && fitsBoard(d, board),
  );
  const titleOf = (d: BlockDevice) =>
    isUsbTarget(d.path) && fitsBoard(d, board) && board
      ? `${board.name}, built-in storage`
      : d.name;

  const rows: SummaryItem[] = [
    ...summary,
    {
      label: "Target",
      value: selected
        ? writesBoard
          ? `${boardName}, built-in storage (USB)`
          : `${selected.name} · ${selected.size_human}`
        : "Nothing selected yet",
      step: STEP.storage,
    },
  ];

  return (
    <StepShell
      heading="Storage"
      description={
        usbCapable
          ? onlyOverUsb(board)
            ? `${connectHint(board)}. It shows up here on its own. Check the settings below, then write.`
            : "Insert an SD card, or connect the board in flashing mode. It shows up here on its own. Check the settings below, then write."
          : "Insert your SD card and it'll show up here on its own. Check the settings below, then write."
      }
      back={{ onClick: onBack }}
      next={{
        label:
          writesBoard || onlyOverUsb(board)
            ? `Write to ${boardName}`
            : "Flash SD Card",
        onClick: onFlash,
        problems,
      }}
    >
      <div className="flex flex-col gap-4">
        {devices.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border py-14 text-center">
            <HardDrive className="size-8 text-muted-foreground/60" />
            <p className="text-sm text-muted-foreground">
              {devicesLoading
                ? "Scanning for storage devices…"
                : usbCapable
                  ? onlyOverUsb(board)
                    ? `${connectHint(board)}, and it'll show up here.`
                    : "Insert an SD card, or connect the board in flashing mode, and it'll show up here."
                  : "Insert an SD card and it'll show up here."}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {devices.map((d) => (
              <SelectableCard
                key={d.path}
                icon={isUsbTarget(d.path) ? <Cpu /> : <HardDrive />}
                title={titleOf(d)}
                selected={selectedDisk === d.path}
                disabled={tooSmall(d) || !fitsBoard(d, board)}
                onClick={() => onSelectDisk(d.path)}
              >
                <span className="text-sm text-muted-foreground">
                  {d.size_human}
                </span>
                {isUsbTarget(d.path) && !fitsBoard(d, board) ? (
                  <span className="text-xs text-destructive">
                    This is a {d.name.split(" ")[0]} board; the image is for the{" "}
                    {boardName}
                  </span>
                ) : null}
                {!isUsbTarget(d.path) && onlyOverUsb(board) ? (
                  <span className="text-xs text-destructive">
                    The {boardName} has no card slot; it is written over USB
                  </span>
                ) : null}
                {tooSmall(d) ? (
                  <span className="text-xs text-destructive">
                    Too small for this image
                  </span>
                ) : null}
                {d.mounted && d.mount_points.length > 0 ? (
                  <span className="text-xs text-muted-foreground">
                    Mounted as {d.mount_points.join(", ")}
                  </span>
                ) : null}
              </SelectableCard>
            ))}
            {selected === null ? (
              <p className="text-sm text-muted-foreground">
                Pick where to write.
              </p>
            ) : null}
          </div>
        )}

        {board !== null && usbCapable && !boardOnUsb ? (
          <FlashingModeSteps board={board} running={runningBoards.length > 0} />
        ) : null}

        <div className="flex flex-col gap-3 rounded-xl border border-border p-4">
          <h2 className="text-sm font-medium">What will be written</h2>
          <dl className="flex flex-col gap-2">
            {rows.map(({ label, value, warn, fromBackup, step }) => (
              <div
                key={label}
                className="flex items-baseline justify-between gap-4 text-sm"
              >
                <dt className="shrink-0 text-muted-foreground">{label}</dt>
                <dd className="flex min-w-0 items-baseline gap-3">
                  {fromBackup ? <FromBackup /> : null}
                  <span
                    className={cn(
                      "text-right break-all",
                      warn && "font-medium text-destructive",
                    )}
                  >
                    {value}
                  </span>
                  {step === STEP.storage ? null : (
                    <button
                      type="button"
                      onClick={() => onEditStep(step)}
                      aria-label={`Change ${label}`}
                      className="shrink-0 rounded-sm text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      Change
                    </button>
                  )}
                </dd>
              </div>
            ))}
            <div className="flex items-center justify-between gap-4 text-sm">
              <dt className="shrink-0 text-muted-foreground">Aircast Cloud</dt>
              <dd className="flex min-w-0 items-center gap-3">
                <span className="text-right break-all">
                  {cloudLinkSummary(cloudLink)}
                </span>
                {cloudLink.account === null ? (
                  <CloudSignInButton />
                ) : (
                  <Switch
                    aria-label="Link to Aircast Cloud"
                    checked={linkedAccount(cloudLink) !== null}
                    disabled={cloudLink.sameDrone || cloudLink.usb}
                    onCheckedChange={onCloudLink}
                  />
                )}
              </dd>
            </div>
          </dl>
        </div>

        {selected && writesBoard ? (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertTitle>
              Replace everything on the {boardName}&apos;s built-in storage?
            </AlertTitle>
            <AlertDescription>
              Whatever system is on it now is erased. This cannot be undone.
              Keep the board plugged in until the write finishes.
            </AlertDescription>
          </Alert>
        ) : selected ? (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertTitle>
              Erase {selected.name} · {selected.size_human}?
            </AlertTitle>
            <AlertDescription>
              Everything on {selected.path} is overwritten. This cannot be
              undone. You'll be asked for your password before the write starts
              — stay nearby.
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
    </StepShell>
  );
}

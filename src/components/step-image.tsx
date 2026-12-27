import { useState } from "react";
import { FileImage, Package, TriangleAlert } from "lucide-react";

import { BoardCard, boardPhoto } from "@/components/board-card";
import { SelectableCard } from "@/components/selectable-card";
import { StepShell, type Problem } from "@/components/step-shell";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatBytes, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { SourceKind } from "@/components/wizard-types";
import type { Board, Release } from "@/types";
import { releaseLabel } from "./release-label";

function aircastTitle(board: Board | null, release: Release | null): string {
  if (board === null) return "Aircast OS";
  const recommended = release !== null && !release.prerelease;
  return `Aircast OS for ${board.name}${recommended ? " (recommended)" : ""}`;
}

function modelTitle(board: Board): string {
  const model = board.name.replace(`${board.maker} `, "");
  return /^\d/.test(model) ? board.name : model;
}

const rangeDetail = (range: Board[]): string =>
  range.length === 1 ? range[0].detail : `${range.length} models`;

function BetaNote({ board }: { board: Board }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
      <p className="text-sm text-muted-foreground">
        {board.tested
          ? `${board.name} support is in beta. It has been tested on real hardware.`
          : `${board.name} support is in beta: the image is built and checked, but hasn't been tested on real hardware yet.`}
      </p>
    </div>
  );
}

export function StepImage({
  boards,
  board,
  onBoard,
  sourceKind,
  onSourceKind,
  release,
  releases,
  onSelectVersion,
  releaseLoading,
  releaseError,
  localFileName,
  onPickLocal,
  cacheStatus,
  onNext,
}: {
  boards: Board[];
  board: Board | null;
  onBoard: (board: Board) => void;
  sourceKind: SourceKind;
  onSourceKind: (kind: SourceKind) => void;
  release: Release | null;
  releases: Release[];
  onSelectVersion: (version: string) => void;
  releaseLoading: boolean;
  releaseError: string | null;
  localFileName: string | null;
  onPickLocal: () => void;
  cacheStatus: string | null;
  onNext: () => void;
}) {
  const [pickedMaker, setPickedMaker] = useState<string | null>(null);
  const makers = [...new Set(boards.map((option) => option.maker))];
  const supportedMakers = makers.filter((name) =>
    boards.some((option) => option.maker === name && !option.beta),
  );
  const betaMakers = makers.filter((name) => !supportedMakers.includes(name));
  const maker = pickedMaker ?? board?.maker ?? null;
  const models = boards.filter((option) => option.maker === maker);
  const chosen = board !== null && board.maker === maker ? board : null;
  const pickMaker = (name: string) => {
    const only = boards.filter((option) => option.maker === name);
    setPickedMaker(name);
    return only.length === 1 ? onBoard(only[0]) : undefined;
  };
  const pickModel = (id: string) => {
    const next = models.find((option) => option.id === id);
    return next ? onBoard(next) : undefined;
  };

  const problems: Problem[] =
    sourceKind === "local"
      ? localFileName === null
        ? [{ message: "Choose the image file to write", fix: onPickLocal }]
        : []
      : chosen === null
        ? [
            {
              message:
                maker !== null && models.length > 1
                  ? `Choose the ${maker} model`
                  : "Choose the board this card is for",
            },
          ]
        : release !== null
          ? []
          : releaseLoading
            ? [{ message: "Wait for the Aircast OS releases to load" }]
            : [
                {
                  message:
                    "Aircast OS isn't available right now — choose a local image file instead",
                  fix: onPickLocal,
                },
              ];

  return (
    <StepShell
      heading="Operating system"
      description="Choose the board this card is for, then the image to write."
      next={{ label: "Next", onClick: onNext, problems }}
    >
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-3">
          <h2 className="text-sm font-medium">Which board is this card for?</h2>
          <div role="group" aria-label="Board" className="flex flex-col gap-3">
            {supportedMakers.map((name) => {
              const range = boards.filter((option) => option.maker === name);
              return (
                <BoardCard
                  key={name}
                  compact
                  photo={boardPhoto(range[0].id)}
                  title={name}
                  selected={maker === name}
                  onClick={() => pickMaker(name)}
                >
                  <span className="text-sm text-muted-foreground">
                    {rangeDetail(range)}
                  </span>
                </BoardCard>
              );
            })}
            {betaMakers.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">
                  Other boards · beta
                </span>
                {betaMakers.map((name) => (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={maker === name}
                    onClick={() => pickMaker(name)}
                    className={cn(
                      "rounded-md border px-2.5 py-1 text-xs transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                      maker === name
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground",
                    )}
                  >
                    {name}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {models.length > 1 ||
          (maker !== null && betaMakers.includes(maker)) ? (
            <div
              role="group"
              aria-label="Model"
              className="grid grid-cols-4 gap-3"
            >
              {models.map((option) => (
                <BoardCard
                  key={option.id}
                  board={option.id}
                  photo={boardPhoto(option.id)}
                  title={modelTitle(option)}
                  selected={chosen?.id === option.id}
                  onClick={() => pickModel(option.id)}
                >
                  <span className="text-xs text-muted-foreground">
                    {option.detail}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {option.builtinWifi ? "Built-in WiFi" : "No WiFi"}
                  </span>
                </BoardCard>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-3">
          <h2 className="text-sm font-medium">Image</h2>
          <SelectableCard
            icon={<Package />}
            title={aircastTitle(chosen, release)}
            selected={sourceKind === "aircast"}
            onClick={() => onSourceKind("aircast")}
          >
            <span className="text-sm break-words text-muted-foreground">
              {chosen === null
                ? "Choose a board to see its releases"
                : releaseLoading
                  ? "Loading…"
                  : releaseError
                    ? releaseError
                    : release
                      ? `${release.version}${releaseLabel(release)} · ${release.image.filename} · ${formatBytes(release.image.size)}`
                      : "No release"}
            </span>
            {sourceKind === "aircast" && cacheStatus ? (
              <span className="mt-1 block text-xs text-muted-foreground">
                {cacheStatus}
              </span>
            ) : null}
          </SelectableCard>

          {sourceKind === "aircast" && chosen?.beta ? (
            <BetaNote board={chosen} />
          ) : null}

          {sourceKind === "aircast" &&
            chosen !== null &&
            releases.length > 1 && (
              <div className="flex items-center gap-2 pl-14">
                <span className="text-sm text-muted-foreground">Version</span>
                <Select
                  value={release ? release.version : ""}
                  onValueChange={(value) => onSelectVersion(String(value))}
                >
                  <SelectTrigger size="sm" aria-label="Aircast OS version">
                    <SelectValue>{(value) => String(value)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent className="min-w-64">
                    {releases.map((option, index) => (
                      <SelectItem key={option.version} value={option.version}>
                        <span className="flex-1">
                          {option.version}
                          {index === 0 ? " (latest)" : ""}
                          {releaseLabel(option)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {formatDate(option.created_at)}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

          <SelectableCard
            icon={<FileImage />}
            title="Use custom .img"
            selected={sourceKind === "local"}
            onClick={onPickLocal}
          >
            <span className="text-sm break-words text-muted-foreground">
              {sourceKind === "local" && localFileName
                ? localFileName
                : "Browse for a local .img, .xz or .gz file"}
            </span>
          </SelectableCard>
        </div>
      </div>
    </StepShell>
  );
}

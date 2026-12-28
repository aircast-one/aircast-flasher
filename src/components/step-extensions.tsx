import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, LoaderCircle, Puzzle, Search } from "lucide-react";

import { StepShell, focusField } from "@/components/step-shell";
import { AdvancedSection } from "@/components/advanced-section";
import { SettingCard } from "@/components/setting-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  REMOTE_ACCESS,
  foundOffers,
  isRecommended,
  missingSettings,
  optionalSummary,
  setupFieldId,
  setupValue,
  sortOffers,
} from "@/components/extensions";
import {
  RemoteAccessSection,
  type RemoteAccessProps,
} from "@/components/remote-access-section";
import { remoteAccessProblems } from "@/components/step-network.validation";
import { TailnetName, type TailnetNameProps } from "@/components/tailnet-name";
import { searchExtensions } from "@/api";
import { formatBytes } from "@/lib/format";
import type { ExtensionOffer, ExtensionSettings, SetupField } from "@/types";

function Recommended() {
  return (
    <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">
      Recommended
    </span>
  );
}

const TYPING_PAUSE_MS = 250;
const LONGEST_QUERY = 200;

const pause = () =>
  new Promise((resolve) => setTimeout(resolve, TYPING_PAUSE_MS));

function Community() {
  return (
    <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-xs font-medium">
      Community
    </span>
  );
}

function Permissions({ offer }: { offer: ExtensionOffer }) {
  return (
    <div className="text-sm">
      <p>
        Aircast reviewed this version.
        {offer.permissions.length > 0 ? " It can:" : null}
      </p>
      <ul className="list-disc pl-5">
        {offer.permissions.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </div>
  );
}

function Added() {
  return (
    <span className="flex shrink-0 items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground">
      <Check className="size-3" />
      Added
    </span>
  );
}

function OfferIcon({ svg }: { svg: string }) {
  return svg === "" ? (
    <Puzzle />
  ) : (
    <span
      aria-hidden
      className="size-4.5 bg-current"
      style={{
        mask: `url("data:image/svg+xml,${encodeURIComponent(svg)}") center / contain no-repeat`,
      }}
    />
  );
}

function SetupInput({
  id,
  field,
  value,
  onChange,
}: {
  id: string;
  field: SetupField;
  value: string;
  onChange: (value: string) => void;
}) {
  const describedBy = field.hint === "" ? undefined : `${id}-hint`;
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{field.label}</Label>
      {field.options.length > 0 ? (
        <Select value={value} onValueChange={(v) => onChange(String(v))}>
          <SelectTrigger
            id={id}
            aria-describedby={describedBy}
            className="w-full"
          >
            <SelectValue>
              {(v) => field.options.find((o) => o.value === v)?.label}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {field.options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          id={id}
          type={field.type === "password" ? "password" : "text"}
          inputMode={field.type === "number" ? "numeric" : undefined}
          value={value}
          onChange={(e) => onChange(e.currentTarget.value)}
          placeholder={field.placeholder}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-required={field.required}
          aria-describedby={describedBy}
        />
      )}
      {field.hint === "" ? null : (
        <p id={describedBy} className="text-sm">
          {field.hint}
        </p>
      )}
    </div>
  );
}

const addButtonId = (extension: string) => `add-${extension}`;

const keepFocus = (id: string) =>
  setTimeout(() => document.getElementById(id)?.focus({ preventScroll: true }));

const opensUp = (offer: ExtensionOffer) =>
  offer.id === REMOTE_ACCESS ||
  offer.author !== null ||
  offer.setup.length > 0;

function OfferCard({
  offer,
  picked,
  required,
  fromBackup,
  saved,
  onPick,
  onSetting,
  children,
}: {
  offer: ExtensionOffer;
  picked: boolean;
  required: boolean;
  fromBackup: boolean;
  saved: Record<string, string> | undefined;
  onPick: (on: boolean) => void;
  onSetting: (field: string, value: string) => void;
  children: ReactNode;
}) {
  const mustFill = offer.setup.filter((field) => field.required);
  const optional = offer.setup.filter((field) => !field.required);
  const setupInput = (field: SetupField) => (
    <SetupInput
      key={field.name}
      id={setupFieldId(offer.id, field.name)}
      field={field}
      value={setupValue(field, saved)}
      onChange={(value) => onSetting(field.name, value)}
    />
  );
  return (
    <SettingCard
      icon={<OfferIcon svg={offer.icon} />}
      title={offer.name}
      fromBackup={fromBackup}
      help={
        <>
          {offer.author === null ? null : <Community />}
          {picked ? <Added /> : isRecommended(offer) ? <Recommended /> : null}
        </>
      }
      description={
        <>
          {offer.summary}{" "}
          <span className="whitespace-nowrap">{formatBytes(offer.size)}</span>
          {offer.needsInternet
            ? ", and the drone needs internet to finish installing it."
            : "."}
          {offer.author === null ? null : ` Made by ${offer.author}.`}
          {required ? " The restored drone needs it." : null}
        </>
      }
      action={
        required ? null : (
          <Button
            id={addButtonId(offer.id)}
            type="button"
            variant={picked ? "outline" : "secondary"}
            className="min-w-20"
            onClick={() => onPick(!picked)}
            aria-label={`${picked ? "Remove" : "Add"} ${offer.name}`}
          >
            {picked ? "Remove" : "Add"}
          </Button>
        )
      }
    >
      {picked && (children || offer.author !== null || offer.setup.length > 0) ? (
        <>
          {offer.author === null ? null : <Permissions offer={offer} />}
          {mustFill.map(setupInput)}
          {children}
          {optional.length === 0 ? null : (
            <AdvancedSection
              id={`${offer.id}-advanced`}
              forceOpen={false}
              summary={
                <span className="min-w-0 truncate font-normal">
                  · {optionalSummary(optional, saved)}
                </span>
              }
            >
              {optional.map(setupInput)}
            </AdvancedSection>
          )}
        </>
      ) : null}
    </SettingCard>
  );
}

export function StepExtensions({
  offers,
  storeProblem,
  leftOut,
  loading,
  error,
  onRetry,
  picked,
  settings,
  remote,
  name,
  fighting,
  remoteFromBackup,
  onPick,
  onSetting,
  onBack,
  onNext,
}: {
  offers: ExtensionOffer[];
  storeProblem: string | null;
  leftOut: number;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  picked: string[];
  settings: ExtensionSettings;
  remote: RemoteAccessProps;
  name: TailnetNameProps;
  fighting: boolean;
  remoteFromBackup: boolean;
  onPick: (id: string, on: boolean) => void;
  onSetting: (id: string, field: string, value: string) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const [query, setQuery] = useState("");
  const remoteOn = picked.includes(REMOTE_ACCESS);
  const nameOnly = name.restore?.nameOnly === true;
  const remoteProblems =
    remote.rejoins !== null
      ? []
      : remoteOn
        ? remoteAccessProblems({ ...remote, fighting })
        : fighting
          ? [
              {
                message:
                  "Add Tailscale — in no-trace mode the tailnet is the only way in",
                field: addButtonId(REMOTE_ACCESS),
              },
            ]
          : [];
  const problems = [
    ...remoteProblems,
    ...missingSettings(offers, picked, settings),
  ].map(({ message, field }) => ({
    message,
    fix: () => {
      setQuery("");
      focusField(field)();
    },
  }));
  const words = query.trim();
  const search = useQuery({
    queryKey: ["extension-search", words],
    queryFn: ({ signal }) =>
      pause().then(() => (signal.aborted ? [] : searchExtensions(words))),
    enabled: words !== "" && storeProblem === null,
    retry: false,
  });
  const found = foundOffers(
    sortOffers(offers, picked),
    query,
    words === "" ? [] : (search.data ?? []),
  );
  return (
    <StepShell
      heading="Extensions"
      description="Pick what this drone needs. It installs them on first boot, and you can add or remove them later on the drone's Extensions page."
      back={{ onClick: onBack }}
      next={{ label: "Next", onClick: onNext, problems }}
    >
      <div className="flex flex-col gap-3">
        {loading ? (
          <p className="flex items-center gap-2 text-sm">
            <LoaderCircle className="size-4 animate-spin" />
            Looking for extensions…
          </p>
        ) : error !== null ? (
          <div className="flex flex-col items-start gap-3 rounded-xl border border-border p-4">
            <p className="text-sm">
              Couldn&apos;t load the extensions: {error}. You can continue
              without them and add them on the drone later.
            </p>
            <Button variant="outline" size="sm" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : offers.length === 0 ? (
          <p className="rounded-xl border border-border p-4 text-sm">
            There are no extensions for this board yet.
          </p>
        ) : (
          <>
            <InputGroup className="h-10">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
                maxLength={LONGEST_QUERY}
                placeholder="Search extensions"
                aria-label="Search extensions"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
            </InputGroup>
            {storeProblem === null ? null : (
              <div className="flex flex-col items-start gap-3 rounded-xl border border-border p-4">
                <p className="text-sm">
                  Community extensions aren&apos;t listed: {storeProblem}.
                  {leftOut > 0
                    ? ` ${leftOut} you added before won't go on this card.`
                    : null}
                </p>
                <Button variant="outline" size="sm" onClick={onRetry}>
                  Try again
                </Button>
              </div>
            )}
            {found.length === 0 && search.isFetching ? (
              <p className="flex items-center gap-2 text-sm">
                <LoaderCircle className="size-4 animate-spin" />
                Searching the store…
              </p>
            ) : found.length === 0 ? (
              <div className="flex flex-col items-start gap-3 rounded-xl border border-border p-4">
                <p className="text-sm">
                  No extension matches &ldquo;{query}&rdquo;.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setQuery("")}
                >
                  Show all
                </Button>
              </div>
            ) : (
              found.map((offer) => (
                <OfferCard
                  key={offer.id}
                  offer={offer}
                  picked={picked.includes(offer.id)}
                  required={
                    offer.id === REMOTE_ACCESS &&
                    remote.rejoins !== null &&
                    !nameOnly
                  }
                  fromBackup={offer.id === REMOTE_ACCESS && remoteFromBackup}
                  saved={settings[offer.id]}
                  onPick={(on) => {
                    onPick(offer.id, on);
                    if (on && opensUp(offer)) focusField(addButtonId(offer.id))();
                    else keepFocus(addButtonId(offer.id));
                  }}
                  onSetting={(field, value) =>
                    onSetting(offer.id, field, value)
                  }
                >
                  {offer.id === REMOTE_ACCESS ? (
                    <>
                      <TailnetName id="tailnet-name" {...name} />
                      {nameOnly ? null : <RemoteAccessSection {...remote} />}
                    </>
                  ) : null}
                </OfferCard>
              ))
            )}
          </>
        )}
      </div>
    </StepShell>
  );
}

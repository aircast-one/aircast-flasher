import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Cable,
  CircleCheck,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  TriangleAlert,
  Wifi,
} from "lucide-react";

import { AdvancedSection } from "@/components/advanced-section";
import { Button } from "@/components/ui/button";
import {
  Autocomplete,
  AutocompleteContent,
  AutocompleteEmpty,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
} from "@/components/ui/autocomplete";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StepShell, focusField } from "@/components/step-shell";
import {
  isInvalidWifiPassword,
  isValidHostname,
  joinsOpenNetwork,
  listsNetwork,
  needsSsid,
  networkProblems,
} from "@/components/step-network.validation";
import { GENERATED_HOSTNAME } from "@/components/default-hostname";
import { TailnetName, useTailnetName } from "@/components/tailnet-name";
import { errorMessage } from "@/lib/format";
import {
  openLocationSettings,
  savedWifiPassword,
  testWifi,
  wifiNamesRefused,
} from "@/api";
import { useBackups } from "@/lib/use-backups";
import { RestoreSection } from "@/components/restore-section";
import { restoreProblems } from "@/components/restore-card";
import type { RestoreDraft } from "@/components/wizard-types";
import type { Board } from "@/types";

const ON_MAC = navigator.userAgent.includes("Macintosh");

function AdapterNote({ name }: { name: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
      <p className="text-sm text-muted-foreground">
        {name} has no built-in WiFi. It joins this network only with a USB WiFi
        adapter plugged in.
      </p>
    </div>
  );
}

export function StepNetwork({
  board,
  ssid,
  onSsid,
  knownNetworks,
  currentNetwork,
  scanning,
  onRescan,
  password,
  onPassword,
  showPassword,
  onToggleShowPassword,
  hostname,
  onHostname,
  checksTailnet,
  noWifi,
  onNoWifi,
  restore,
  onRestore,
  onBack,
  onNext,
}: {
  board: Board | null;
  ssid: string;
  onSsid: (v: string) => void;
  knownNetworks: string[];
  currentNetwork: string | null;
  scanning: boolean;
  onRescan: () => void;
  password: string;
  onPassword: (v: string) => void;
  showPassword: boolean;
  onToggleShowPassword: () => void;
  hostname: string;
  onHostname: (v: string) => void;
  checksTailnet: boolean;
  noWifi: boolean;
  onNoWifi: (v: boolean) => void;
  restore: RestoreDraft | null;
  onRestore: (next: RestoreDraft | null) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const backups = useBackups();
  const [ssidTouched, setSsidTouched] = useState(false);
  const namesRefused = useQuery({
    queryKey: ["wifi-names-refused"],
    queryFn: wifiNamesRefused,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const wifiTest = useMutation({
    mutationFn: (net: { ssid: string; password: string }) =>
      testWifi(net.ssid, net.password),
  });

  const savedPassword = useMutation({
    mutationFn: savedWifiPassword,
    onSuccess: (found, askedFor) => {
      if (askedFor === ssid.trim() && password === "") onPassword(found);
    },
  });

  const trimmedHostname = hostname.trim();
  const hostnameEmpty = trimmedHostname === "";
  const hostnameValid = isValidHostname(hostname);
  const hostnameGenerated = GENERATED_HOSTNAME.test(trimmedHostname);
  const ssidMissing = needsSsid(noWifi, ssid);

  const { replaces, taken } = useTailnetName(hostname, restore);
  const asksAboutName = checksTailnet && (taken || restore?.nameOnly === true);

  const wifiPasswordInvalid = !noWifi && isInvalidWifiPassword(password);
  const passwordEmpty = joinsOpenNetwork({ noWifi, ssid, password });
  const trimmedSsid = ssid.trim();
  const askedForThis = savedPassword.variables === trimmedSsid;
  const testedThis =
    wifiTest.variables?.ssid === trimmedSsid &&
    wifiTest.variables?.password === password;
  const wifilessBoard = board !== null && !board.builtinWifi ? board : null;

  const hostnameProblem = hostnameEmpty || !hostnameValid;

  return (
    <StepShell
      heading="Network"
      description={
        noWifi
          ? "Nothing to set up: this drone gets online over Ethernet or a cellular modem."
          : "The WiFi this drone joins when it starts."
      }
      back={{ onClick: onBack }}
      next={{
        label: "Next",
        onClick: onNext,
        problems: [
          ...networkProblems({ noWifi, ssid, password, hostname }).map(
            ({ field, message }) => ({ message, fix: focusField(field) }),
          ),
          ...restoreProblems(restore, backups).map(({ field, message }) => ({
            message,
            fix: focusField(field),
          })),
        ],
      }}
    >
      <div className="flex max-w-xl flex-col gap-5">
        {noWifi ? (
          <div className="flex flex-col gap-2 rounded-xl border border-border p-4">
            <p className="text-sm font-medium">
              No WiFi will be written to the card
            </p>
            <p className="text-sm text-muted-foreground">
              {wifilessBoard
                ? `${wifilessBoard.name} has no built-in WiFi, so it gets its network from Ethernet or a cellular modem. Set up WiFi only if a USB WiFi adapter is plugged in.`
                : "This drone gets its network from Ethernet or a cellular modem."}
            </p>
            <Button
              type="button"
              variant="secondary"
              className="mt-1 self-start"
              onClick={() => onNoWifi(false)}
            >
              <Wifi className="size-4" />
              Set up WiFi instead
            </Button>
          </div>
        ) : (
          <>
            {wifilessBoard ? <AdapterNote name={wifilessBoard.name} /> : null}
            <div className="flex flex-col gap-2">
              <Label htmlFor="ssid">WiFi network</Label>
              <div className="flex items-start gap-2">
                <Autocomplete
                  items={knownNetworks}
                  filter={(network: string, query: string) =>
                    listsNetwork(network, query, knownNetworks)
                  }
                  value={ssid}
                  onValueChange={(value) => {
                    setSsidTouched(true);
                    onSsid(value);
                  }}
                >
                  <AutocompleteInput
                    id="ssid"
                    placeholder="Pick a network nearby or type one"
                    className="flex-1"
                    onBlur={() => setSsidTouched(true)}
                    aria-invalid={ssidMissing && ssidTouched}
                    aria-describedby={ssidMissing ? "ssid-help" : undefined}
                  />
                  <AutocompleteContent>
                    <AutocompleteEmpty>
                      No matching network — it'll be saved as typed.
                    </AutocompleteEmpty>
                    <AutocompleteList>
                      {(network: string) => (
                        <AutocompleteItem key={network} value={network}>
                          <Wifi className="text-muted-foreground" />
                          {network}
                        </AutocompleteItem>
                      )}
                    </AutocompleteList>
                  </AutocompleteContent>
                </Autocomplete>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={onRescan}
                  disabled={scanning}
                  aria-label="Look for networks again"
                  title="Look for networks again"
                >
                  <RefreshCw className={scanning ? "animate-spin" : undefined} />
                </Button>
              </div>
              {ssidMissing ? (
                <p
                  id="ssid-help"
                  className={
                    ssidTouched
                      ? "text-sm text-destructive"
                      : "text-sm text-muted-foreground"
                  }
                >
                  Enter the WiFi the drone joins — without it the drone never
                  comes online.
                </p>
              ) : null}
              {ssidMissing && currentNetwork !== null ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="self-start"
                  onClick={() => {
                    onSsid(currentNetwork);
                    if (ON_MAC && password === "")
                      savedPassword.mutate(currentNetwork);
                  }}
                >
                  <Wifi className="size-4" />
                  Use {currentNetwork}, this computer&apos;s network
                </Button>
              ) : ssidMissing && namesRefused.data ? (
                <div className="flex flex-col items-start gap-2">
                  <p id="wifi-names-refused" className="text-sm">
                    macOS hides WiFi names from Aircast Flasher. Allow it under
                    Location Services to use this Mac&apos;s network.
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void openLocationSettings()}
                  >
                    Open Location Services
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="password">WiFi password</Label>
              <div className="flex gap-2">
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => onPassword(e.currentTarget.value)}
                  className="flex-1"
                  aria-invalid={wifiPasswordInvalid}
                  aria-describedby={
                    wifiPasswordInvalid
                      ? "password-help"
                      : passwordEmpty
                        ? "password-empty"
                        : undefined
                  }
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  onClick={onToggleShowPassword}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff /> : <Eye />}
                </Button>
              </div>
              {wifiPasswordInvalid ? (
                <p id="password-help" className="text-sm text-destructive">
                  A WiFi password is 8–63 characters — the drone cannot join
                  with this one.
                </p>
              ) : null}
              {passwordEmpty ? (
                <>
                  <p
                    id="password-empty"
                    className="flex items-start gap-1.5 text-sm text-amber-600 dark:text-amber-400"
                  >
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                    Without a password, the drone can join {trimmedSsid} only
                    if it is an open network.
                  </p>
                  {ON_MAC ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="self-start"
                      disabled={savedPassword.isPending}
                      onClick={() => savedPassword.mutate(trimmedSsid)}
                    >
                      <KeyRound className="size-4" />
                      {savedPassword.isPending
                        ? "Waiting for macOS…"
                        : "Use this Mac's saved password"}
                    </Button>
                  ) : null}
                  {savedPassword.isError && askedForThis ? (
                    <p
                      id="saved-password-error"
                      role="alert"
                      className="flex items-start gap-1.5 text-sm text-destructive"
                    >
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                      {errorMessage(
                        savedPassword.error,
                        "The Keychain could not be read.",
                      )}
                    </p>
                  ) : null}
                </>
              ) : null}
            </div>
          </>
        )}

        <AdvancedSection
          id="network-advanced"
          forceOpen={hostnameProblem || asksAboutName || restore !== null}
          summary={
            <span className="font-normal">
              · Drone name: {trimmedHostname || "none"}
            </span>
          }
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor="hostname">Drone name</Label>
            <Input
              id="hostname"
              value={hostname}
              onChange={(e) => onHostname(e.currentTarget.value)}
              onFocus={(e) => {
                if (hostnameGenerated) e.currentTarget.select();
              }}
              placeholder="e.g. falcon-01"
              required
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={!hostnameValid}
              aria-describedby="hostname-help"
            />
            {asksAboutName ? (
              <TailnetName
                id="hostname-help"
                hostname={hostname}
                onHostname={onHostname}
                restore={restore}
                onRestore={onRestore}
              />
            ) : (
              <p id="hostname-help" className="text-sm text-muted-foreground">
                {hostnameEmpty ? (
                  <span className="text-destructive">
                    Enter a drone name to continue.
                  </span>
                ) : !hostnameValid ? (
                  <span className="text-destructive">
                    Use lowercase letters, numbers, and hyphens only (e.g.
                    falcon-01).
                  </span>
                ) : replaces && !restore?.nameOnly ? (
                  <>
                    This card replaces{" "}
                    <span className="font-medium text-foreground">
                      {trimmedHostname}
                    </span>
                    , with the settings from its backup.
                  </>
                ) : (
                  <>
                    Reachable at{" "}
                    <span className="font-medium text-foreground">
                      {trimmedHostname}.local
                    </span>
                  </>
                )}
              </p>
            )}
          </div>

          {noWifi ? null : (
            <>
              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="self-start"
                  disabled={
                    ssidMissing || wifiPasswordInvalid || wifiTest.isPending
                  }
                  onClick={() =>
                    wifiTest.mutate({ ssid: trimmedSsid, password })
                  }
                >
                  <Wifi className="size-4" />
                  {wifiTest.isPending && testedThis
                    ? "Testing…"
                    : "Test from this computer"}
                </Button>
                <p
                  id="wifi-test-result"
                  className={
                    testedThis && wifiTest.isError
                      ? "flex items-start gap-1.5 text-sm text-destructive"
                      : testedThis && wifiTest.isSuccess
                        ? "flex items-start gap-1.5 text-sm text-green-600 dark:text-green-400"
                        : "text-sm text-muted-foreground"
                  }
                >
                  {testedThis && wifiTest.isError ? (
                    <>
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                      {errorMessage(wifiTest.error, "The test could not run.")}
                    </>
                  ) : testedThis && wifiTest.isSuccess ? (
                    <>
                      <CircleCheck className="mt-0.5 size-4 shrink-0" />
                      {wifiTest.data}
                    </>
                  ) : (
                    "Joins this WiFi from this computer to check the password. This computer's WiFi switches to it."
                  )}
                </p>
              </div>

              <button
                type="button"
                onClick={() => onNoWifi(true)}
                className="flex items-center gap-1.5 self-start text-sm text-muted-foreground hover:text-foreground"
              >
                <Cable className="size-4" />
                This drone uses Ethernet or cellular only
              </button>
            </>
          )}

          <RestoreSection
            backups={backups}
            restore={restore?.nameOnly ? null : restore}
            onRestore={onRestore}
          />
        </AdvancedSection>
      </div>
    </StepShell>
  );
}

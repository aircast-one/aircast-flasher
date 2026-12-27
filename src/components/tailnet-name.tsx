import { Replace } from "lucide-react";

import { Button } from "@/components/ui/button";
import { nextFreeHostname } from "@/components/next-hostname";
import { backupToKeepName } from "@/components/restore-card";
import type { RestoreDraft } from "@/components/wizard-types";
import { useBackups } from "@/lib/use-backups";
import { useLocalTailscale } from "@/lib/use-local-tailscale";

export interface TailnetNameProps {
  hostname: string;
  onHostname: (v: string) => void;
  restore: RestoreDraft | null;
  onRestore: (next: RestoreDraft | null) => void;
}

export function useTailnetName(
  hostname: string,
  restore: RestoreDraft | null,
) {
  const local = useLocalTailscale();
  const backups = useBackups();
  const name = hostname.trim().toLowerCase();
  const takenNames = (local?.peers ?? [])
    .filter((peer) => peer.sameTailnet)
    .map((peer) => peer.hostName.toLowerCase());
  const replaces =
    restore?.sameDrone === true &&
    backups.find((b) => b.id === restore.backup)?.hostname.toLowerCase() ===
      name;
  const taken = !replaces && takenNames.includes(name);
  return {
    replaces,
    taken,
    keepsName: taken ? backupToKeepName(name, backups) : null,
    suggestion: nextFreeHostname(hostname.trim(), takenNames),
  };
}

export function TailnetName({
  id,
  hostname,
  onHostname,
  restore,
  onRestore,
}: TailnetNameProps & { id: string }) {
  const { taken, keepsName, suggestion } = useTailnetName(hostname, restore);
  const name = hostname.trim();

  if (restore?.nameOnly)
    return (
      <div className="flex flex-col items-start gap-2">
        <p id={id} className="text-sm">
          This card replaces <span className="font-medium">{name}</span> and
          takes over its name. It needs no key, and none of the old settings are
          copied. Keep the old one off.
        </p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => onRestore(null)}
        >
          Undo
        </Button>
      </div>
    );

  return taken ? (
    <div className="flex flex-col gap-2">
      <p id={id} className="text-sm text-amber-600 dark:text-amber-400">
        <span className="font-medium">{name}</span> is already on your tailnet,
        so this drone would get another name there.
        {keepsName
          ? null
          : " To keep the name, delete the old drone from your tailnet first."}
      </p>
      <div className="flex flex-wrap gap-2">
        {keepsName ? (
          <Button
            type="button"
            size="sm"
            onClick={() =>
              onRestore({
                backup: keepsName.id,
                sameDrone: true,
                nameOnly: true,
              })
            }
          >
            <Replace className="size-4" />
            Replace the old {name}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => onHostname(suggestion)}
        >
          Use {suggestion}
        </Button>
      </div>
    </div>
  ) : null;
}

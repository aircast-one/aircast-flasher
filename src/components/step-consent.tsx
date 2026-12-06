import { BarChart3 } from "lucide-react";

import { SettingCard } from "@/components/setting-card";
import { StepShell } from "@/components/step-shell";

export function StepConsent({
  onAnswer,
}: {
  onAnswer: (share: boolean) => void;
}) {
  return (
    <StepShell
      heading="Diagnostics"
      description="When a card fails to write, diagnostics show us where, so we can fix it for everyone. You can turn them off any time in the sidebar."
      back={{ label: "No thanks", onClick: () => onAnswer(false) }}
      next={{ label: "Share", onClick: () => onAnswer(true) }}
    >
      <div data-testid="consent-step">
        <SettingCard
          icon={<BarChart3 />}
          title="Help us fix failed cards"
          description="Anonymous: which steps you reach, whether the card wrote and how fast. Never your WiFi name or password, keys or drone name."
          action={null}
        />
      </div>
    </StepShell>
  );
}

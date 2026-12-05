import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

export function AdvancedSection({
  id,
  forceOpen,
  summary,
  children,
}: {
  id: string;
  forceOpen: boolean;
  summary: ReactNode;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState(false);
  return (
    <details
      id={id}
      open={opened || forceOpen}
      onToggle={(e) => setOpened(e.currentTarget.open)}
      className="group"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 py-1 text-sm font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
        Advanced
        {summary}
      </summary>
      <div className="mt-3 flex flex-col gap-4">{children}</div>
    </details>
  );
}

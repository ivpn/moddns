import { Tooltip } from "@/components/ui/tooltip";
import { STALE_COPY, type StaleScope, staleTooltip } from "./staleness";

/** Neutral pill marking a list (or a group whose lists all are) whose content has not changed for longer than usual. */
export default function StaleBadge({ since, scope = "list" }: { since?: string; scope?: StaleScope }) {
    const tooltip = staleTooltip(since, scope);
    return (
        <Tooltip content={tooltip} side="top" align="start" maxWidthClassName="max-w-[260px] md:max-w-[300px]">
            <button
                type="button"
                data-testid="stale-badge"
                aria-label={`${STALE_COPY.label}. ${tooltip}`}
                className="inline-flex h-[18px] items-center rounded-full border border-[var(--tailwind-colors-slate-600)] bg-[var(--tailwind-colors-slate-700)] px-2 text-[11px] font-medium leading-none text-[var(--tailwind-colors-slate-100)] cursor-default outline-none focus-visible:ring-2 focus-visible:ring-[var(--tailwind-colors-rdns-600)]/60"
            >
                {STALE_COPY.label}
            </button>
        </Tooltip>
    );
}

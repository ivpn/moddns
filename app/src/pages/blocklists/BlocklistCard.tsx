import React from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ExternalLinkIcon } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import StaleBadge from "./StaleBadge";
import { blocklistDescriptionLayout } from "./staleness";
import { formatEntries } from "./formatEntries";

interface BlocklistCardProps {
    title: string;
    description: string;
    entries?: number;
    updated: string;
    onSwitchChange?: (checked: boolean) => void;
    switchChecked?: boolean;
    switchDisabled?: boolean;
    homepage?: string;
    logoSrc?: string;
    /** Wordmark logos render at a fixed height with variable width instead of a square. */
    logoWide?: boolean;
    stale?: boolean;
    /** When the content last changed; dates the Stale tooltip. */
    staleSince?: string;
}

const BlocklistCard: React.FC<BlocklistCardProps> = ({
    title,
    description,
    entries,
    updated,
    onSwitchChange,
    switchChecked,
    switchDisabled,
    homepage,
    logoSrc,
    logoWide = false,
    stale = false,
    staleSince,
}) => {
    const entryCount = Number(entries ?? 0);
    const entriesLabel = formatEntries(entryCount);
    const layout = blocklistDescriptionLayout(stale);
    return (
        <Card data-testid="blocklist-card" className="bg-transparent dark:bg-[var(--variable-collection-surface)] p-3 border border-[var(--tailwind-colors-slate-light-300)] dark:border-transparent rounded-[var(--tailwind-primitives-border-radius-rounded)] shadow-sm flex flex-col justify-between h-[196px] lg:h-[180px] w-full overflow-hidden">
            <CardContent className="p-0 flex flex-col justify-between h-full">
                <div className="flex flex-col gap-1">
                    <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0 max-w-[70%] md:max-w-[75%] lg:max-w-[80%]">
                            {logoSrc ? (
                                <img
                                    data-testid="blocklist-logo"
                                    src={logoSrc}
                                    alt={`${title} logo`}
                                    loading="lazy"
                                    className={`${logoWide ? "h-4 w-auto max-w-[56px]" : "h-5 w-5"} mt-0.5 shrink-0 object-contain`}
                                />
                            ) : null}
                            <div className="text-tailwind-colors-slate-50 font-semibold text-base leading-tight truncate break-words" title={title}>
                                {title}
                            </div>
                        </div>
                        <Switch
                            checked={switchChecked}
                            onCheckedChange={onSwitchChange}
                            disabled={switchDisabled}
                            className="w-9 h-5
                            data-[state=unchecked]:bg-[var(--tailwind-colors-slate-700)]
                            data-[state=checked]:bg-[var(--tailwind-colors-rdns-600)]
                            [&>[data-slot=switch-thumb]]:bg-background
                            data-[state=checked]:[&>[data-slot=switch-thumb]]:bg-[var(--tailwind-colors-slate-50)]
                            data-[state=unchecked]:[&>[data-slot=switch-thumb]]:bg-[var(--tailwind-colors-slate-400)]
                            data-[state=checked]:[&>[data-slot=switch-thumb]]:translate-x-4"
                        />
                    </div>
                    <div className={`pt-2 ${layout.box}`}>
                        <div className={`font-text-xs-leading-5-normal text-[var(--tailwind-colors-slate-100)] text-xs overflow-hidden text-ellipsis [display:-webkit-box] [-webkit-box-orient:vertical] break-words hyphens-none ${layout.clamp}`}>
                            {description}
                        </div>
                    </div>
                </div>
                <div className="mt-4 flex flex-col gap-1">
                    {/* First row: entries (and updated inline only on >= xl); homepage button hidden here below xl.
                        A Stale badge leads this row below xl and wraps onto its own line above it on >= xl. */}
                    <div className="flex items-center justify-end gap-2 xl:justify-between xl:flex-wrap xl:gap-y-1">
                        {stale && (
                            <div className="flex items-center h-4 mr-auto xl:h-auto xl:basis-full">
                                <StaleBadge since={staleSince} />
                            </div>
                        )}
                        <div className="hidden xl:flex items-center flex-shrink-0">
                            <Tooltip content={homepage || "Open homepage"} maxWidthClassName="max-w-[280px] md:max-w-[320px]" side="right" align="center" shiftY={-25}>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="p-1 h-auto text-[var(--tailwind-colors-rdns-600)]"
                                    onClick={() => {
                                        if (homepage)
                                            window.open(homepage, "_blank", "noopener,noreferrer");
                                    }}
                                    aria-label={homepage ? `Open ${homepage}` : "Open homepage"}
                                >
                                    <ExternalLinkIcon className="h-4 w-4" />
                                </Button>
                            </Tooltip>
                        </div>
                        <div className="flex items-center text-xs text-[var(--tailwind-colors-slate-200)] min-w-0 flex-1 justify-end gap-2">
                            <span className={`shrink-0 whitespace-nowrap ${stale ? "" : "translate-y-[6px]"} xl:translate-y-0`} title={`${entryCount.toLocaleString("en-US")} entries`}>{entriesLabel} entries</span>
                            <div className="hidden xl:block h-3 w-px bg-[var(--tailwind-colors-slate-400)]" />
                            <span className="hidden xl:inline truncate" title={`Updated ${updated}`}>Updated {updated}</span>
                        </div>
                    </div>
                    {/* Second row: homepage button + Updated for mobile/tablet (below xl) */}
                    <div className="flex items-center justify-between xl:hidden text-xs text-[var(--tailwind-colors-slate-200)] leading-tight">
                        <div className="flex items-center">
                            <Tooltip content={homepage || "Open homepage"} maxWidthClassName="max-w-[240px] md:max-w-[300px]" side="top" align="start">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="p-1 h-auto text-[var(--tailwind-colors-rdns-600)]"
                                    onClick={() => {
                                        if (homepage)
                                            window.open(homepage, "_blank", "noopener,noreferrer");
                                    }}
                                    aria-label={homepage ? `Open ${homepage}` : "Open homepage"}
                                >
                                    <ExternalLinkIcon className="h-4 w-4" />
                                </Button>
                            </Tooltip>
                        </div>
                        <span className="truncate ml-2" title={`Updated ${updated}`}>Updated {updated}</span>
                    </div>
                </div>
            </CardContent>
        </Card>
    );
};

export default BlocklistCard;

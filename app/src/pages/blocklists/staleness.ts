import type { ModelBlocklist } from "@/api/client/api";

/** User-facing copy for the Stale badge. */
export const STALE_COPY = {
    label: "Stale",
    tooltip: (date: string) =>
        `No updates from the list's maintainer since ${date}. The list is still active and keeps blocking.`,
    tooltipUndated: "No recent updates from the list's maintainer. The list is still active and keeps blocking.",
    /** A group card is stale only when every list in it is; {date} is its most recent list update. */
    groupTooltip: (scope: GroupScope, date: string) =>
        `No list in this ${scope} has been updated since ${date}. The ${scope} is still active and keeps blocking the domains it already contains.`,
    groupTooltipUndated: (scope: GroupScope) =>
        `No list in this ${scope} has been updated recently. The ${scope} is still active and keeps blocking the domains it already contains.`,
};

/** What a Stale badge speaks for: one list, a category card, or another group card (Hagezi Native, NRD range). */
export type StaleScope = "list" | GroupScope;
export type GroupScope = "category" | "group";

/** Anchor of the FAQ item that explains Stale lists. */
export const STALE_FAQ_ID = "stale-blocklists";

// Cards have fixed heights: a stale group card trades its third description line for the badge line,
// and one more when its title wraps. Each line is 22px; 72px holds three.
const DESCRIPTION_LINES: Record<number, { box: string; clamp: string }> = {
    3: { box: "h-[72px]", clamp: "[-webkit-line-clamp:3]" },
    2: { box: "h-[50px]", clamp: "[-webkit-line-clamp:2]" },
    1: { box: "h-[28px]", clamp: "[-webkit-line-clamp:1]" },
};

export function descriptionLayout(stale: boolean, titleWraps = false): { box: string; clamp: string } {
    const lines = 3 - (stale ? 1 : 0) - (titleWraps ? 1 : 0);
    return DESCRIPTION_LINES[lines];
}

// A single list card shares its first footer row with the badge below lg, so only the
// one-row lg footer gives up a description line.
const BLOCKLIST_STALE_LINES = { box: "h-[72px] lg:h-[50px]", clamp: "[-webkit-line-clamp:3] lg:[-webkit-line-clamp:2]" };

export function blocklistDescriptionLayout(stale: boolean): { box: string; clamp: string } {
    return stale ? BLOCKLIST_STALE_LINES : DESCRIPTION_LINES[3];
}

export interface StaleInfo {
    stale: boolean;
    /** When the content last changed (RFC 3339), when known. */
    since?: string;
}

/** When the list's content last changed; `last_modified` until the content has been hashed. */
export function contentUpdatedAt(bl: ModelBlocklist): string {
    return bl.content_changed_at || bl.last_modified || "";
}

function latest(dates: Array<string | undefined>): string {
    let best = "";
    for (const d of dates) {
        if (d && (!best || new Date(d) > new Date(best))) best = d;
    }
    return best;
}

/** Most recent content change across `items`, or "" when none is known. */
export function mostRecentContentUpdate(items: ModelBlocklist[]): string {
    return latest(items.map(contentUpdatedAt));
}

function time(iso?: string): number {
    const t = iso ? new Date(iso).getTime() : NaN;
    return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/** Newest content first; lists not hashed yet follow, by `last_modified`; lists with neither come last. */
export function compareByContentUpdated(a: ModelBlocklist, b: ModelBlocklist): number {
    const aHashed = Boolean(a.content_changed_at);
    const bHashed = Boolean(b.content_changed_at);
    if (aHashed !== bHashed) return aHashed ? -1 : 1;
    const ta = aHashed ? time(a.content_changed_at) : time(a.last_modified);
    const tb = bHashed ? time(b.content_changed_at) : time(b.last_modified);
    if (ta === tb) return 0;
    return tb > ta ? 1 : -1;
}

export function staleInfo(bl: ModelBlocklist): StaleInfo {
    return bl.stale === true ? { stale: true, since: bl.content_changed_at } : { stale: false };
}

/** A group is stale only when every member is. */
export function groupStaleInfo(items: ModelBlocklist[]): StaleInfo {
    if (items.length === 0 || !items.every((bl) => bl.stale === true)) return { stale: false };
    const since = latest(items.map((bl) => bl.content_changed_at));
    return since ? { stale: true, since } : { stale: true };
}

export function anyStale(items: ModelBlocklist[]): boolean {
    return items.some((bl) => bl.stale === true);
}

// content_changed_at is UTC; show its own calendar day, not the viewer's local one.
const utcDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function staleTooltip(since?: string, scope: StaleScope = "list"): string {
    const when = since ? new Date(since) : null;
    const date = when && !Number.isNaN(when.getTime()) ? utcDate.format(when) : "";
    if (scope === "list") return date ? STALE_COPY.tooltip(date) : STALE_COPY.tooltipUndated;
    return date ? STALE_COPY.groupTooltip(scope, date) : STALE_COPY.groupTooltipUndated(scope);
}

import { describe, it, expect } from "vitest";
import type { ModelBlocklist } from "@/api/client/api";
import {
    anyStale,
    blocklistDescriptionLayout,
    compareByContentUpdated,
    descriptionLayout,
    contentUpdatedAt,
    groupStaleInfo,
    mostRecentContentUpdate,
    staleInfo,
    staleTooltip,
} from "@/pages/blocklists/staleness";
import { nativeSummary } from "@/pages/blocklists/nativeGroup";

function bl(id: string, extra: Partial<ModelBlocklist> = {}): ModelBlocklist {
    return { blocklist_id: id, name: id, description: "", ...extra } as ModelBlocklist;
}

describe("contentUpdatedAt", () => {
    // tableRef: api-endpoint-behaviour #H9
    it("prefers content_changed_at over last_modified", () => {
        expect(contentUpdatedAt(bl("a", { content_changed_at: "2026-07-18T12:00:00Z", last_modified: "2026-12-01T12:00:00Z" })))
            .toBe("2026-07-18T12:00:00Z");
    });

    // tableRef: api-endpoint-behaviour #H9
    it("falls back to last_modified while content_changed_at is absent", () => {
        expect(contentUpdatedAt(bl("a", { last_modified: "2026-12-01T12:00:00Z" }))).toBe("2026-12-01T12:00:00Z");
        expect(contentUpdatedAt(bl("a"))).toBe("");
    });

    // tableRef: api-endpoint-behaviour #H9
    it("picks the most recent member of a group by the same rule", () => {
        const items = [
            bl("a", { content_changed_at: "2026-07-18T12:00:00Z", last_modified: "2026-12-01T12:00:00Z" }),
            bl("b", { content_changed_at: "2026-09-01T12:00:00Z", last_modified: "2026-12-01T12:00:00Z" }),
            bl("c", { last_modified: "2026-08-01T12:00:00Z" }),
        ];
        expect(mostRecentContentUpdate(items)).toBe("2026-09-01T12:00:00Z");
        expect(mostRecentContentUpdate([])).toBe("");
    });

    // tableRef: api-endpoint-behaviour #H9
    it("feeds the native group summary", () => {
        const summary = nativeSummary([
            bl("a", { content_changed_at: "2026-07-18T12:00:00Z", last_modified: "2026-12-01T12:00:00Z" }),
            bl("b", { content_changed_at: "2026-06-01T12:00:00Z", last_modified: "2026-12-01T12:00:00Z" }),
        ], []);
        expect(summary.mostRecent).toBe("2026-07-18T12:00:00Z");
    });
});

describe("compareByContentUpdated", () => {
    // tableRef: api-endpoint-behaviour #H9, #H8
    it("orders hashed lists by content change, then unhashed lists by last_modified, missing last", () => {
        const items = [
            bl("unhashed-new", { last_modified: "2026-12-01T12:00:00Z" }),
            bl("none"),
            bl("hashed-old", { content_changed_at: "2026-03-01T12:00:00Z", last_modified: "2026-12-01T12:00:00Z" }),
            bl("unhashed-old", { last_modified: "2026-11-01T12:00:00Z" }),
            bl("hashed-new", { content_changed_at: "2026-10-01T12:00:00Z", last_modified: "2026-12-01T12:00:00Z" }),
        ];
        expect(items.slice().sort(compareByContentUpdated).map((b) => b.blocklist_id))
            .toEqual(["hashed-new", "hashed-old", "unhashed-new", "unhashed-old", "none"]);
    });

    // tableRef: api-endpoint-behaviour #H9
    it("treats an unparseable date like a missing one", () => {
        const bad = bl("bad", { last_modified: "not-a-date" });
        const good = bl("good", { last_modified: "2026-11-01T12:00:00Z" });
        expect(compareByContentUpdated(bad, good)).toBe(1);
        expect(compareByContentUpdated(good, bad)).toBe(-1);
        expect(compareByContentUpdated(bad, bl("none"))).toBe(0);
    });
});

describe("staleness", () => {
    // tableRef: api-endpoint-behaviour #H10
    it("marks a single list stale only when the API says so", () => {
        expect(staleInfo(bl("a", { stale: true, content_changed_at: "2026-07-18T12:00:00Z" })))
            .toEqual({ stale: true, since: "2026-07-18T12:00:00Z" });
        expect(staleInfo(bl("a", { stale: false, content_changed_at: "2026-07-18T12:00:00Z" })).stale).toBe(false);
        expect(staleInfo(bl("a")).stale).toBe(false);
    });

    // tableRef: api-endpoint-behaviour #H10
    it("marks a group stale only when every member is stale, dated by the most recent change", () => {
        const a = bl("a", { stale: true, content_changed_at: "2026-07-18T12:00:00Z" });
        const b = bl("b", { stale: true, content_changed_at: "2026-05-02T12:00:00Z" });
        const fresh = bl("c", { stale: false, content_changed_at: "2026-11-30T12:00:00Z" });
        expect(groupStaleInfo([a, b])).toEqual({ stale: true, since: "2026-07-18T12:00:00Z" });
        expect(groupStaleInfo([a, b, fresh]).stale).toBe(false);
        expect(groupStaleInfo([]).stale).toBe(false);
    });

    // tableRef: api-endpoint-behaviour #H11
    it("reports whether any list in the catalog is stale", () => {
        expect(anyStale([bl("a"), bl("b", { stale: true })])).toBe(true);
        expect(anyStale([bl("a", { stale: false }), bl("b")])).toBe(false);
        expect(anyStale([])).toBe(false);
    });

    // tableRef: api-endpoint-behaviour #H10
    it("words the tooltip with the content change date", () => {
        expect(staleTooltip("2026-07-18T12:00:00Z"))
            .toBe("No updates from the list's maintainer since Jul 18, 2026. The list is still active and keeps blocking.");
        // The date is content_changed_at's own (UTC) calendar day, whatever the viewer's time zone.
        expect(staleTooltip("2026-07-18T00:30:00Z")).toContain("since Jul 18, 2026.");
        expect(staleTooltip("2026-07-18T23:30:00Z")).toContain("since Jul 18, 2026.");
        expect(staleTooltip(undefined))
            .toBe("No recent updates from the list's maintainer. The list is still active and keeps blocking.");
    });

    // tableRef: api-endpoint-behaviour #H10
    it("words a group's tooltip for the whole category or group", () => {
        expect(staleTooltip("2026-07-18T12:00:00Z", "category"))
            .toBe("No list in this category has been updated since Jul 18, 2026. The category is still active and keeps blocking the domains it already contains.");
        expect(staleTooltip(undefined, "category"))
            .toBe("No list in this category has been updated recently. The category is still active and keeps blocking the domains it already contains.");
        expect(staleTooltip("2026-07-18T12:00:00Z", "group"))
            .toBe("No list in this group has been updated since Jul 18, 2026. The group is still active and keeps blocking the domains it already contains.");
        // A malformed date falls back to the undated wording rather than failing the render.
        expect(staleTooltip("not-a-date", "category")).toBe(staleTooltip(undefined, "category"));
        expect(staleTooltip("not-a-date")).toBe(staleTooltip(undefined));
        expect(staleTooltip(undefined, "group"))
            .toBe("No list in this group has been updated recently. The group is still active and keeps blocking the domains it already contains.");
    });
});

describe("description layout", () => {
    // tableRef: api-endpoint-behaviour #H9
    it("keeps three lines on fresh cards", () => {
        expect(descriptionLayout(false).box).toBe("h-[72px]");
        expect(blocklistDescriptionLayout(false).box).toBe("h-[72px]");
    });

    // tableRef: api-endpoint-behaviour #H9
    it("gives a stale group card's line to the badge row, and one more when its title wraps", () => {
        expect(descriptionLayout(true).box).toBe("h-[50px]");
        expect(descriptionLayout(true, true).box).toBe("h-[28px]");
    });

    // tableRef: api-endpoint-behaviour #H9
    it("shortens a stale list card only at lg, where the badge gets its own line", () => {
        const layout = blocklistDescriptionLayout(true);
        expect(layout.box).toBe("h-[72px] lg:h-[50px]");
        expect(layout.clamp).toBe("[-webkit-line-clamp:3] lg:[-webkit-line-clamp:2]");
    });
});

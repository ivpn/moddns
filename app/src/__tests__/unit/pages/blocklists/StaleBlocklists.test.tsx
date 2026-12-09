import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { ModelBlocklist } from "@/api/client/api";
import { useAppStore } from "@/store/general";
import StaleBlocklistsBanner from "@/components/StaleBlocklistsBanner";
import BlocklistCard from "@/pages/blocklists/BlocklistCard";
import CategoryCard from "@/pages/blocklists/CategoryCard";

const stale = { blocklist_id: "a", name: "A", stale: true, content_changed_at: "2026-07-18T12:00:00Z" } as ModelBlocklist;
const fresh = { blocklist_id: "b", name: "B", stale: false } as ModelBlocklist;

const persisted = () =>
    JSON.parse(localStorage.getItem("moddns-storage") ?? "{}")?.state?.staleBlocklistsBannerDismissed;

function renderBanner(blocklists: ModelBlocklist[]) {
    return render(<MemoryRouter><StaleBlocklistsBanner blocklists={blocklists} /></MemoryRouter>);
}

// tableRef: api-endpoint-behaviour #H11
describe("StaleBlocklistsBanner", () => {
    beforeEach(() => {
        localStorage.clear();
        useAppStore.setState({ staleBlocklistsBannerDismissed: false });
    });

    it("shows while at least one list is stale and links to the FAQ item", () => {
        renderBanner([fresh, stale]);
        const banner = screen.getByTestId("stale-blocklists-banner");
        expect(banner).toHaveTextContent("About blocklist updates");
        expect(banner).toHaveTextContent(
            "Some blocklists haven't been updated by their maintainers for a while and are marked Stale. They stay active and keep blocking, so you don't need to change anything.",
        );
        expect(screen.getByRole("link", { name: "Learn more" })).toHaveAttribute("href", "/faq#stale-blocklists");
    });

    it("stays hidden when every list is fresh", () => {
        renderBanner([fresh]);
        expect(screen.queryByTestId("stale-blocklists-banner")).toBeNull();
    });

    it("closes for good and persists the dismissal in moddns-storage", () => {
        const { unmount } = renderBanner([stale]);
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(screen.queryByTestId("stale-blocklists-banner")).toBeNull();
        expect(persisted()).toBe(true);
        unmount();
        renderBanner([stale]);
        expect(screen.queryByTestId("stale-blocklists-banner")).toBeNull();
    });

    it("keeps the dismissal across logout", () => {
        useAppStore.getState().setStaleBlocklistsBannerDismissed(true);
        useAppStore.getState().resetAccountState();
        expect(useAppStore.getState().staleBlocklistsBannerDismissed).toBe(true);
    });
});

// tableRef: api-endpoint-behaviour #H10
describe("Stale badge on cards", () => {
    const cardProps = { title: "List", description: "Desc", entries: 10, updated: "4 months ago" };

    it("renders on a stale blocklist card with the dated tooltip as its name", () => {
        render(<BlocklistCard {...cardProps} staleSince="2026-07-18T12:00:00Z" stale />);
        const badge = screen.getByTestId("stale-badge");
        expect(badge).toHaveTextContent("Stale");
        expect(badge).toHaveAccessibleName(
            "Stale. No updates from the list's maintainer since Jul 18, 2026. The list is still active and keeps blocking.",
        );
        badge.focus();
        expect(badge).toHaveFocus();
    });

    it("is absent on a fresh card", () => {
        render(<BlocklistCard {...cardProps} />);
        expect(screen.queryByTestId("stale-badge")).toBeNull();
    });

    it("renders on a group card only when told the group is stale", () => {
        const groupProps = {
            label: "Group", description: "Desc", totalLists: 2, enabledLists: 0, totalEntries: "10",
            lastUpdated: "4 months ago", onToggle: () => {}, toggleDisabled: false, expanded: false, onExpandToggle: () => {},
        };
        const { rerender } = render(<CategoryCard {...groupProps} />);
        expect(screen.queryByTestId("stale-badge")).toBeNull();
        rerender(<CategoryCard {...groupProps} stale staleSince="2026-07-18T12:00:00Z" />);
        expect(screen.getByTestId("stale-badge")).toBeInTheDocument();
    });

    // tableRef: api-endpoint-behaviour #H10
    it("words a category card's tooltip for the whole category", () => {
        const groupProps = {
            label: "Gambling", description: "Desc", totalLists: 2, enabledLists: 0, totalEntries: "10",
            lastUpdated: "4 months ago", onToggle: () => {}, toggleDisabled: false, expanded: false, onExpandToggle: () => {},
        };
        const { rerender } = render(<CategoryCard {...groupProps} stale staleSince="2026-07-18T12:00:00Z" staleScope="category" />);
        expect(screen.getByTestId("stale-badge")).toHaveAccessibleName(
            "Stale. No list in this category has been updated since Jul 18, 2026. The category is still active and keeps blocking the domains it already contains.",
        );
        rerender(<CategoryCard {...groupProps} stale staleSince="2026-07-18T12:00:00Z" />);
        expect(screen.getByTestId("stale-badge")).toHaveAccessibleName(
            "Stale. No list in this group has been updated since Jul 18, 2026. The group is still active and keeps blocking the domains it already contains.",
        );
    });
});

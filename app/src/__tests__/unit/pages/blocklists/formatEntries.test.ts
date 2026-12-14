import { describe, it, expect } from "vitest";
import { formatEntries } from "@/pages/blocklists/formatEntries";

describe("formatEntries", () => {
    // tableRef: api-endpoint-behaviour #H9
    it.each([
        [0, "0"],
        [999, "999"],
        [1_000, "1K"],
        [412_345, "412K"],
        [999_499, "999K"],
        [999_500, "1.0M"],
        [999_999, "1.0M"],
        [1_250_000, "1.3M"],
    ])("formats %i as %s", (n, expected) => {
        expect(formatEntries(n)).toBe(expected);
    });
});

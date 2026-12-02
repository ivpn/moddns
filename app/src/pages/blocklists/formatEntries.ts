export function formatEntries(n: number): string {
    // 999,500 and up would round to "1000K".
    if (n >= 999_500) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
    return String(n);
}

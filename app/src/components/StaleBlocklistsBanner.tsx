import { Link } from "react-router-dom";
import { Info, X } from "lucide-react";
import type { ModelBlocklist } from "@/api/client/api";
import { useAppStore } from "@/store/general";
import { STALE_FAQ_ID, anyStale } from "@/pages/blocklists/staleness";

const COPY = {
    title: "About blocklist updates",
    body: "Some blocklists haven't been updated by their maintainers for a while and are marked Stale. They stay active and keep blocking, so you don't need to change anything.",
    link: "Learn more",
};

/** Same notice for every user while at least one list in the catalog is stale. */
export default function StaleBlocklistsBanner({ blocklists }: { blocklists: ModelBlocklist[] }) {
    const dismissed = useAppStore(s => s.staleBlocklistsBannerDismissed);
    const setDismissed = useAppStore(s => s.setStaleBlocklistsBannerDismissed);

    if (dismissed || !anyStale(blocklists)) return null;

    return (
        <div
            data-testid="stale-blocklists-banner"
            className="flex items-start gap-3 w-full rounded-lg border border-[var(--tailwind-colors-slate-light-300)] dark:border-[var(--tailwind-colors-slate-600)] px-4 py-3"
        >
            <Info className="w-5 h-5 mt-0.5 text-[var(--tailwind-colors-rdns-500)] flex-shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
                <p className="font-['Figtree',Helvetica] font-semibold text-[var(--tailwind-colors-slate-50)] text-sm leading-5">
                    {COPY.title}
                </p>
                <p className="font-['Figtree',Helvetica] text-[var(--tailwind-colors-slate-300)] text-sm leading-5 mt-0.5">
                    {COPY.body}{" "}
                    <Link to={`/faq#${STALE_FAQ_ID}`} className="font-semibold !underline !text-[var(--tailwind-colors-rdns-600)] hover:!text-[var(--tailwind-colors-rdns-700)]">
                        {COPY.link}
                    </Link>
                </p>
            </div>
            <button
                type="button"
                aria-label="Close"
                onClick={() => setDismissed(true)}
                className="flex-shrink-0 -mr-2 -my-1.5 flex h-8 w-8 items-center justify-center rounded-md text-[var(--tailwind-colors-slate-300)] hover:bg-[var(--tailwind-colors-slate-700)] hover:text-[var(--tailwind-colors-slate-50)] cursor-pointer"
            >
                <X className="w-4 h-4" aria-hidden="true" />
            </button>
        </div>
    );
}

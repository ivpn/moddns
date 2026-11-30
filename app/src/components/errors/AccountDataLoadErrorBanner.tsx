import { AlertTriangle } from "lucide-react";
import { useRevalidator } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAppStore } from "@/store/general";

// Shown when the account or the profile list failed to load and none is held, so the
// failure does not read as an empty account.
export default function AccountDataLoadErrorBanner() {
    const profilesMissing = useAppStore((s) => s.profilesLoadFailed && s.profiles.length === 0);
    const accountMissing = useAppStore((s) => s.accountLoadFailed && s.account === null);
    const revalidator = useRevalidator();

    if (!profilesMissing && !accountMissing) return null;

    const message = profilesMissing ? "We couldn't load your profiles." : "We couldn't load your account details.";
    const retrying = revalidator.state === "loading";

    return (
        <div
            role="alert"
            data-testid="account-data-load-error"
            className="flex items-center gap-3 w-full rounded-lg border border-[var(--tailwind-colors-red-400)] px-4 py-3 mb-3 bg-[var(--shadcn-ui-app-background)]"
        >
            <div className="flex items-center gap-3 flex-1 min-w-0">
                <AlertTriangle aria-hidden="true" className="w-5 h-5 text-[var(--tailwind-colors-red-400)] flex-shrink-0" />
                <p className="font-semibold text-[var(--tailwind-colors-slate-50)] text-sm leading-5">
                    {message}
                </p>
            </div>
            <Button
                variant="outline"
                size="sm"
                className="flex-shrink-0"
                disabled={retrying}
                onClick={() => { void revalidator.revalidate(); }}
            >
                {retrying ? "Retrying..." : "Retry"}
            </Button>
        </div>
    );
}

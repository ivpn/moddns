import { useRevalidator } from "react-router-dom";
import LoadErrorNotice from "@/components/errors/LoadErrorNotice";
import { useAppStore } from "@/store/general";

// Shown when the account or the profile list failed to load and none is held, so the
// failure does not read as an empty account.
export default function AccountDataLoadErrorBanner() {
    const profilesMissing = useAppStore((s) => s.profilesLoadFailed && s.profiles.length === 0);
    const accountMissing = useAppStore((s) => s.accountLoadFailed && s.account === null);
    const requestRetry = useAppStore((s) => s.requestRetry);
    const revalidator = useRevalidator();

    if (!profilesMissing && !accountMissing) return null;

    return (
        <LoadErrorNotice
            data-testid="account-data-load-error"
            className="mb-3"
            message={profilesMissing ? "We couldn't load your profiles." : "We couldn't load your account details."}
            retrying={revalidator.state === "loading"}
            onRetry={() => {
                requestRetry();
                void revalidator.revalidate();
            }}
        />
    );
}

import { useEffect, useRef } from "react";
import { useAppStore } from "@/store/general";

// Runs `reload` when the page's Retry is pressed while this part of the page has a failed load.
export function useReloadOnRetry(failed: boolean, reload: () => void) {
    const retryRequests = useAppStore((s) => s.retryRequests);
    const seen = useRef(retryRequests);

    useEffect(() => {
        if (retryRequests === seen.current) return;
        seen.current = retryRequests;
        if (failed) reload();
    }, [retryRequests, failed, reload]);
}

import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface LoadErrorNoticeProps {
    message: string;
    onRetry: () => void;
    retrying?: boolean;
    // "alert" for a page-level failure; a card in place of its data uses "status".
    role?: "alert" | "status";
    className?: string;
    "data-testid"?: string;
}

// A failed load, said in place of the data, with a Retry.
export default function LoadErrorNotice({ message, onRetry, retrying = false, role = "alert", className, "data-testid": testId }: LoadErrorNoticeProps) {
    return (
        <div
            role={role}
            data-testid={testId}
            className={cn(
                "flex items-center gap-3 w-full rounded-lg border border-[var(--tailwind-colors-red-400)] px-4 py-3 bg-[var(--shadcn-ui-app-background)]",
                className,
            )}
        >
            <div className="flex items-center gap-3 flex-1 min-w-0">
                <AlertTriangle aria-hidden="true" className="w-5 h-5 text-[var(--tailwind-colors-red-400)] flex-shrink-0" />
                <p className="font-semibold text-[var(--tailwind-colors-slate-50)] text-sm leading-5">
                    {message}
                </p>
            </div>
            <Button variant="outline" size="sm" className="flex-shrink-0" disabled={retrying} onClick={onRetry}>
                {retrying ? "Retrying..." : "Retry"}
            </Button>
        </div>
    );
}

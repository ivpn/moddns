import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

const CARD = "w-full bg-transparent dark:bg-[var(--variable-collection-surface)] border border-[var(--tailwind-colors-slate-light-300)] dark:border-transparent";

function InfoCardSkeleton({ rows }: { rows: number }) {
    return (
        <Card className={CARD}>
            <CardContent className="flex flex-col gap-6">
                <Skeleton className="h-6 w-40" />
                <div className="flex flex-col gap-3 min-h-[9.75rem] sm:min-h-[5.25rem]">
                    {Array.from({ length: rows }).map((_, i) => (
                        <div key={i} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-3">
                            <Skeleton className="h-5 w-24" />
                            <Skeleton className="h-5 w-32" />
                        </div>
                    ))}
                </div>
            </CardContent>
        </Card>
    );
}

// Placeholder for the account preferences page while its first data load is in progress; same layout as the page.
export default function AccountPreferencesSkeleton() {
    return (
        <section
            role="status"
            aria-busy="true"
            data-testid="page-loading-skeleton"
            className="flex flex-col w-full gap-10 p-4 sm:p-8 overflow-x-hidden"
        >
            <span className="sr-only">Loading</span>
            <div aria-hidden />
            <div aria-hidden className="flex flex-col gap-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 w-full items-start">
                    <InfoCardSkeleton rows={2} />
                    <InfoCardSkeleton rows={3} />
                </div>
                <Card className={CARD}>
                    <CardContent className="flex flex-col gap-6">
                        <Skeleton className="h-4 w-24" />
                        {[0, 1, 2, 3].map((i) => (
                            <div key={i} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4">
                                <div className="flex flex-col gap-2 min-w-0 flex-1">
                                    <Skeleton className="h-4 w-28" />
                                    <Skeleton className="h-5 w-full max-w-md" />
                                </div>
                                <Skeleton className="h-11 lg:h-9 w-full sm:w-32 rounded-md" />
                            </div>
                        ))}
                    </CardContent>
                </Card>
            </div>
        </section>
    );
}

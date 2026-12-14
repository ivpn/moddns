import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

// Placeholder for a signed-in page while its first data load is in progress.
export default function PageLoadingSkeleton() {
    return (
        <section
            role="status"
            aria-busy="true"
            data-testid="page-loading-skeleton"
            className="flex flex-col w-full gap-6 p-4 sm:p-8"
        >
            <span className="sr-only">Loading</span>
            {[0, 1].map((i) => (
                <Card
                    key={i}
                    aria-hidden
                    className="w-full bg-transparent dark:bg-[var(--variable-collection-surface)] border border-[var(--tailwind-colors-slate-light-300)] dark:border-transparent"
                >
                    <CardContent className="flex flex-col gap-4">
                        <Skeleton className="h-5 w-40" />
                        <Skeleton className="h-4 w-full" />
                        <Skeleton className="h-4 w-3/4" />
                    </CardContent>
                </Card>
            ))}
        </section>
    );
}

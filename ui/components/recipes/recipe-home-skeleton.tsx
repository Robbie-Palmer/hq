import { Skeleton } from "@hq/ui/skeleton";
import { CardGridSkeleton } from "@/components/ui/card-grid-skeleton";

export function RecipeHomeSkeleton() {
  return (
    <div className="container mx-auto w-full max-w-7xl px-4 pt-5 pb-10 md:pt-7 md:pb-14">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4 md:mb-8">
        <div className="w-full sm:w-auto">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="mt-2 h-[0.95em] w-64 max-w-full text-5xl sm:w-80 sm:text-6xl lg:w-96 lg:text-7xl" />
          <Skeleton className="rt-body mt-3 h-[1lh] w-52 max-w-full text-base sm:text-lg" />
        </div>
        <Skeleton className="h-9 w-28 rounded-full" />
      </div>
      <CardGridSkeleton variant="filters" />
      <output aria-label="Loading recipes" className="sr-only">
        Loading recipes…
      </output>
    </div>
  );
}

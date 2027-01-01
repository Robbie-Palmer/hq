"use client";

import { Skeleton } from "@hq/ui/skeleton";
import { usePathname } from "next/navigation";
import { RecipeMobileNav } from "@/components/recipes/recipe-mobile-nav";
import { RecipeNavTabs } from "@/components/recipes/recipe-nav-tabs";
import { RecipeSectionLink } from "@/components/recipes/recipe-section-link";
import { useSelectedRecipeCount } from "@/hooks/use-shopping-list";
import { authClient } from "@/lib/auth-client";

const publicTabs = [
  { href: "/recipes/discover", label: "Discover", match: "/recipes/discover" },
  { href: "/recipes/cooks", label: "Cooks", match: "/recipes/cooks" },
  { href: "/recipes#how-it-works", label: "How it works", match: null },
] as const;

export function RecipeSiteNav() {
  const pathname = usePathname();
  const { data: session, isPending } = authClient.useSession();

  if (isPending) {
    return (
      <>
        <div className="order-2 hidden min-w-0 flex-1 items-center gap-4 overflow-hidden md:flex">
          <Skeleton className="h-6 w-20" />
          <Skeleton className="h-6 w-16" />
          <Skeleton className="h-6 w-24" />
        </div>
        <output aria-label="Loading recipe navigation" className="sr-only">
          Loading recipe navigation…
        </output>
      </>
    );
  }

  if (session) return <RecipeNavTabs />;

  return (
    <nav
      aria-label="Recipe sections"
      className="order-3 flex w-full min-w-0 items-center gap-3 overflow-x-auto sm:order-2 sm:flex-1 pb-1 sm:gap-4"
    >
      {publicTabs.map((tab) => (
        <RecipeSectionLink
          key={tab.label}
          href={tab.href}
          className="rt-tab whitespace-nowrap text-base lg:text-lg"
          data-active={
            tab.match && pathname?.startsWith(tab.match) ? true : undefined
          }
        >
          {tab.label}
        </RecipeSectionLink>
      ))}
    </nav>
  );
}

export function RecipeMobileSiteNav() {
  const pathname = usePathname();
  const count = useSelectedRecipeCount();
  const { data: session, isPending } = authClient.useSession();

  if (isPending || !session) return null;

  return <RecipeMobileNav count={count} pathname={pathname} />;
}

"use client";

import { useQuery } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { RecipeSectionLink } from "@/components/recipes/recipe-section-link";
import { getUnreadNotificationCount } from "@/lib/api/notifications";
import { authClient } from "@/lib/auth-client";
import { recipeBootstrapQuery } from "@/lib/query/recipe-queries";
import { recipeQueryKeys } from "@/lib/query/recipe-query-keys";

const NOTIFICATION_REFRESH_INTERVAL_MS = 60_000;

export function NotificationBell() {
  const { data: session } = authClient.useSession();
  const sessionUserId = session?.user.id;
  const bootstrap = useQuery({
    ...recipeBootstrapQuery(sessionUserId ?? "pending"),
    enabled: Boolean(sessionUserId),
  });
  const unread = useQuery({
    queryKey: recipeQueryKeys.unreadCount(sessionUserId ?? "pending"),
    queryFn: ({ signal }) => getUnreadNotificationCount(signal),
    enabled:
      Boolean(sessionUserId) &&
      (bootstrap.data !== undefined || bootstrap.isError),
    initialData: bootstrap.data?.unreadNotificationCount,
    initialDataUpdatedAt: bootstrap.dataUpdatedAt,
    staleTime: NOTIFICATION_REFRESH_INTERVAL_MS,
    refetchInterval: NOTIFICATION_REFRESH_INTERVAL_MS,
  });
  const count = unread.data ?? bootstrap.data?.unreadNotificationCount ?? 0;

  if (!session) return null;
  return (
    <RecipeSectionLink
      href="/recipes/notifications"
      aria-label={count ? `Notifications, ${count} unread` : "Notifications"}
      className="relative inline-flex size-9 items-center justify-center rounded-full text-[var(--ink-2)] transition-colors hover:bg-[var(--paper-warm)] hover:text-[var(--ink)]"
    >
      <Bell className="size-5" />
      {count > 0 && (
        <span className="absolute -right-0.5 -top-0.5 flex min-w-4.5 h-4.5 items-center justify-center rounded-full bg-[var(--terracotta)] px-1 text-[0.625rem] font-bold leading-none text-white">
          {count > 9 ? "9+" : count}
        </span>
      )}
    </RecipeSectionLink>
  );
}

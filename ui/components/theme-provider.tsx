"use client";

import { ThemeProvider as AppThemeProvider } from "@hq/ui/theme-provider";
import { usePathname } from "next/navigation";
import type * as React from "react";

export function ThemeProvider({
  children,
  ...props
}: React.ComponentProps<typeof AppThemeProvider>) {
  const pathname = usePathname();
  const isWeddingPlanner =
    pathname === "/wedding-planner" || pathname.startsWith("/wedding-planner/");

  return (
    <AppThemeProvider
      {...props}
      forcedTheme={isWeddingPlanner ? "light" : props.forcedTheme}
    >
      {children}
    </AppThemeProvider>
  );
}

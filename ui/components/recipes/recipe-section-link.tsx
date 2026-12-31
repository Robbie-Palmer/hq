"use client";

import Link from "next/link";
import type { ComponentProps } from "react";

export function RecipeSectionLink({
  href,
  children,
  ...props
}: Omit<ComponentProps<typeof Link>, "href" | "onNavigate"> & {
  href: string;
}) {
  return (
    <Link
      {...props}
      href={href}
      prefetch={true}
      onNavigate={(event) => {
        // The service worker serves cached documents for offline navigations.
        if (!navigator.onLine) {
          event.preventDefault();
          window.location.assign(href);
        }
      }}
    >
      {children}
    </Link>
  );
}

"use client";

import { Button } from "@hq/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@hq/ui/sheet";
import { Menu } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useNavbarActions } from "@/contexts/navbar-actions-context";
import type { TechnologyBadgeView } from "@/lib/domain/technology/technologyViews";
import { TechNavContent } from "./tech-nav-content";

interface TechMobileNavProps {
  technologies: TechnologyBadgeView[];
}

export function TechMobileNav({ technologies }: TechMobileNavProps) {
  const [open, setOpen] = useState(false);
  const { setHasActions } = useNavbarActions();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    setHasActions(true);
    return () => setHasActions(false);
  }, [setHasActions]);

  if (!mounted) return null;
  const navbarActions = document.getElementById("navbar-actions");
  if (!navbarActions) return null;

  return createPortal(
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          className="lg:hidden h-8 w-8 min-[380px]:w-auto min-[380px]:px-3 min-[380px]:gap-2"
        >
          <Menu className="h-4 w-4" />
          <span className="hidden min-[380px]:inline">Tech</span>
          <span className="sr-only min-[380px]:hidden">Technologies Menu</span>
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-[300px] sm:w-[350px] pr-0">
        <div className="sr-only">
          <SheetTitle>Technology Navigation Menu</SheetTitle>
        </div>
        <TechNavContent
          technologies={technologies}
          className="h-full pt-6 pr-6"
          onLinkClick={() => setOpen(false)}
        />
      </SheetContent>
    </Sheet>,
    navbarActions,
  );
}

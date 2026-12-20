"use client";

import { type ComponentType, type ReactNode, useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type View = {
  id: string;
  label: string;
  content: ReactNode | ComponentType<{ active: boolean }>;
};

// Delay expensive charts until first use, then keep drafts alive across switches.
function ViewPanel({
  view,
  active,
}: Readonly<{ view: View; active: boolean }>) {
  const [opened, setOpened] = useState(active);
  useEffect(() => {
    if (active) setOpened(true);
  }, [active]);
  return (
    <TabsContent
      forceMount
      hidden={!active}
      value={view.id}
      className="min-w-0 space-y-5 data-[state=inactive]:hidden"
    >
      {(active || opened) &&
        (typeof view.content === "function" ? (
          <view.content active={active} />
        ) : (
          view.content
        ))}
    </TabsContent>
  );
}

export function WorkspaceViews({
  label,
  views,
}: Readonly<{
  label: string;
  views: [View, ...View[]];
}>) {
  const [fragment, setFragment] = useState("");
  const active = views.find((v) => v.id === fragment) ?? views[0];
  useEffect(() => {
    const followLink = () => setFragment(window.location.hash.slice(1));
    followLink();
    window.addEventListener("hashchange", followLink);
    return () => window.removeEventListener("hashchange", followLink);
  }, []);
  return (
    <Tabs
      value={active.id}
      onValueChange={(id) => {
        window.history.replaceState(window.history.state, "", `#${id}`);
        setFragment(id);
      }}
      className="min-w-0 space-y-4"
    >
      <TabsList
        aria-label={label}
        className="h-auto max-w-full flex-wrap justify-start"
      >
        {views.map((v) => (
          <TabsTrigger
            key={v.id}
            value={v.id}
            className="min-h-10 grow px-2.5 sm:min-h-8 sm:px-3"
          >
            {v.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {views.map((view) => (
        <ViewPanel key={view.id} view={view} active={active === view} />
      ))}
    </Tabs>
  );
}

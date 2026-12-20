"use client";

import { DataControls } from "./data-controls";
import { ProfileAges } from "./profile-ages";

export function SettingsRoute() {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="mb-2 text-3xl font-bold sm:text-4xl">Settings</h1>
        <p className="text-lg text-muted-foreground">
          Manage household assumptions and locally stored data.
        </p>
      </div>
      <ProfileAges />
      <DataControls mode="settings" />
    </div>
  );
}

"use client";

import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { CashAccountProfiles } from "./cash-account-profiles";
import { DataControls } from "./data-controls";
import { ProfileAges } from "./profile-ages";
import { StatePensionProfile } from "./state-pension-profile";

const select = selectAssetTrackerFields(
  "household",
  "localDatasetId",
  "setStatePension",
  "pensionEvidence",
);

function StatePensionProfiles() {
  const { household, localDatasetId, setStatePension, pensionEvidence } =
    useAssetTracker(select);
  const evidence = pensionEvidence();
  return (
    <section
      id="state-pensions"
      className="scroll-mt-16 space-y-3 rounded-lg border p-4 text-sm"
    >
      <h2 className="font-semibold">UK State Pension</h2>
      <p className="text-muted-foreground">
        <a
          className="underline"
          href="https://www.gov.uk/check-state-pension"
          target="_blank"
          rel="noreferrer"
        >
          Check your State Pension forecast
        </a>{" "}
        and record your annual amount after estimated tax in today’s pounds. You
        can also save qualifying years from your National Insurance (NI) record.
        The State Pension stress test in Financial independence uses these
        details. Your income and retirement projection stay unchanged.
      </p>
      <p className="text-muted-foreground">
        Saving your first forecast upgrades the whole workspace. Older versions
        of Asset Tracker cannot open it. Keep any backups you made with an older
        version.
      </p>
      {household.members.map((person) => (
        <StatePensionProfile
          key={JSON.stringify([localDatasetId, person.id])}
          person={person}
          evidence={evidence.find((entry) => entry.memberId === person.id)}
          save={(forecast) =>
            setStatePension({
              memberId: person.id,
              previous: person.statePension ?? null,
              forecast,
              localDatasetId,
            })
          }
        />
      ))}
    </section>
  );
}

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
      <CashAccountProfiles />
      <StatePensionProfiles />
      <DataControls mode="settings" />
    </div>
  );
}

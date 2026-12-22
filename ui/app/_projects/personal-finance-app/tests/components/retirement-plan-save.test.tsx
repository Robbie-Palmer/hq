import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalAssetTrackerApi } from "../../api/assettracker";
import {
  AssetTrackerProvider,
  useAssetTracker,
} from "../../components/asset-tracker-provider";
import { RetirementStressPlanner } from "../../components/retirement-stress-planner";
import { initialDraft } from "../../components/retirement-stress-planner-model";
import { createAssetTrackerBackup } from "../../domain/assetTrackerBackup";
import { retirementDefaults } from "../../domain/retirementDefaults";
import { householdPlan } from "../fixtures/retirementPlan";

function LoadedPlanner() {
  const ready = useAssetTracker(
    (tracker) => tracker.localDataStatus === "ready",
  );
  return ready ? <RetirementStressPlanner /> : null;
}

async function openPlanner() {
  const view = render(
    <AssetTrackerProvider>
      <LoadedPlanner />
    </AssetTrackerProvider>,
  );
  await screen.findByLabelText("Annual household spending");
  return view;
}

function spending() {
  return screen.getByLabelText("Annual household spending");
}

function save() {
  fireEvent.click(screen.getByRole("button", { name: "Save household plan" }));
}

function edit(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

function enableLocks() {
  vi.stubGlobal("navigator", {
    locks: {
      request: (_name: string, callback: () => unknown) =>
        Promise.resolve().then(callback),
    },
  });
}

const api = createLocalAssetTrackerApi(window.localStorage);
const savedMessage = /This plan is saved/;
const override = /Pension access date override/;

describe("household retirement plan", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    enableLocks();
    await api.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("backs up only saved assumptions and restores them ahead of browser edits", async () => {
    const view = await openPlanner();
    edit(spending(), "28000");
    edit(screen.getByLabelText(override), "2049-04-11");
    save();
    expect(await screen.findByText(savedMessage)).toHaveRole("status");
    const saved = (await api.load()).data;
    expect(saved.retirementDraft).toMatchObject({
      annualSpending: 28000,
      pensionAccessOverride: "2049-04-11",
    });
    expect(saved.retirementDraft?.pensionAccessDate).toBeUndefined();
    edit(spending(), "31000");
    view.unmount();
    const reopened = await openPlanner();
    await waitFor(() => expect(spending()).toHaveValue(31000));
    fireEvent.click(
      screen.getByRole("button", { name: "Revert to saved plan" }),
    );
    expect(spending()).toHaveValue(28000);
    edit(spending(), "37000");
    reopened.unmount();
    const backup = createAssetTrackerBackup((await api.load()).data);
    await api.restoreBackup(backup);
    await openPlanner();
    expect(spending()).toHaveValue(28000);
    expect(screen.getByLabelText(override)).toHaveValue("2049-04-11");
    edit(screen.getByLabelText(override), "");
    save();
    await screen.findByText(savedMessage);
    expect(
      (await api.load()).data.retirementDraft?.pensionAccessOverride,
    ).toBeUndefined();
  });

  it("requires an explicit choice to recover unscoped edits and blocks invalid dates", async () => {
    window.localStorage.setItem(
      'assettracker:retirement-stress-planner:v5:["household",null,"GBP"]',
      JSON.stringify(initialDraft(retirementDefaults("2026-01-01", 12345, []))),
    );
    await openPlanner();
    expect(spending()).toHaveValue(0);
    fireEvent.click(
      await screen.findByRole("button", { name: "Load earlier browser edits" }),
    );
    expect(spending()).toHaveValue(12345);
    edit(screen.getByLabelText("Planned retirement date"), "");
    expect(screen.getByText(/Check the dates and assumptions/)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Save household plan" }),
    ).toBeDisabled();
  });

  it("keeps member edits out of backups and names the plan a currency switch will replace", async () => {
    const { localDatasetId } = (await api.load()).data;
    await api.saveRetirementDraft({
      plan: householdPlan(),
      previous: undefined,
      localDatasetId,
    });
    await api.setActiveHouseholdScope({ kind: "member", memberId: "primary" });
    const member = await openPlanner();
    expect(screen.getByText(/Member edits stay/)).toBeVisible();
    expect(spending()).toHaveValue(0);
    edit(spending(), "11111");
    expect(
      screen.queryByRole("button", { name: "Save household plan" }),
    ).toBeNull();
    member.unmount();
    await api.setActiveHouseholdScope({ kind: "household" });
    await api.setBaseCurrency({ currency: "USD" });
    await openPlanner();
    expect(spending()).toHaveValue(0);
    edit(spending(), "12300");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace GBP plan with USD plan" }),
    );
    await screen.findByText(savedMessage);
    expect((await api.load()).data.retirementDraft).toMatchObject({
      currency: "USD",
      annualSpending: 12300,
    });
  });

  it("keeps edits on lock failure and refuses to overwrite a newer plan from another tab", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await openPlanner();
    edit(spending(), "29000");
    vi.stubGlobal("navigator", {});
    save();
    await screen.findByText(/Check browser storage and Web Locks/);
    expect(spending()).toHaveValue(29000);
    enableLocks();
    const { localDatasetId } = (await api.load()).data;
    await api.saveRetirementDraft({
      plan: householdPlan(),
      previous: undefined,
      localDatasetId,
    });
    save();
    await screen.findByText(/Reload before saving/);
    expect((await api.load()).data.retirementDraft).toEqual(householdPlan());
  });
});

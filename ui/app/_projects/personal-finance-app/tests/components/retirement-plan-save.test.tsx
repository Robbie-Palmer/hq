import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
  const download = useAssetTracker((t) => t.downloadBackup);
  const setRate = useAssetTracker((tracker) => tracker.setWithdrawalRate);
  const ready = useAssetTracker(
    (tracker) => tracker.localDataStatus === "ready",
  );
  return ready ? (
    <>
      <button type="button" onClick={() => void setRate(0.035)}>
        Change withdrawal rate
      </button>
      <button type="button" onClick={() => void download()}>
        Download backup
      </button>
      <RetirementStressPlanner />
    </>
  ) : null;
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
const conflictMessage = /saved plan changed since/;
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

  it("keeps the original plan behind edits when another action refreshes the workspace", async () => {
    const { localDatasetId } = (await api.load()).data;
    const original = await api.saveRetirementDraft({
      plan: householdPlan(),
      previous: undefined,
      localDatasetId,
    });
    const view = await openPlanner();
    edit(spending(), "29000");
    const newer = { ...householdPlan(), annualSpending: 42000 };
    await api.saveRetirementDraft({
      plan: newer,
      previous: original.retirementDraft,
      localDatasetId,
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Change withdrawal rate" }),
      );
    });
    expect((await api.load()).data.settings.withdrawalRate).toBe(0.035);
    edit(spending(), "30000");
    await act(async () => save());
    expect((await api.load()).data.retirementDraft?.annualSpending).toBe(42000);
    expect(spending()).toHaveValue(30000);
    view.unmount();
    await openPlanner();
    expect(await screen.findByText(conflictMessage)).toBeVisible();
    expect(spending()).toHaveValue(30000);
    expect(
      screen.getByRole("button", { name: "Save household plan" }),
    ).toBeDisabled();
    fireEvent.click(
      screen.getByRole("button", { name: "Revert to saved plan" }),
    );
    expect(spending()).toHaveValue(42000);
    edit(spending(), "43000");
    save();
    await screen.findByText(savedMessage);
    expect((await api.load()).data.retirementDraft?.annualSpending).toBe(43000);
  });

  it("preserves edits made while a save waits for the browser lock", async () => {
    await openPlanner();
    const gate = Promise.withResolvers<void>();
    vi.stubGlobal("navigator", {
      locks: {
        request: (_name: string, callback: () => unknown) =>
          gate.promise.then(callback),
      },
    });
    edit(spending(), "21000");
    save();
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    edit(spending(), "22000");
    await act(async () => gate.resolve());
    expect((await api.load()).data.retirementDraft?.annualSpending).toBe(21000);
    expect(spending()).toHaveValue(22000);
    save();
    await screen.findByText(savedMessage);
    expect((await api.load()).data.retirementDraft?.annualSpending).toBe(22000);
  });

  it("protects edits started without a saved plan when another currency is saved", async () => {
    const { localDatasetId } = (await api.load()).data;
    const view = await openPlanner();
    edit(spending(), "27000");
    view.unmount();
    await api.setBaseCurrency({ currency: "USD" });
    await api.saveRetirementDraft({
      previous: undefined,
      localDatasetId,
      plan: { ...householdPlan(), currency: "USD" },
    });
    await api.setBaseCurrency({ currency: "GBP" });
    await openPlanner();
    expect(await screen.findByText(conflictMessage)).toBeVisible();
    expect(spending()).toHaveValue(27000);
    const replace = screen.getByRole("button", {
      name: "Replace USD plan with GBP plan",
    });
    expect(replace).toBeDisabled();
    const key = `assettracker:retirement-stress-planner:v5:["household",null,"GBP"]:${localDatasetId}`;
    const newer = JSON.stringify(
      initialDraft(retirementDefaults("2026-01-01", 46000, [])),
    );
    window.localStorage.setItem(key, newer);
    fireEvent.click(
      screen.getByRole("button", { name: "Discard outdated edits" }),
    );
    expect(spending()).toHaveValue(0);
    expect(replace).toBeEnabled();
    expect(window.localStorage.getItem(key)).toBe(newer);
    expect((await api.load()).data.retirementDraft?.currency).toBe("USD");
  });

  it("requires a property before saving an equity release and allows retaining the home", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await openPlanner();
    const strategy = screen.getByLabelText("Housing strategy");
    edit(strategy, "release-equity");
    save();
    await screen.findByText(/Choose a property in the plan currency/);
    expect((await api.load()).data.retirementDraft).toBeUndefined();
    edit(strategy, "retain-home");
    save();
    await screen.findByText(savedMessage);
    expect((await api.load()).data.retirementDraft?.housingStrategy).toBe(
      "retain-home",
    );
  });

  it("downloads a plan saved by another tab after this one opened", async () => {
    const { localDatasetId } = (await api.load()).data;
    await openPlanner();
    expect(spending()).toHaveValue(0);
    const create = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:backup");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await api.saveRetirementDraft({
      localDatasetId,
      previous: undefined,
      plan: householdPlan(),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Download backup" }));
    });
    const file = create.mock.calls[0]?.[0];
    if (!(file instanceof Blob)) throw new Error("Missing backup file");
    const content = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(file);
    });
    expect(JSON.parse(content).data.retirementDraft).toEqual(householdPlan());
  });

  it("offers pre-upgrade edits explicitly in workspaces without IDs and keeps new edits separate", async () => {
    const blank = (await api.load()).data;
    window.localStorage.clear();
    window.localStorage.setItem(
      "assettracker:data:v1",
      JSON.stringify({ ...blank, localDatasetId: undefined }),
    );
    const oldKey =
      'assettracker:retirement-stress-planner:v5:["household",null,"GBP"]';
    const oldDraft = JSON.stringify(
      initialDraft(retirementDefaults("2026-01-01", 12345, [])),
    );
    window.localStorage.setItem(oldKey, oldDraft);
    const view = await openPlanner();
    expect(spending()).toHaveValue(0);
    fireEvent.click(
      await screen.findByRole("button", { name: "Load earlier browser edits" }),
    );
    expect(spending()).toHaveValue(12345);
    edit(spending(), "23456");
    view.unmount();
    await openPlanner();
    await waitFor(() => expect(spending()).toHaveValue(23456));
    save();
    await screen.findByText(savedMessage);
    expect(window.localStorage.getItem(oldKey)).toBe(oldDraft);
    expect((await api.load()).data.retirementDraft?.annualSpending).toBe(23456);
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

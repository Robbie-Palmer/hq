import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { StatePensionProfile } from "../../components/state-pension-profile";
import { AssetTrackerCommandError } from "../../domain/assetTrackerCommands";

const record = {
  startDate: "2055-11-01",
  annualNet: 9400,
  asOfDate: "2024-02-01",
  source: "Statement",
  qualifyingYears: 16,
  accruedNet: 5000,
};

it("leaves saved amounts untouched until submit and clears NI fields when switching to a fixed amount", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <StatePensionProfile
      person={{ id: "a", displayName: "Alex", statePension: record }}
      save={save}
    />,
  );
  fireEvent.click(screen.getByText(/Alex ·/));
  expect(screen.getByRole("button", { name: "Saved" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("State Pension"), {
    target: { value: "fixed" },
  });
  const submit = screen.getByRole("button", { name: "Save forecast" });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText("State Pension net per year (£)"), {
    target: { value: "7000.63" },
  });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(submit);
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      ...record,
      annualNet: 7000.63,
      qualifyingYears: undefined,
      accruedNet: undefined,
    }),
  );
});

it("requires the NI record fields, accepts zero years and discards earlier rights on a method change", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <StatePensionProfile
      person={{
        id: "a",
        displayName: "Alex",
        statePension: { ...record, accruedNet: undefined },
      }}
      save={save}
    />,
  );
  fireEvent.click(screen.getByText(/Alex ·/));
  const method = screen.getByLabelText("State Pension");
  expect(method).toHaveValue("years");
  fireEvent.change(method, { target: { value: "earlier" } });
  const button = screen.getByRole("button", { name: "Save forecast" });
  const years = screen.getByLabelText("Qualifying years already secured");
  expect(button).toBeDisabled();
  fireEvent.change(years, { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Earned to date, net per year (£)"), {
    target: { value: "500" },
  });
  expect(button).toBeDisabled();
  fireEvent.change(years, { target: { value: "0" } });
  expect(button).toBeEnabled();
  fireEvent.change(method, { target: { value: "years" } });
  fireEvent.change(screen.getByLabelText("Forecast date"), {
    target: { value: "2999-01-01" },
  });
  expect(button).toBeDisabled();
  fireEvent.submit(screen.getByRole("form"));
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Forecast date"), {
    target: { value: record.asOfDate },
  });
  fireEvent.click(button);
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      ...record,
      qualifyingYears: 0,
      accruedNet: undefined,
    }),
  );
});

it("cancels removal and keeps the draft when saving fails", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(
      new AssetTrackerCommandError(
        "SNAPSHOT_LOCK_UNAVAILABLE",
        "Missing locks",
      ),
    )
    .mockRejectedValueOnce(new Error("stale"));
  render(
    <StatePensionProfile
      person={{ id: "a", displayName: "Alex", statePension: record }}
      save={save}
    />,
  );
  fireEvent.click(screen.getByText(/Alex ·/));
  fireEvent.click(screen.getByRole("button", { name: "Remove forecast" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Remove forecast" }));
  const source = screen.getByLabelText("Forecast source");
  fireEvent.change(source, { target: { value: "Updated forecast" } });
  expect(screen.getByRole("button", { name: "Remove forecast" })).toBeVisible();
  const submit = screen.getByRole("button", { name: "Save forecast" });
  fireEvent.click(submit);
  expect(await screen.findByRole("alert")).toHaveTextContent("Web Locks");
  fireEvent.click(submit);
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("Reload"),
  );
  expect(source).toHaveValue("Updated forecast");
});

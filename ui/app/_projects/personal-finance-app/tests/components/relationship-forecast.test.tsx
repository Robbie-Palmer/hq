import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { HouseholdRelationships } from "../../components/household-relationships";
import { RelationshipForecast } from "../../components/relationship-forecast";

const change = { when: "2030-06", kind: "married" } as const;
const relationship = {
  kind: "cohabiting",
  memberId: "one",
  otherMemberId: "two",
} as const;

it("saves a plan with month precision while keeping the current couple status", async () => {
  const save = vi.fn();
  render(
    <HouseholdRelationships
      household={{
        id: "home",
        activeScope: { kind: "household" },
        members: [
          { id: "one", displayName: "A" },
          { id: "two", displayName: "B" },
        ],
        relationships: [relationship],
      }}
      onSave={save}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Edit relationship/ }));
  fireEvent.change(screen.getByLabelText("Planned change"), {
    target: { value: "married" },
  });
  const submit = screen.getByRole("button", { name: "Save relationship" });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Planned month"), {
    target: { value: "2030-06" },
  });
  fireEvent.click(submit);
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      relationship: { ...relationship, plannedChange: change },
      previous: relationship,
    }),
  );
  expect(await screen.findByText("Relationship saved.")).toBeVisible();
});

it.each([
  ["2030-05-31", false, false],
  ["2030-06-21", true, true],
  ["2030-07-01", true, false],
])(
  "compares a single estate at %s and shows an unresolved month",
  (date, exemption, ambiguous) => {
    render(
      <RelationshipForecast
        relationship={{ ...relationship, plannedChange: change }}
        change={change}
      />,
    );
    fireEvent.change(screen.getByLabelText("Test inheritance on"), {
      target: { value: date },
    });
    fireEvent.change(screen.getByLabelText(/net estate/), {
      target: { value: "500000" },
    });
    expect(screen.getAllByText("£70,000 IHT")).toHaveLength(exemption ? 1 : 2);
    expect(!!screen.queryByText("£0 IHT")).toBe(exemption);
    expect(!!screen.queryByText(/exact day is unknown/)).toBe(ambiguous);
  },
);

const home = {
  id: "home",
  activeScope: { kind: "household" as const },
  members: [
    { id: "one", displayName: "A" },
    { id: "two", displayName: "B" },
    { id: "three", displayName: "C" },
  ],
  relationships: [{ ...relationship, plannedChange: change }],
};
it("keeps a failed exact-day edit available and lets the user remove the relationship", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("Failed"))
    .mockResolvedValue(undefined);
  render(
    <HouseholdRelationships
      household={home}
      onSave={save}
      localDatasetId="current"
    />,
  );
  expect(screen.getByText(/June 2030/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Edit relationship/ }));
  fireEvent.click(screen.getByLabelText("I know the day"));
  fireEvent.change(screen.getByLabelText("Planned date"), {
    target: { value: "2030-06-10" },
  });
  const submit = screen.getByRole("button", { name: "Save relationship" });
  fireEvent.click(submit);
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(save).toHaveBeenCalledWith({
    localDatasetId: "current",
    previous: home.relationships[0],
    relationship: {
      ...relationship,
      plannedChange: { ...change, when: "2030-06-10" },
    },
  });
  fireEvent.click(screen.getByLabelText("I know the day"));
  expect(screen.getByLabelText("Planned month")).toHaveValue("2030-06");
  fireEvent.change(screen.getByLabelText("Planned change"), {
    target: { value: "" },
  });
  expect(screen.queryByLabelText("Planned month")).toBeNull();
  fireEvent.change(screen.getByLabelText("Relationship"), {
    target: { value: "" },
  });
  fireEvent.click(submit);
  expect(await screen.findByText("Relationship saved.")).toBeVisible();
  expect(save).toHaveBeenLastCalledWith({
    localDatasetId: "current",
    previous: home.relationships[0],
    relationship: { ...relationship, kind: null, plannedChange: null },
  });
});
it("requires a second member before offering a relationship", () => {
  render(
    <HouseholdRelationships
      household={{
        ...home,
        members: home.members.slice(0, 1),
        relationships: [],
      }}
      onSave={vi.fn()}
    />,
  );
  expect(screen.getByText(/Add a second household member/)).toBeVisible();
  expect(screen.queryByText("Add relationship")).toBeNull();
});

it("blocks a reversed duplicate pair and cancels without saving", () => {
  const save = vi.fn();
  render(<HouseholdRelationships household={home} onSave={save} />);
  fireEvent.click(screen.getByText("Add relationship"));
  fireEvent.change(screen.getByLabelText("First person"), {
    target: { value: "two" },
  });
  fireEvent.change(screen.getByLabelText("Second person"), {
    target: { value: "one" },
  });
  expect(screen.getByText(/Use Edit/)).toBeVisible();
  expect(screen.getByText("Save relationship")).toBeDisabled();
  fireEvent.click(screen.getByText("Cancel"));
  expect(screen.queryByLabelText("First person")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});
it("uses the exact day and suppresses estimates outside the estate range", () => {
  const exact = { ...change, when: "2030-06-10" };
  render(
    <RelationshipForecast
      relationship={{ ...relationship, plannedChange: exact }}
      change={exact}
    />,
  );
  expect(screen.getByLabelText("Test inheritance on")).toHaveValue(exact.when);
  expect(screen.getByText(/Check Marriage Allowance/)).toBeVisible();
  fireEvent.change(screen.getByLabelText(/net estate/), {
    target: { value: "1000000001" },
  });
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.queryByText(/£.* IHT/)).toBeNull();
});

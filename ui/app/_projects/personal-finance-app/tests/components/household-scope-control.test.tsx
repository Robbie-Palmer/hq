import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { useAssetTracker } from "@/app/_projects/personal-finance-app/components/asset-tracker-provider";
import { HouseholdScopeControl } from "@/app/_projects/personal-finance-app/components/household-scope-control";

vi.mock(
  "@/app/_projects/personal-finance-app/components/asset-tracker-provider",
  () => ({
    useAssetTracker: vi.fn(),
  }),
);

const mockUseAssetTracker = vi.mocked(useAssetTracker);

beforeAll(() => {
  for (const method of [
    "setPointerCapture",
    "releasePointerCapture",
    "hasPointerCapture",
  ]) {
    Object.defineProperty(HTMLElement.prototype, method, {
      configurable: true,
      value: vi.fn(),
    });
  }
});

afterAll(() => {
  for (const method of [
    "setPointerCapture",
    "releasePointerCapture",
    "hasPointerCapture",
  ]) {
    Reflect.deleteProperty(HTMLElement.prototype, method);
  }
});

describe("HouseholdScopeControl", () => {
  const setActiveHouseholdScope = vi.fn().mockResolvedValue(undefined);
  const addHouseholdMember = vi.fn().mockResolvedValue(undefined);
  const renameHouseholdMember = vi.fn().mockResolvedValue(undefined);
  const setHouseholdRelationship = vi.fn().mockResolvedValue(undefined);
  const setAccountOwnership = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAssetTracker.mockReturnValue({
      household: {
        members: [
          { id: "alex", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
        activeScope: { kind: "member", memberId: "alex" },
      },
      householdAccounts: [
        {
          id: "home",
          name: "Home",
          provider: "Joint bank",
          ownership: { kind: "personal", memberId: "alex" },
        },
      ],
      setActiveHouseholdScope,
      addHouseholdMember,
      renameHouseholdMember,
      setHouseholdRelationship,
      setAccountOwnership,
    } as unknown as ReturnType<typeof useAssetTracker>);
  });

  it("identifies the active member and switches to the household view", async () => {
    const user = userEvent.setup();
    render(<HouseholdScopeControl />);

    await user.click(screen.getByRole("button", { name: "Viewing Alex" }));
    expect(screen.getByText(/do not create separate logins/i)).toBeVisible();
    await user.selectOptions(
      screen.getByLabelText("Active household view"),
      "household",
    );

    expect(setActiveHouseholdScope).toHaveBeenCalledWith({
      kind: "household",
    });
  });

  it("can choose an individual from the whole household view", async () => {
    const tracker = mockUseAssetTracker();
    mockUseAssetTracker.mockReturnValue({
      ...tracker,
      household: { ...tracker.household, activeScope: { kind: "household" } },
    });
    const user = userEvent.setup();
    render(<HouseholdScopeControl />);
    await user.click(screen.getByRole("button", { name: "Viewing Household" }));
    const scope = screen.getByLabelText("Active household view");
    expect(scope).toHaveValue("household");
    await user.selectOptions(scope, "member:sam");
    expect(setActiveHouseholdScope).toHaveBeenCalledWith({
      kind: "member",
      memberId: "sam",
    });
  });

  it("saves an explicitly selected household relationship", async () => {
    const user = userEvent.setup();
    render(<HouseholdScopeControl />);
    await user.click(screen.getByRole("button", { name: "Viewing Alex" }));
    await user.click(screen.getByRole("button", { name: "Add relationship" }));
    await user.selectOptions(screen.getByLabelText("First person"), "alex");
    await user.selectOptions(screen.getByLabelText("Second person"), "sam");
    await user.selectOptions(
      screen.getByLabelText("Relationship"),
      "civil-partnership",
    );
    await user.click(screen.getByRole("button", { name: "Save relationship" }));
    expect(setHouseholdRelationship).toHaveBeenCalledWith({
      relationship: {
        memberId: "alex",
        otherMemberId: "sam",
        kind: "civil-partnership",
      },
    });
    expect(screen.getByRole("status")).toHaveTextContent("Relationship saved.");
  });

  it("edits the local roster and assigns an account to equal shared ownership", async () => {
    const user = userEvent.setup();
    render(<HouseholdScopeControl />);

    await user.click(screen.getByRole("button", { name: "Viewing Alex" }));
    await user.clear(screen.getByLabelText("Display name for Sam"));
    await user.type(screen.getByLabelText("Display name for Sam"), "Samantha");
    const saveButton = screen.getAllByRole("button", { name: "Save" }).at(-1);
    if (saveButton == null) throw new Error("Missing member save button");
    await user.click(saveButton);
    await user.type(screen.getByLabelText("New household member"), "Jo");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await user.selectOptions(screen.getByLabelText("Owner of Home"), "shared");

    await waitFor(() => {
      expect(renameHouseholdMember).toHaveBeenCalledWith("sam", "Samantha");
      expect(addHouseholdMember).toHaveBeenCalledWith("Jo");
      expect(setAccountOwnership).toHaveBeenCalledWith("home", {
        kind: "shared",
        shares: [
          { memberId: "alex", share: 0.5 },
          { memberId: "sam", share: 0.5 },
        ],
      });
    });
  });
});

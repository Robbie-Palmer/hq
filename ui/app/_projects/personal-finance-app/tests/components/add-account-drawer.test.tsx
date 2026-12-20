import { render, screen, within } from "@testing-library/react";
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
import { AddAccountDrawer } from "@/app/_projects/personal-finance-app/components/add-account-drawer";
import { useAssetTracker } from "@/app/_projects/personal-finance-app/components/asset-tracker-provider";
import { AccountLiquidityEditor } from "../../components/account-liquidity-editor";
import { buildAccountReadModel } from "../../domain/assetTrackerViews";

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
    "scrollIntoView",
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
    "scrollIntoView",
  ]) {
    Reflect.deleteProperty(HTMLElement.prototype, method);
  }
});

describe("AddAccountDrawer", () => {
  beforeEach(() => {
    mockUseAssetTracker.mockReturnValue({
      accounts: [],
      baseCurrency: "GBP",
      createAccount: vi.fn().mockResolvedValue(undefined),
      household: {
        members: [
          { id: "alex", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
        activeScope: { kind: "household" },
      },
    } as unknown as ReturnType<typeof useAssetTracker>);
  });

  it.each([
    ["isa", /^ISA/],
    ["lifetime-isa", /^Lifetime ISA$/],
  ] as const)(
    "can classify a new GBP account as %s",
    async (taxWrapper, label) => {
      const user = userEvent.setup();
      render(<AddAccountDrawer />);
      await user.click(screen.getByRole("button", { name: "Add account" }));
      const form = within(screen.getByRole("dialog"));
      await user.type(form.getByLabelText("Name"), "My investments");
      await user.type(form.getByLabelText("Provider"), "Example");
      await user.type(form.getByLabelText(/Expected annual return/), "5");
      await user.click(form.getByLabelText("Tax wrapper"));
      await user.click(screen.getByRole("option", { name: label }));
      if (taxWrapper === "lifetime-isa") {
        expect(
          form.queryByLabelText("Access to funds"),
        ).not.toBeInTheDocument();
        expect(form.getByText(/month the owner turns 60/)).toBeVisible();
      }
      await user.click(form.getByRole("button", { name: "Add account" }));
      expect(
        mockUseAssetTracker.mock.results[0]?.value.createAccount,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          taxWrapper,
          currency: "GBP",
          liquidity: taxWrapper === "isa" ? "cash" : "illiquid",
        }),
      );
    },
  );

  it("lets users classify an existing account and remove the classification", async () => {
    const user = userEvent.setup();
    const setAccountWrapper = vi.fn().mockResolvedValue(undefined);
    const { detail } = buildAccountReadModel(
      {
        id: "fund",
        name: "My account",
        provider: "Example",
        currency: "GBP",
        assetType: "stocks",
        createdAt: "2025-01-01",
        expectedAnnualReturn: 0.05,
        taxWrapper: "isa",
      },
      [],
    );
    mockUseAssetTracker.mockReturnValue({
      setAccountWrapper,
      balanceReviewKey: () => "reviewed-fund",
    } as unknown as ReturnType<typeof useAssetTracker>);
    const { rerender } = render(<AccountLiquidityEditor account={detail} />);
    await user.click(screen.getByLabelText("Tax wrapper"));
    await user.click(screen.getByRole("option", { name: "Lifetime ISA" }));
    expect(setAccountWrapper).toHaveBeenCalledWith({
      accountId: "fund",
      reviewedAccountKey: "reviewed-fund",
      taxWrapper: "lifetime-isa",
    });
    rerender(
      <AccountLiquidityEditor
        account={{ ...detail, taxWrapper: "lifetime-isa" }}
      />,
    );
    expect(screen.queryByLabelText(/Access to funds/)).not.toBeInTheDocument();
    await user.click(screen.getByLabelText("Tax wrapper"));
    await user.click(screen.getByRole("option", { name: "Pension" }));
    expect(setAccountWrapper).toHaveBeenCalledWith({
      accountId: "fund",
      reviewedAccountKey: "reviewed-fund",
      taxWrapper: "pension",
    });
    await user.click(screen.getByLabelText("Tax wrapper"));
    await user.click(screen.getByRole("option", { name: "Unclassified" }));
    expect(setAccountWrapper).toHaveBeenLastCalledWith({
      accountId: "fund",
      reviewedAccountKey: "reviewed-fund",
      taxWrapper: null,
    });
  });

  it("lets a household choose who owns a new account", async () => {
    const user = userEvent.setup();
    render(<AddAccountDrawer />);

    await user.click(screen.getByRole("button", { name: "Add account" }));
    const owner = screen.getByLabelText("Owner");
    expect(owner).toHaveTextContent("Alex");

    await user.click(owner);
    await user.click(screen.getByRole("option", { name: "Sam" }));
    expect(owner).toHaveTextContent("Sam");
  });
});

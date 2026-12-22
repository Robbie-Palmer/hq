import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAssetTracker } from "@/app/_projects/personal-finance-app/components/asset-tracker-provider";
import { RetirementStressPlanner } from "@/app/_projects/personal-finance-app/components/retirement-stress-planner";
import type { AccountDetailView } from "@/app/_projects/personal-finance-app/domain";
import { initialDraft } from "../../components/retirement-stress-planner-model";

vi.mock(
  "@/app/_projects/personal-finance-app/components/asset-tracker-provider",
  () => ({ useAssetTracker: vi.fn() }),
);

const mockUseAssetTracker = vi.mocked(useAssetTracker);

function account(
  overrides: Partial<AccountDetailView> &
    Pick<AccountDetailView, "id" | "name">,
): AccountDetailView {
  const { id, name, ...rest } = overrides;
  return {
    id,
    name,
    provider: "Provider",
    currency: "GBP",
    assetType: "stocks",
    taxWrapper: "isa",
    expectedAnnualReturn: 0.05,
    isOpen: true,
    latestBalance: 300_000,
    latestSnapshotDate: "2026-10-01",
    cagr: null,
    createdAt: "2020-01-01",
    snapshots: [],
    capitalFlows: [],
    netContributed: null,
    gainLoss: null,
    ...rest,
  };
}

const legacyKey = "assettracker:retirement-stress-planner:v2";
const draftKey = "assettracker:retirement-stress-planner:v3";

describe("RetirementStressPlanner", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockUseAssetTracker.mockReturnValue({
      accountDetails: [
        account({ id: "isa", name: "Stocks ISA" }),
        account({
          id: "pension",
          name: "Workplace pension",
          taxWrapper: "pension",
          liquidity: "illiquid",
          latestBalance: 200_000,
        }),
      ],
      baseCurrency: "GBP",
      spendingBaselines: [],
    } as unknown as ReturnType<typeof useAssetTracker>);
  });

  it("explains estimated Lifetime ISA access and missing or disabled withdrawals", () => {
    mockUseAssetTracker.mockReturnValue({
      accountDetails: [
        account({
          id: "a",
          name: "Known",
          taxWrapper: "lifetime-isa",
          lifetimeIsaAccessDate: "2040-07-01",
        }),
        account({
          id: "b",
          name: "Shared",
          taxWrapper: "lifetime-isa",
          assetType: "cash",
        }),
        account({
          id: "c",
          name: "Locked",
          latestBalance: null,
          taxWrapper: "lifetime-isa",
          accessPolicy: {
            canFundOrdinarySpending: false,
            accessDelayMonths: 0,
            withdrawalFeeRate: 0,
          },
        }),
      ],
      baseCurrency: "GBP",
      spendingBaselines: [],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    expect(screen.getByText(/current net balance of £600,000/)).toBeVisible();
    expect(screen.getByText(/Estimated access from 2040-07-01/)).toBeVisible();
    expect(screen.getByText(/sole owner and their birth month/)).toBeVisible();
    expect(screen.getByText(/disabled by the saved policy/)).toBeVisible();
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
  });

  it.each([null, "{}", "invalid JSON"])(
    "migrates a legacy date once when the current draft is %s",
    (current) => {
      if (current !== null) window.localStorage.setItem(draftKey, current);
      window.localStorage.setItem(
        legacyKey,
        JSON.stringify({
          ...initialDraft(12345),
          pensionAccessOverride: undefined,
          pensionAccessDate: "2040-08-01",
        }),
      );
      mockUseAssetTracker.mockReturnValue({
        household: {
          members: [{ id: "sam", displayName: "Sam", birthMonth: "1995-11" }],
        },
        householdAccounts: [
          { id: "work", ownership: { kind: "personal", memberId: "sam" } },
        ],
        accountDetails: [
          account({ id: "work", name: "Workplace", taxWrapper: "pension" }),
        ],
        baseCurrency: "GBP",
        spendingBaselines: [],
      } as unknown as ReturnType<typeof useAssetTracker>);
      const original = window.localStorage.getItem(legacyKey);
      const view = render(<RetirementStressPlanner />);
      const label = /Pension access date override/;
      expect(screen.getByLabelText("Annual household spending")).toHaveValue(
        12345,
      );
      expect(screen.getByLabelText(label)).toHaveValue("");
      expect(
        screen.getByText(/Sam · estimated access from 2052-11-01/),
      ).toBeVisible();
      expect(screen.getByText(/minimum age rises/)).toBeVisible();
      fireEvent.click(
        screen.getByRole("button", { name: "Use previous date 2040-08-01" }),
      );
      expect(screen.getByText(/plan override of 2040-08-01/)).toBeVisible();
      view.unmount();
      expect(window.localStorage.getItem(legacyKey)).toBe(original);
      // An older tab writes its stale copy after the new planner saves.
      window.localStorage.setItem(
        legacyKey,
        JSON.stringify({
          ...initialDraft(9999),
          pensionAccessOverride: undefined,
          pensionAccessDate: "2035-04-01",
        }),
      );
      render(<RetirementStressPlanner />);
      expect(screen.getByLabelText("Annual household spending")).toHaveValue(
        12345,
      );
      expect(screen.getByLabelText(label)).toHaveValue("2040-08-01");
      fireEvent.change(screen.getByLabelText(label), { target: { value: "" } });
      expect(
        screen.getByText(/Sam · estimated access from 2052-11-01/),
      ).toBeVisible();
      expect(
        JSON.parse(window.localStorage.getItem(draftKey) ?? "{}")
          .pensionAccessOverride,
      ).toBe("");
    },
  );

  it("routes converted payments into the plan currency and ignores other destinations", () => {
    const flow = {
      startDate: "2020-01-01",
      compensationKind: "employeePension",
      frequency: "monthly",
      amount: 500,
    };
    mockUseAssetTracker.mockReturnValue({
      baseCurrency: "GBP",
      spendingBaselines: [],
      accountDetails: [
        account({ id: "work", name: "Work", taxWrapper: "pension" }),
        account({ id: "second", name: "Other", taxWrapper: "pension" }),
        account({
          id: "eur",
          name: "Euros",
          taxWrapper: "pension",
          currency: "EUR",
        }),
      ],
      recurringFlows: [
        {
          ...flow,
          id: "converted",
          name: "Converted",
          currency: "USD",
          toAccountId: "work",
          conversion: { received: { currency: "GBP", amount: 400 } },
        },
        {
          ...flow,
          id: "foreign",
          name: "Foreign",
          currency: "EUR",
          toAccountId: "eur",
        },
        {
          ...flow,
          id: "outgoing",
          name: "Outgoing",
          currency: "GBP",
          toAccountId: "eur",
          conversion: { received: { currency: "EUR", amount: 550 } },
        },
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    fireEvent.change(
      screen.getByLabelText("Annual gross employee pension contribution"),
      { target: { value: "1200" } },
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
  });

  it("explains account classifications and recomputes them when the projection start changes", () => {
    mockUseAssetTracker.mockReturnValue({
      baseCurrency: "GBP",
      spendingBaselines: [],
      accountDetails: [
        account({ id: "work", name: "Work", taxWrapper: undefined }),
        account({ id: "legacy", name: "Legacy", taxWrapper: undefined }),
        account({
          id: "locked",
          name: "Private shares",
          taxWrapper: undefined,
          liquidity: "illiquid",
        }),
      ],
      recurringFlows: [
        {
          toAccountId: "work",
          compensationKind: "employeePension",
          startDate: "2025-01-01",
          currency: "USD",
          conversion: { received: { currency: "GBP", amount: 400 } },
        },
        {
          toAccountId: "legacy",
          compensationKind: "employeePension",
          startDate: "2024-01-01",
          currency: "GBP",
          conversion: { received: { currency: "EUR", amount: 550 } },
        },
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    const start = screen.getByLabelText("Projection start");
    fireEvent.change(start, { target: { value: "2025-01-01" } });
    expect(screen.getByText(/Treated as a pension/)).toHaveTextContent("Work");
    expect(screen.queryByText(/Private pension · Legacy/)).toBeNull();
    expect(screen.getByText("Private shares").parentElement).toHaveTextContent(
      /cannot fund spending/,
    );
    fireEvent.change(start, { target: { value: "2024-12-31" } });
    expect(screen.queryByText(/Treated as a pension/)).toBeNull();
  });

  it("distinguishes non-UK assumptions and saved pension rules", () => {
    const accessPolicy = {
      accessibleFromDate: "2043-05-01",
      canFundOrdinarySpending: true,
      accessDelayMonths: 0,
      withdrawalFeeRate: 0,
      taxTreatment: { kind: "tax-free" as const },
    };
    const usd = { currency: "USD" as const, taxWrapper: "pension" as const };
    mockUseAssetTracker.mockReturnValue({
      baseCurrency: "USD",
      spendingBaselines: [],
      accountDetails: [
        account({ ...usd, id: "a", name: "Manual" }),
        account({ ...usd, id: "b", name: "Saved", accessPolicy }),
        account({
          ...usd,
          id: "c",
          name: "Locked",
          accessPolicy: { ...accessPolicy, canFundOrdinarySpending: false },
        }),
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    expect(
      screen.getByText(/Enter an access date for this currency/),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText(/Pension access date override/), {
      target: { value: "2039-05-01" },
    });
    expect(screen.getByText(/plan override of 2039-05-01/)).toBeVisible();
    expect(screen.getByText(/Account access date 2043-05-01/)).toBeVisible();
    expect(screen.getByText(/Locked by the account rules/)).toBeVisible();
    fireEvent.change(
      screen.getByLabelText("Annual gross employee pension contribution"),
      { target: { value: "1000" } },
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Assign employee pension contributions/,
    );
  });

  it("shows fixed-horizon ranges, stress attribution, and retirement choices", () => {
    render(<RetirementStressPlanner />);

    expect(
      screen.getByRole("heading", { name: "Retirement stress ranges" }),
    ).toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Retirement stress outcomes at 10, 15, 20, and 30 years",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Retirement stress effects at 20 years",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Retirement work choices at 10, 15, and 20 years",
      }),
    ).toHaveTextContent("Stay in work");
    expect(
      screen.getByRole("table", {
        name: "Retirement work choices at 10, 15, and 20 years",
      }),
    ).toHaveTextContent("Reduce earned income to 50%");
    expect(
      screen.getByLabelText("Severe downside annual return, %"),
    ).toHaveValue(3);
    expect(screen.getByLabelText("Central annual return, %")).toHaveValue(6.5);
    expect(screen.getByLabelText("Optimistic annual return, %")).toHaveValue(9);
    expect(
      screen.getByText(/Default returns assume a 100% equity portfolio/),
    ).toBeVisible();
  });

  it("persists named assumptions and keeps every changed value visible", async () => {
    render(<RetirementStressPlanner />);

    fireEvent.change(screen.getByLabelText("Severe downside name"), {
      target: { value: "Long downturn" },
    });
    fireEvent.change(screen.getByLabelText("Central inflation, %"), {
      target: { value: "3.2" },
    });
    fireEvent.change(screen.getByLabelText("Reduced-work net income, %"), {
      target: { value: "40" },
    });

    expect(screen.getByDisplayValue("Long downturn")).toBeVisible();
    expect(screen.getByLabelText("Central inflation, %")).toHaveValue(3.2);
    expect(screen.getAllByText("Reduce earned income to 40%")).toHaveLength(3);
    await waitFor(() => {
      expect(window.localStorage.getItem(legacyKey)).toBeNull();
      const saved = window.localStorage.getItem(draftKey);
      const parsed = JSON.parse(saved ?? "{}");
      expect(parsed.lowerIncomeRate).toBe(0.4);
      expect(parsed.assumptionSets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "Long downturn" }),
          expect.objectContaining({
            id: "central",
            annualInflation: 0.032,
          }),
        ]),
      );
    });
  });

  it("shows invalid deterministic assumptions instead of false precision", () => {
    render(<RetirementStressPlanner />);

    fireEvent.change(
      screen.getByLabelText("Severe downside longevity horizon, years"),
      { target: { value: "20" } },
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Longevity horizons must be whole years of at least 30",
    );
  });

  it("blocks an unsupported home-equity release before showing results", () => {
    render(<RetirementStressPlanner />);

    fireEvent.change(screen.getByLabelText("Housing strategy"), {
      target: { value: "release-equity" },
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Releasing home equity needs a valued property and a withdrawal account",
    );
    expect(
      screen.queryByRole("table", {
        name: "Retirement stress outcomes at 10, 15, 20, and 30 years",
      }),
    ).not.toBeInTheDocument();
  });
});

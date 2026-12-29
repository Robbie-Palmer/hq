import { describe, expect, it } from "vitest";
import {
  applySaveTaxSetup,
  applySetMortgageTerms,
} from "@/personal-finance-app/domain/assetTrackerCommands";
import { AssetTrackerDataSchema } from "@/personal-finance-app/domain/assetTrackerData";
import {
  buildHouseholdTaxRequest,
  defaultTaxProfile,
  getHouseholdTaxEstimate,
  getHouseholdTaxOverview,
} from "@/personal-finance-app/domain/taxPosition";

describe("Asset Tracker setup commands", () => {
  it("adds modelling terms to an imported mortgage", () => {
    const data = AssetTrackerDataSchema.parse({
      accounts: [
        {
          id: "mortgage",
          name: "Mortgage",
          provider: "Bank",
          currency: "GBP",
          assetType: "mortgage",
          expectedAnnualReturn: 0.04,
          createdAt: "2020-01-01",
        },
      ],
      snapshots: [],
    });

    const next = applySetMortgageTerms(data, {
      accountId: "mortgage",
      firstPaymentDate: "2026-11-01",
      remainingTermMonths: 216,
      annualInterestRate: 0.045,
      interestRateEffectiveFrom: "2026-10-08",
    });

    expect(next.accounts[0]?.mortgageTerms).toEqual({
      firstPaymentDate: "2026-11-01",
      remainingTermMonths: 216,
      fees: [],
      overpayments: [],
      termChanges: [],
    });
    expect(next.accounts[0]?.expectedReturnChanges).toEqual([
      { date: "2026-10-08", rate: 0.045 },
    ]);
  });

  it("keeps recorded repayments when a borrower updates the remaining term", () => {
    const recordedPayments = [{ date: "2026-10-01", amount: 715.05 }];
    const data = AssetTrackerDataSchema.parse({
      accounts: [
        {
          id: "mortgage",
          name: "Mortgage",
          provider: "Bank",
          currency: "GBP",
          assetType: "mortgage",
          expectedAnnualReturn: 0.04,
          createdAt: "2020-01-01",
          mortgageTerms: {
            firstPaymentDate: "2026-10-01",
            remainingTermMonths: 217,
            recordedPayments,
          },
        },
      ],
      snapshots: [],
    });
    const next = applySetMortgageTerms(data, {
      accountId: "mortgage",
      firstPaymentDate: "2026-11-01",
      remainingTermMonths: 216,
    });
    expect(next.accounts[0]?.mortgageTerms).toMatchObject({
      remainingTermMonths: 216,
      recordedPayments,
    });
  });

  it("distinguishes a missing tax profile from a zero and protects setup across tabs", () => {
    const data = AssetTrackerDataSchema.parse({ accounts: [], snapshots: [] });
    expect(getHouseholdTaxOverview(data).taxMemberIds).toEqual([]);
    const input = {
      initialSetup: {},
      taxYear: "2026-27",
      people: [
        { ...defaultTaxProfile("primary"), annualTaxableIncomePence: 0 },
      ],
    };
    const next = applySaveTaxSetup(data, input);
    expect(getHouseholdTaxOverview(next).taxMemberIds).toEqual(["primary"]);
    expect(() => applySaveTaxSetup(next, input)).toThrow(/assumptions changed/);
    expect(() =>
      applySaveTaxSetup(
        { ...data, localDatasetId: crypto.randomUUID() },
        input,
      ),
    ).toThrow(/assumptions changed/);
    const { taxPosition } = next;
    if (!taxPosition) throw new Error("Missing tax setup");
    expect(() =>
      applySaveTaxSetup(
        {
          ...next,
          taxPosition: {
            ...taxPosition,
            profiles: [],
            taxYear: "2027-28",
          },
        },
        input,
      ),
    ).toThrow(/assumptions changed/);
  });

  it("uses a separate recorded NI basis without changing taxable pay", () => {
    const data = AssetTrackerDataSchema.parse({ accounts: [], snapshots: [] });
    function setup(nationalInsurancePayPence?: number) {
      return applySaveTaxSetup(data, {
        taxYear: "2026-27",
        people: [
          {
            ...defaultTaxProfile("primary"),
            annualTaxableIncomePence: 2_850_000,
            nationalInsurancePayPence,
          },
        ],
      });
    }
    const recorded = setup(3_000_000);
    const person = getHouseholdTaxEstimate(recorded).people[0];
    const legacy = getHouseholdTaxEstimate(setup()).people[0];
    expect(person?.nationalInsurance.amountPence).toBeGreaterThan(
      legacy?.nationalInsurance.amountPence ?? 0,
    );
    expect(person?.incomeTax.amountPence).toEqual(
      legacy?.incomeTax.amountPence,
    );
    expect(
      buildHouseholdTaxRequest(setup(0)).incomes[0]?.nationalInsurancePayPence,
    ).toBe(0);
    expect(() => setup(-1)).toThrow();
  });

  it("creates a default-backed profile and explicit income assumption", () => {
    const data = AssetTrackerDataSchema.parse({ accounts: [], snapshots: [] });
    const next = applySaveTaxSetup(data, {
      taxYear: "2026-27",
      people: [
        {
          memberId: "primary",
          jurisdiction: "england-and-northern-ireland",
          residence: "full-year-uk",
          hasTaxableBenefits: false,
          nationalInsuranceCategory: "A",
          isCompanyDirector: false,
          flexiblyAccessedPension: false,
          annualTaxableIncomePence: 5_000_000,
        },
      ],
    });

    expect(next.taxPosition?.profiles[0]).toMatchObject({
      memberId: "primary",
      nationalInsuranceCategory: "A",
      evidence: { kind: "assumption" },
    });
    expect(next.taxPosition?.income[0]).toMatchObject({
      memberId: "primary",
      amountPence: 5_000_000,
      evidence: { kind: "assumption" },
    });
    expect(getHouseholdTaxEstimate(next).available).toBe(true);
  });
});

import { expect, it } from "vitest";
import { directSippQuote } from "../src/historicalSalaryApi";

const salary = {
  date: "2026-12-01",
  jurisdiction: "england-and-northern-ireland" as const,
  gross: 70000,
  employee: 5000,
  employer: 3000,
};

it.each([
  { gross: 40000, cost: 80, claim: 0 },
  { gross: 70000, cost: 60, claim: 20 },
])(
  "prices a £100 SIPP payment after sacrifice on £$gross without extra NI relief",
  ({ gross, cost, claim }) => {
    expect(directSippQuote({ ...salary, gross }, cost)).toEqual({
      gross: 100,
      providerRelief: 20,
      claimedRelief: claim,
    });
  },
);

it("accounts for whole-pound allowance steps in the taper", () => {
  // £1,200.60 gross restores £601 of allowance. £960.48 paid less
  // £480.52 further relief is within the £480 annual budget.
  expect(directSippQuote({ ...salary, gross: 110000 }, 40)).toEqual({
    gross: 100.05,
    providerRelief: 20.01,
    claimedRelief: 40.04,
  });
});

it.each(["netPay", "salarySacrifice", "reliefAtSource"] as const)(
  "combines employer, %s and direct inputs at the allowance boundary",
  (method) => {
    const pay = { ...salary, method, employer: 53800 };
    expect(directSippQuote(pay, 60)?.gross).toBe(100);
    expect(directSippQuote({ ...pay, employer: 53801 }, 60)).toBeUndefined();
  },
);

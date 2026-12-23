import { expect, it } from "vitest";
import { Money, applyBasisPoints, minorUnits, scaleAmount, settle, sumAmounts } from "../src";

it("keeps decimal database values and sub-penny proceeds until settlement", () => {
  const cash = new Money("GBP", "9007199254740991.12345678");
  const left = cash.plus(new Money("GBP", "0.00000001")).minus(cash);
  expect(left.amount.toFixed(8)).toBe("0.00000001");
  expect(left.times(1_000_000).toMinorUnits()).toBe(1);
  expect(() => cash.toMinorUnits()).toThrow("Unsafe");
});

it.each([["-0.005", -0.01], ["0.005", 0.01], ["1.005", 1.01], ["-1.005", -1.01], ["-0.004", 0], ["12.99499999", 12.99]] as const)(
  "settles %s symmetrically", (value, expected) => {
    expect(settle(value)).toBe(expected);
    expect(new Money("EUR", value).settled().amount.eq(expected)).toBe(true);
  },
);

it("requires an explicit exchange before posting a transfer and fee", () => {
  const payment = new Money("USD", "100.10");
  const fee = new Money("GBP", "1.70");
  expect(() => payment.plus(fee)).toThrow("Convert");
  expect(() => payment.minus(fee)).toThrow("Convert");
  expect(() => payment.convert("GBP", 0)).toThrow("exchange rate");
  expect(() => new Money("GBP", Infinity)).toThrow("amount");
  expect(payment.convert("GBP", "0.805").minus(fee).toMinorUnits()).toBe(7888);
});

it("reconciles fractional postings before rounding and reverses negative charges", () => {
  expect(sumAmounts(0.1, 0.2, -0.3)).toBe(0);
  expect(sumAmounts(1, 2, -3, 0.1, 0.2)).toBe(0.3);
  expect(minorUnits(-0.001)).toBe(0);
  expect(applyBasisPoints(201, 50)).toBe(1);
  expect(applyBasisPoints(-201, 5000)).toBe(-101);
  expect(applyBasisPoints(201, 5000)).toBe(101);
});

it("scales a partial allocation before settling and preserves the unallocated remainder", () => {
  const amount = 0.29;
  const half = scaleAmount(amount, 0.5);
  expect(half).toBe(0.145);
  expect(sumAmounts(half, half)).toBe(scaleAmount(amount, 1));
  expect(scaleAmount(amount, 0)).toBe(0);
  expect(scaleAmount(0, 0.5)).toBe(0);
});

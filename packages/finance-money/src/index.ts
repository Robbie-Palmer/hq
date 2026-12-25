import DecimalJs from "decimal.js";

// Isolate financial arithmetic from changes to the global decimal.js configuration.
export const Decimal = DecimalJs.clone({ precision: 40, rounding: DecimalJs.ROUND_HALF_UP });
export type Decimal = DecimalJs;
export type Amount = DecimalJs.Value;
export const currencies = ["GBP", "USD", "EUR"] as const;
export type Currency = (typeof currencies)[number];

// All currently supported currencies settle at two places. Ties go away from zero.
export function settle(value: Amount) {
  const rounded = new Decimal(value).toDecimalPlaces(2);
  return rounded.isZero() ? 0 : rounded.toNumber();
}

export function minorUnits(value: Amount) {
  return wholeUnits(new Decimal(value).times(100));
}

function wholeUnits(value: Decimal) {
  const rounded = value.round();
  if (rounded.isZero()) return 0;
  const units = rounded.toNumber();
  if (!Number.isSafeInteger(units)) throw new RangeError("Unsafe minor units");
  return units;
}

/** Apply a basis-point rate to integer minor units when nearest-unit rounding is required. */
export function applyBasisPoints(units: number, basisPoints: number) {
  return wholeUnits(new Decimal(units).times(basisPoints).div(10_000));
}

/** For operations already normalised to one currency and price basis. */
export function sumAmounts(...amounts: number[]) {
  let first = 0;
  let total: Decimal | undefined;
  for (const amount of amounts) {
    if (amount === 0) continue;
    if (total) total = total.plus(amount);
    else if (first === 0) first = amount;
    else if (first === -amount && Number.isFinite(first)) first = 0;
    else if (Number.isSafeInteger(first) && Number.isSafeInteger(amount) && Number.isSafeInteger(first + amount))
      first += amount;
    else total = new Decimal(first).plus(amount);
  }
  return total?.toNumber() ?? first;
}

export function scaleAmount(amount: number, factor: number) {
  if (amount === 0 || factor === 0) return 0;
  return factor === 1 ? amount : new Decimal(amount).times(factor).toNumber();
}

/** Carry currency and fractional units until settlement. Keep database strings exact on input. */
export class Money {
  readonly amount: Decimal;
  constructor(readonly currency: Currency, amount: Amount) {
    if (!currencies.includes(currency)) throw new RangeError("Unsupported currency");
    this.amount = new Decimal(amount);
    if (!this.amount.isFinite()) throw new RangeError("Invalid monetary amount");
  }

  private sameCurrency(other: Money) {
    if (other.currency !== this.currency)
      throw new RangeError(`Convert ${other.currency} to ${this.currency} before combining amounts`);
    return other.amount;
  }

  plus(other: Money) {
    return new Money(this.currency, this.amount.plus(this.sameCurrency(other)));
  }

  minus(other: Money) {
    return new Money(this.currency, this.amount.minus(this.sameCurrency(other)));
  }

  times(factor: Amount) {
    return new Money(this.currency, this.amount.times(factor));
  }

  convert(to: Currency, targetPerSource: Amount) {
    const rate = new Decimal(targetPerSource);
    if (!rate.isFinite() || !rate.gt(0) || (to === this.currency && !rate.eq(1)))
      throw new RangeError("Invalid exchange rate");
    return new Money(to, this.amount.times(rate));
  }

  settled() {
    return new Money(this.currency, this.amount.toDecimalPlaces(2));
  }

  toMinorUnits() {
    return minorUnits(this.amount);
  }
}

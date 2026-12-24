import { describe, expect, it } from "vitest";
import {
  annualBenchmark,
  performanceHistory,
  replayBenchmark,
} from "../../domain/performanceComparison";

const start = "2018-01-01";
const middle = "2018-01-15";
const end = "2018-02-01";
const balances = [
  { date: start, balance: 100 },
  { date: middle, balance: 150 },
  { date: end, balance: 125 },
];
const flows = [
  { date: middle, amount: 50 },
  { date: end, amount: -25 },
];
const index = balances.map(({ date }) => ({ date, totalReturn: 0 }));

describe("investment benchmark replay", () => {
  it("applies the same deposits and withdrawals, with fees only on invested capital", () => {
    const source = { balances, externalFlows: flows };
    expect(
      replayBenchmark(source, index, start, end, 0).map((p) => p.benchmark),
    ).toEqual([100, 150, 125]);
    const last = replayBenchmark(source, index, start, end, 0.01).at(-1);
    if (!last) throw new Error("Missing last");
    expect(last.feeDrag).toBeGreaterThan(0);
    expect(last.benchmark + last.feeDrag).toBeCloseTo(125);
  });
  it.each([[0], [1], [-1]])("rejects an incomplete benchmark at %i", (i) => {
    const incomplete =
      i === 0 ? index.slice(1) : i === 1 ? [] : index.slice(0, -1);
    expect(
      replayBenchmark(
        { balances, externalFlows: flows },
        incomplete,
        start,
        end,
        0,
      ),
    ).toEqual([]);
  });
  it("shows drawdown and recovery independently of deposits", () => {
    const result = performanceHistory(
      index.map((p, i) => ({ ...p, totalReturn: i === 1 ? -0.3 : 0 })),
      "GBP",
    );
    expect(result[1]?.drawdown).toBeCloseTo(-0.3);
    expect(result.at(-1)?.drawdown).toBe(0);
  });
  it("preserves annual total returns and refuses a missing year", () => {
    expect(
      annualBenchmark([[2018, 0.12]], start, end).at(-1)?.totalReturn,
    ).toBeCloseTo(0.12);
    expect(annualBenchmark([[2018, 0.12]], start, "2019-05-01")).toEqual([]);
  });

  it("nets flows on the same day before checking for overdrawn units", () => {
    const source = {
      balances,
      externalFlows: [
        { date: middle, amount: -150 },
        { date: middle, amount: 200 },
      ],
    };
    const forward = replayBenchmark(source, index, start, end, 0);
    expect(forward.at(-1)?.benchmark).toBe(150);
    source.externalFlows.reverse();
    expect(replayBenchmark(source, index, start, end, 0)).toEqual(forward);
    source.externalFlows.shift();
    expect(replayBenchmark(source, index, start, end, 0)).toEqual([]);
  });

  it("compounds between nearby observations but never across a long gap", () => {
    const source = { balances, externalFlows: [] };
    const prices = [
      { date: start, totalReturn: 0 },
      { date: end, totalReturn: 0.1 },
    ];
    expect(
      replayBenchmark(source, prices, start, end, 0)[1]?.benchmark,
    ).toBeCloseTo(100 * 1.1 ** (14 / 31));
    const late = "2018-05-01";
    expect(
      replayBenchmark(
        source,
        [
          { date: start, totalReturn: 0 },
          { date: late, totalReturn: 0.1 },
        ],
        start,
        end,
        0,
      ),
    ).toEqual([]);
  });
  it("rejects a missing price on a transaction even if the endpoints exist", () => {
    const late = "2018-05-01";
    const source = {
      balances: [
        { date: start, balance: 100 },
        { date: late, balance: 150 },
      ],
      externalFlows: [{ date: middle, amount: 50 }],
    };
    expect(
      replayBenchmark(
        source,
        [
          { date: start, totalReturn: 0 },
          { date: late, totalReturn: 0 },
        ],
        start,
        late,
        0,
      ),
    ).toEqual([]);
  });
  it("requires an exact matching month and an observed CPIH value for real returns", () => {
    const path = [
      { date: start, totalReturn: 0 },
      { date: "2019-01-31", totalReturn: 0.1 },
      { date: "2019-02-01", totalReturn: 0.15 },
    ];
    const history = performanceHistory(path, "GBP");
    expect(history[1]?.rolling).toBeCloseTo(0.1);
    expect(history[1]?.real).toBeLessThan(0.1);
    expect(history[2]?.rolling).toBeUndefined();
    expect(performanceHistory(path, "USD")[1]?.real).toBeUndefined();
    expect(
      performanceHistory(
        [
          { date: "2090-01-01", totalReturn: 0 },
          { date: "2091-01-01", totalReturn: 0.1 },
        ],
        "GBP",
      )[1]?.real,
    ).toBeUndefined();
  });
});

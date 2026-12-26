import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { statementPosition } from "../../domain/fundPositions";
import { vanguardPdf } from "../../domain/vanguardPdf";
import {
  buyContract,
  matchContract,
  regularStatement,
  reviewVanguard,
} from "../../domain/vanguardStatement";
import {
  benefit,
  combined,
  confirmation,
  note,
  statement,
} from "../fixtures/vanguard";

describe("Vanguard wrapper reconciliation", () => {
  it("checks both products separately and links one trade to the cash movement", () => {
    const report = regularStatement(statement);
    expect(report).toMatchObject({
      difference: 1,
      parts: [
        { closing: 5051, cash: 51, transfer: 0 },
        { closing: 10000, transfer: 10000 },
      ],
    });
    const purchase = buyContract(note);
    expect(purchase).toMatchObject({
      order: "2026-01-10",
      trade: "2026-01-11",
      amount: 5000,
    });
    expect(matchContract(report, purchase)).toBe("2026-01-12");
    expect(() =>
      matchContract(report, {
        ...purchase,
        product: "Vanguard Personal Pension",
      }),
    ).toThrow(/unique/);
  });
  it("validates every row when a product contains several funds", () => {
    const text = statement.replace(
      "2.00 £25.00 £50.00",
      "1.00 £25.00 £25.00 Another fund 1,000.00 £0.025 £25.00",
    );
    expect(regularStatement(text).parts[0]?.positions).toMatchObject([
      { fund: "Vanguard Example Fund Accumulation", value: 2500 },
      { fund: "Another fund", units: "1,000.00", value: 2500 },
    ]);
    expect(() => regularStatement(text.replace("1,000", "1,00"))).toThrow();
  });
  it.each([
    ["£50.51\nVanguard", "£50.52\nVanguard"],
    ["-£2.49", "-£2.48"],
    ["£150.52", "£150.53"],
  ])("rejects an unreconciled %s", (before, after) => {
    expect(() => regularStatement(statement.replace(before, after))).toThrow();
  });
});

describe("Vanguard document checks", () => {
  it("rejects oversized and unreadable PDFs without surfacing PDF internals", async () => {
    await expect(
      vanguardPdf(
        new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.pdf"),
      ),
    ).rejects.toThrow("up to 10 MiB");
    await expect(
      vanguardPdf(new File(["private text"], "invalid.pdf")),
    ).rejects.toMatchObject({
      message:
        "Could not read this PDF. Paste its text or choose an unlocked document with selectable text (up to 50 pages).",
    });
  });
  it("matches a credit from a local PDF without retaining the policy number", async () => {
    const bytes = readFileSync(
      new URL("../fixtures/transfer.pdf", import.meta.url),
    );
    const pdf = new File([bytes], "transfer.pdf");
    const { transfer, receipt } = reviewVanguard(
      statement,
      await vanguardPdf(pdf),
    );
    expect(transfer).toEqual({ source: "Example Pensions", amount: 10000 });
    expect(receipt).toBe("2026-01-01");
  });
  it("recognises the PDF reading order of the annual charges summary", () => {
    const text = combined.replace(
      "Total Costs and Charges Account Balance £150.52",
      "Your Annual Costs and Charges Statement Section 1 – Introduction Account Balance £150.52 Total Costs and Charges",
    );
    expect(reviewVanguard(text, "").report?.costs?.total.total).toBe(600);
  });
  it("reconciles annual charges separately from the quarter's cash activity", () => {
    const { report } = reviewVanguard(combined.replaceAll(" ", "\n"), "");
    expect(report?.costs).toMatchObject({
      total: { account: 200, fund: 400, total: 600 },
      parts: [
        { ongoing: 190, trading: 10 },
        { ongoing: 190, trading: 10 },
      ],
    });
    expect(report?.parts[0]?.closing).toBe(5051);
  });
  it("uses dated balance rows and reconciles contributions, transfers, losses and withdrawals", () => {
    expect(reviewVanguard(benefit, "").benefit).toMatchObject({
      closing: { date: "2026-04-05", amount: 1100000 },
      growth: -2500,
      illustration: {
        date: "2050-05-01",
        pot: 2300000,
        income: 123400,
        growth: "3.50%",
        inflation: "2.00%",
      },
    });
  });
  it("links one receipt without returning the policy number or inferring a sale date", () => {
    const report = reviewVanguard(statement, confirmation);
    expect(report.transfer).toEqual({
      source: "Example Pensions",
      amount: 10000,
    });
    expect(report.receipt).toBe("2026-01-01");
    expect(
      reviewVanguard(confirmation.replace("EX01234", "REDACTED"), "").receipt,
    ).toBeUndefined();
  });
  it.each([
    ["truncated total", statement.replace("£150.52", "£150.529"), ""],
    ["truncated cash", statement.replace("£0.01 £0.51", "£0.01 £0.512"), ""],
    ["misplaced comma", statement.replace("2.00 £25.00", "2,.00 £25.00"), ""],
    ["invalid unit price", note.replace("£25.", "£2,5."), ""],
    ["zero units", note.replace("2.0000", "0"), ""],
    ["extra precision", note.replace("£50.00", "£50.001"), ""],
    [
      "partial row",
      statement.replace("Cash account", "Unknown fund Cash account"),
      "",
    ],
    ["reordered columns", combined.replace("On-going", "Transactional"), ""],
    ["wrong annual rate", combined.replace("0.37%", "0.77%"), ""],
    [
      "wrong reduction",
      combined.replace(
        "ISA Costs",
        "Costs and charges have reduced this investment from £157.52 to £150.52. This is a reduction of £6.00. ISA Costs",
      ),
      "",
    ],
    [
      "duplicate cash",
      statement.replace(
        "£0.51\nActivity",
        "£0.51\nCash account - - £0.91\nActivity",
      ),
      "",
    ],
    [
      "duplicate transfer summary",
      statement.replace(
        "Cash for transfer",
        "Cash for transfer of NPR £100.00 Cash for transfer",
      ),
      confirmation,
    ],
    ["conflicting note fields", statement, `${note} Amount invested: £60.00`],
    ["changed charges", combined.replace("£1.90", "£1.91"), ""],
    [
      "swapped product charges",
      combined.replace("Account Balance £50.51", "Account Balance £100.00"),
      "",
    ],
    [
      "different period",
      statement.replace("Product Value on 1", "Product Value on 2"),
      "",
    ],
    [
      "wrong product",
      statement.replace("for your ISA", "for your Vanguard Personal Pension"),
      "",
    ],
    ["mistyped quantity", statement.replace("2.00 £25.00", "8.00 £25.00"), ""],
    ["changed year end", benefit.replace("on 5 April", "on 6 April"), ""],
    ["missing movement", benefit.replace("£125", "£0"), ""],
    [
      "mismatched scheme",
      statement,
      confirmation.replace("from Example", "from Other"),
    ],
    ["different amount", statement, confirmation.replace("£100", "£101")],
    [
      "two receipts",
      `${statement}\n03/01/2026 Deposit via direct credit £100.00 £100.00\n04/01/2026 Payment -£100.00 £0.00`,
      confirmation,
    ],
    ["two documents in one box", `${statement}\n${benefit}`, ""],
  ])("blocks %s", (_, first, second) => {
    expect(() => reviewVanguard(first, second)).toThrow();
  });
});

it("keeps ISA and SIPP statement values distinct and rejects the wrong fund", () => {
  const source = {
    householdId: "da740b80-1384-4962-9de0-deeb8c46d432",
    sourceId: "account-example",
  };
  const text = statement.replaceAll(
    "Example Fund",
    "FTSE Global All Cap Index Fund",
  );
  expect(statementPosition(text, source, "isa")).toMatchObject({
    difference: 1,
    position: {
      date: "2026-03-31",
      units: 2,
      cashMinor: 51,
      closingMinor: 5051,
    },
  });
  expect(statementPosition(text, source, "pension").position).toMatchObject({
    units: 4,
    cashMinor: 0,
    closingMinor: 10000,
  });
  expect(() => statementPosition(statement, source, "isa")).toThrow(
    /Global All Cap/,
  );
});

describe("Vanguard review safeguards", () => {
  const activityHeading =
    "Transaction date Transaction details Cash amount Cash balance";
  const reduction =
    "Costs and charges have reduced this investment from £156.52 to £150.52. This is a reduction of £6.00.";
  const withReduction = combined.replace("ISA Costs", `${reduction} ISA Costs`);

  it.each([
    "Junior ISA",
    "Lifetime ISA",
    "Other ISA",
    "Junior (Cash) ISA",
    "NonISA",
    "Other Vanguard Personal Pension",
  ])(
    "rejects unsupported %s disclosures even when their figures agree",
    (label) => {
      const product = label.endsWith("Pension")
        ? "Vanguard Personal Pension"
        : "ISA";
      const text = combined.replace(
        `${product} Costs and Charges Disclosure`,
        `${label} Costs and Charges Disclosure`,
      );
      expect(() => regularStatement(text)).toThrow(/disclosure heading/);
    },
  );

  it("rejects an additional unknown disclosure", () => {
    expect(() =>
      regularStatement(
        `${combined} General Account Costs and Charges Disclosure`,
      ),
    ).toThrow(/disclosure heading/);
  });

  it("recognises complete headings after the annual section title and explanatory text", () => {
    const text = combined
      .replace("ISA Costs", "Section 2 – Annual Cost & Charges isa Costs")
      .replace(
        "Vanguard Personal Pension Costs",
        "The change may be less than this amount. Vanguard Personal Pension Costs",
      );
    expect(regularStatement(text)).toEqual(regularStatement(combined));
  });

  it("normalises product labels without changing the reported products", () => {
    const mixed = combined
      .replaceAll("ISA", "isa")
      .replaceAll("Vanguard Personal Pension", "VANGUARD PERSONAL PENSION");
    expect(regularStatement(mixed)).toEqual(regularStatement(combined));
    expect(reviewVanguard(mixed, note.replace("ISA", "isa")).posted).toBe(
      "2026-01-12",
    );
  });

  it.each([
    statement.replace("ISA £", "Junior ISA £"),
    statement.replace("Account total", "Other £0.00 £0.01 Account total"),
    statement.replace("Account total", "isa £0.00 £0.00 Account total"),
    statement.replace("Your ISA summary", "Your General Account summary"),
    statement.replace(
      "Your ISA summary",
      "Your vanguard personal pension summary",
    ),
    benefit.replace("sent £11,000", "sent £11,000-"),
    benefit.replace("£10,000", "£10,000x"),
    benefit.replace("£125", "£125-"),
    withReduction.replace("reduction of £6.00.", "reduction of £6.009."),
  ])(
    "rejects unsupported rows, inconsistent sections and truncated amounts (case %#)",
    (input) => {
      expect(() => reviewVanguard(input, "")).toThrow();
    },
  );

  it("checks both endpoints of independently rounded units and prices", () => {
    const value = (amount: number) =>
      regularStatement(
        statement.replace(
          "2.00 £25.00 £50.00",
          "2 £2 £" +
            amount.toFixed(2) +
            " Another fund 1.00 £" +
            (50 - amount).toFixed(2) +
            " £" +
            (50 - amount).toFixed(2),
        ),
      );
    for (const amount of [2, 2.24, 6.26])
      expect(() => value(amount)).toThrow(/Units and price/);
    for (const amount of [2.25, 4, 6.25])
      expect(value(amount).parts[0]?.closing).toBe(5051);
  });

  it("reconciles the printed annual reduction and spaced footnotes", () => {
    expect(
      regularStatement(withReduction.replaceAll("Costs[4]", "Costs [4]")).costs
        ?.total.total,
    ).toBe(600);
  });

  it("reconciles an investment gain as well as a loss", () => {
    const gain = benefit
      .replace("down by £25", "up by £25")
      .replaceAll("£11,000", "£11,050");
    expect(reviewVanguard(gain, "").benefit?.growth).toBe(2500);
  });

  it.each([
    ["", /document first/],
    [statement.replace("1 January", "32 January"), /dates on the statement/],
    [statement.replace("£50.51", "£5,0.51"), /printed GBP/],
    [
      statement.replace("investments at 31", "investments at 30"),
      /valuation dates/,
    ],
    [statement.replace(activityHeading, ""), /investments and activity/],
    [
      statement.replace(activityHeading, activityHeading.repeat(2)),
      /Duplicate activity/,
    ],
    [
      statement.replace("Cash account - - £0.51", "Cash account - - £0.50"),
      /final cash/,
    ],
    [
      statement.replace(
        "Your ISA summary",
        "Your ISA summary Your ISA summary",
      ),
      /investments and activity|duplicate product/,
    ],
    [`${statement}\nYour ISA summary`, /duplicate product/],
    [`${statement}\n${statement}`, /one Regular Statement/],
    [
      combined.split("Total Costs and Charges")[0] ?? "",
      /annual charges pages/,
    ],
    [combined.replace("£6.00", "£6.01"), /do not add up/],
    [
      combined.replace("Account Balance £150.52", "Account Balance £150.51"),
      /every product/,
    ],
    [
      combined.replace(
        "ISA Costs and Charges Disclosure",
        "Vanguard Personal Pension Costs and Charges Disclosure",
      ),
      /Missing charges/,
    ],
    [
      combined.replace("£2.00 0.12%", "£2.01 0.12%").replace("£6.00", "£6.01"),
      /Product charges/,
    ],
    [
      withReduction.replace("reduction of £6.00", "reduction of £5.99"),
      /stated reduction/,
    ],
    [benefit.replace("1 May 2050", "1 May 2025"), /illustration date/],
    [note.replace("ISA -", "Junior ISA -"), /one buy contract/],
    [note.replace("11 Jan", "32 Jan"), /dates on the contract/],
    [note.replace("11 Jan", "9 Jan"), /contract dates/],
    [note.replace("£50.00", "£50.10"), /unit price/],
  ] as const)("rejects inconsistent records (%#)", (document, message) => {
    expect(() => reviewVanguard(document, "")).toThrow(message);
  });
});

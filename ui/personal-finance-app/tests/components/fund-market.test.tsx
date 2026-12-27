import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  DemoSession,
  FundSession,
  useDemoSession,
} from "../../components/demo-session";
import { FundHistory } from "../../components/fund-history";
import { UnitValuation } from "../../components/fund-market";
import { PortfolioExposure } from "../../components/portfolio-exposure";
import { PortfolioExposureChart } from "../../components/portfolio-exposure-chart";
import { buildAccountReadModel } from "../../domain/assetTrackerViews";
import { defaultFund } from "../../domain/fundCatalogue";

const market = {
  isin: "GB00BD3RZ582",
  priceStatus: "available",
  holdingsStatus: "available",
  prices: [
    { date: "2026-10-01", price: 10.25 },
    { date: "2026-10-02", price: 11.5 },
  ],
  holdingsDate: "2026-09-30",
  weights: [
    { dimension: "holding", label: "Example", weight: 0.2 },
    { dimension: "sector", label: "Technology", weight: 0.4 },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function stubResizeObserver() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

function FundSessionMode() {
  const demo = useDemoSession();
  return demo === undefined ? (
    <p>Checking</p>
  ) : demo === null ? (
    <p>Private</p>
  ) : (
    <p>Demo</p>
  );
}

it.each([
  [null, "Demo"],
  [{ session: { id: "session" }, user: { id: "user" } }, "Private"],
] as const)(
  "selects the fund data mode from the session probe",
  async (session, mode) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(session)),
    );
    render(
      <FundSession>
        <FundSessionMode />
      </FundSession>,
    );
    expect(screen.getByText("Checking")).toBeInTheDocument();
    expect(await screen.findByText(mode)).toBeInTheDocument();
  },
);

it("uses private mode when the session probe fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 503 })),
  );
  render(
    <FundSession>
      <FundSessionMode />
    </FundSession>,
  );
  expect(await screen.findByText("Private")).toBeInTheDocument();
});

it("keeps an authenticated deployment private when its session route returns 404", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 404 })),
  );
  render(
    <FundSession>
      <FundSessionMode />
    </FundSession>,
  );
  expect(await screen.findByText("Private")).toBeInTheDocument();
});

it("uses demo mode in the standalone export without probing a session", async () => {
  vi.stubEnv("NEXT_PUBLIC_FINANCE_STANDALONE", "true");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(
    <FundSession>
      <FundSessionMode />
    </FundSession>,
  );
  expect(await screen.findByText("Demo")).toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});

function exposureResult(count: number) {
  return {
    total: count,
    unknown: 0,
    unknownFrom: undefined,
    groups: Array.from({ length: count }, (_, index) => ({
      name: `Holding ${index + 1}`,
      amount: 1,
      from: new Map([["Account", 1]]),
    })),
  };
}

it("keeps an active breakdown search available when results shrink", () => {
  const props = {
    currency: "GBP" as const,
    dimension: "holding" as const,
  };
  const { rerender } = render(
    <PortfolioExposureChart {...props} result={exposureResult(13)} />,
  );
  fireEvent.change(screen.getByLabelText("Search breakdown"), {
    target: { value: "missing" },
  });
  expect(screen.getByText("No matching results.")).toBeInTheDocument();

  rerender(<PortfolioExposureChart {...props} result={exposureResult(12)} />);
  const search = screen.getByLabelText("Search breakdown");
  expect(search).toHaveValue("missing");
  fireEvent.change(search, { target: { value: "" } });
  expect(screen.queryByLabelText("Search breakdown")).toBeNull();
  expect(screen.getByText("Holding 1")).toBeInTheDocument();
});

it("explores fund holdings and valuations without requesting private data in the demo", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(
    <DemoSession>
      <PortfolioExposure
        householdId="11111111-1111-4111-8111-111111111111"
        currency="GBP"
        data={{
          date: "2026-06-30",
          missing: [],
          sources: [
            { id: "isa", name: "ISA", assetType: "stocks", amount: 500 },
          ],
        }}
      />
      <UnitValuation existing apply={vi.fn()} />
    </DemoSession>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Holdings" }));
  expect(await screen.findByLabelText("Search fund catalogue")).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
});

it("explains how to add a breakdown without a price feed for linked accounts", async () => {
  const householdId = "11111111-1111-4111-8111-111111111111";
  const sources = ["ISA", "Pension"].map((id) => ({
    id,
    name: id,
    assetType: "stocks" as const,
    amount: 500,
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("fund-catalogue"))
        return Response.json({
          revision: 1,
          entries: [defaultFund],
          allocations: sources.map(({ id }) => ({
            householdId,
            sourceId: id,
            isin: market.isin,
            basisPoints: 10000,
          })),
        });
      if (url.endsWith("personal-disclosure"))
        return Response.json({ snapshot: null, revision: null });
      return Response.json({
        isin: market.isin,
        priceStatus: "unconfigured",
        holdingsStatus: "unconfigured",
        prices: [],
        weights: [],
        holdingsDate: null,
      });
    }),
  );
  render(
    <PortfolioExposure
      householdId={householdId}
      currency="GBP"
      data={{ date: "2026-06-30", missing: [], sources }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Holdings" }));
  expect(
    await screen.findByText(/Import one holdings spreadsheet/),
  ).toBeVisible();
  expect(screen.queryByText(/provider key|No price|EODHD/i)).toBeNull();
});

it("uses dated quotes and applies a manual override only on request", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(market)),
  );
  const apply = vi.fn();
  render(<UnitValuation existing apply={apply} />);
  await screen.findByText(/£11.5 per unit/);
  fireEvent.change(screen.getByLabelText("Units held"), {
    target: { value: "2.5" },
  });
  expect(screen.getByText("£28.75")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Price date"), {
    target: { value: "2026-10-01" },
  });
  expect(screen.getByText("£25.63")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Unit price (£)"), {
    target: { value: "12" },
  });
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Use in comparison" }));
  expect(apply).toHaveBeenCalledWith("30.00");
});

it("requests only the share class when expanding an identified investment and shows partial coverage", async () => {
  const fetcher = vi.fn(async (url: string) =>
    Response.json(
      url.endsWith("personal-disclosure")
        ? { snapshot: null, revision: null }
        : market,
    ),
  );
  vi.stubGlobal("fetch", fetcher);
  render(
    <PortfolioExposure
      currency="GBP"
      data={{
        date: "2026-08-01",

        missing: [],

        sources: [
          {
            id: "instrument-private",
            name: "Private holding",
            assetType: "stocks",
            instrument: true,
            symbol: market.isin,
            amount: 500,
          },
        ],
      }}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Holdings" }));
  await screen.findByText("Example");
  expect(fetcher).toHaveBeenCalledWith(
    "/api/finance/v1/funds/GB00BD3RZ582",
    expect.objectContaining({ credentials: "same-origin" }),
  );
  expect(screen.getByText(/20.0% classified/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Sector" }));
  expect(screen.getByText("Technology")).toBeInTheDocument();
  expect(screen.getByText(/40.0% classified/)).toBeInTheDocument();
});

it("keeps provider exposure unknown when the saved holdings check fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("fund-catalogue"))
        return Response.json({ revision: 0, entries: [], allocations: [] });
      if (url.endsWith("personal-disclosure"))
        return new Response(null, { status: 503 });
      return Response.json(market);
    }),
  );
  render(
    <PortfolioExposure
      currency="GBP"
      data={{
        date: "2026-08-01",
        missing: [],
        sources: [
          {
            id: "private",
            name: "My fund",
            assetType: "stocks",
            instrument: true,
            symbol: market.isin,
            amount: 500,
          },
        ],
      }}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Holdings" }));
  await screen.findByText("Could not check your saved holdings.");
  expect(screen.queryByText("Example")).toBeNull();
  expect(screen.getByText(/0.0% classified/)).toBeInTheDocument();
});

it("prefers saved weights even after a provider refresh and can revert to the feed", async () => {
  const snapshot = {
    date: "2026-08-31",
    holdings: [
      {
        name: "Private constituent",
        weight: 0.98,
        sector: null,
        country: null,
      },
    ],
  };
  let revision = "a".repeat(64);
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === "PUT") {
      if (JSON.parse(String(init.body)).expectedRevision !== revision)
        return Response.json({ error: "stale" }, { status: 400 });
      return Response.json({ saved: true, revision: "c".repeat(64) });
    }
    return Response.json(
      url.endsWith("personal-disclosure") ? { snapshot, revision } : market,
    );
  });
  vi.stubGlobal("fetch", fetcher);
  render(
    <PortfolioExposure
      currency="GBP"
      data={{
        date: "2026-08-01",

        missing: [],

        sources: [
          {
            id: "private",
            name: "My fund",
            assetType: "stocks",
            instrument: true,
            symbol: market.isin,
            amount: 500,
          },
        ],
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Holdings" }));
  await screen.findByText(/Newer provider data/);
  expect(screen.getByText("Private constituent")).toBeInTheDocument();
  expect(screen.getByText(/98.0% classified/)).toBeInTheDocument();
  fireEvent.click(screen.getByText("Import holdings (Vanguard XLSX or CSV)"));
  // A second tab changes the holdings without changing the reporting date.
  revision = "b".repeat(64);
  snapshot.holdings = snapshot.holdings.map((holding) => ({
    ...holding,
    name: "Revised constituent",
  }));
  const remove = screen.getByText("Remove my saved holdings");
  fireEvent.click(remove);
  const reload = await screen.findByText("Reload holdings");
  expect(remove).toBeDisabled();
  fireEvent.click(reload);
  await screen.findByText("Revised constituent");
  fireEvent.click(screen.getByText("Remove my saved holdings"));
  await screen.findByText("Example");
  expect(fetcher).toHaveBeenCalledWith(
    "/api/finance/v1/funds/GB00BD3RZ582/personal-disclosure",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ expectedRevision: revision, snapshot: null }),
    }),
  );
});

it("compares whole portfolio, cash and the selected fund without changing saved balances", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.endsWith("personal-disclosure")
          ? { snapshot: null, revision: null }
          : market,
      ),
    ),
  );
  render(
    <PortfolioExposure
      currency="GBP"
      data={{
        date: "2026-10-02",
        missing: [],
        sources: [
          {
            id: "home",
            assetType: "property",
            name: "House",
            propertyCurrency: "GBP",
            amount: 500,
          },
          {
            id: "bank",
            assetType: "cash",
            cashCurrency: "USD",
            name: "Travel",
            amount: 100,
          },
          {
            id: "fund",
            assetType: "stocks",
            instrument: true,
            symbol: market.isin,
            name: "Pension",
            amount: 400,
          },
        ],
      }}
    />,
  );
  const scope = screen.getByLabelText("Portfolio scope");
  expect(screen.getByText("Property equity")).toBeInTheDocument();
  expect(screen.getByText("50.0%")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Holdings" }));
  await screen.findByText("Example");
  expect(screen.getByText("8.0%")).toBeInTheDocument();
  fireEvent.change(scope, { target: { value: "fund" } });
  expect(screen.getByText("20.0%")).toBeInTheDocument();
  fireEvent.change(scope, { target: { value: "cash" } });
  expect(screen.getByText("USD")).toBeInTheDocument();
  expect(screen.getByText("100.0%")).toBeInTheDocument();
  fireEvent.change(scope, { target: { value: "financial" } });
  expect(screen.getByText("£500")).toBeInTheDocument();
  expect(screen.getByText("What’s unclassified?")).toBeInTheDocument();
});

it("finds a private fund, previews without assets, then saves only its share and restores it on reload", async () => {
  const entry = {
    isin: "IE00BK5BQT80",
    name: "Workplace choice",
    category: "Equity",
    policy: "accumulation",
    hedging: "unspecified",
    costBps: 19,
    costDate: "2025-01-31",
    reportDate: "2025-02-01",
  };
  let catalogue = { revision: 1, entries: [entry], allocations: [] };
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("fund-catalogue")) {
      if (init.method === "PUT")
        catalogue = { ...JSON.parse(String(init.body)), revision: 2 };
      return Response.json(catalogue);
    }
    return Response.json({
      revision: url.includes(entry.isin) ? "c".repeat(64) : null,
      snapshot: url.includes(entry.isin)
        ? {
            date: "2025-06-30",
            holdings: [
              {
                name: "Example constituent",
                weight: 0.4,
                sector: null,
                country: "US",
              },
            ],
          }
        : null,
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const app = (
    <PortfolioExposure
      householdId="11111111-1111-4111-8111-111111111111"
      currency="GBP"
      data={{
        date: "2026-06-30",
        missing: [],
        sources: [
          { id: "account-a", name: "Work", assetType: "stocks", amount: 1000 },
        ],
      }}
    />
  );
  const { unmount } = render(app);
  await screen.findByRole("option", { name: /Workplace choice/ });
  fireEvent.change(screen.getByLabelText("Search fund catalogue"), {
    target: { value: "work equity" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Workplace choice/ }));
  await screen.findByText("Example constituent");
  expect(screen.getByText(/Fund preview/)).toBeVisible();
  expect(screen.getByLabelText("SIPP fund fee (%/yr)")).toHaveValue(0.19);
  fireEvent.click(screen.getByText("Compare a partial transfer to a SIPP"));
  for (const [label, value] of [
    ["Partial transfer (£)", "10000"],
    ["Workplace total fee (%/yr)", "0.19"],
    ["Years after transfer", "1"],
    ["Workplace growth before fees (%/yr)", "4"],
    ["SIPP growth before fees (%/yr)", "6"],
  ] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  expect(screen.getByText(/SIPP £199.62 ahead/)).toBeVisible();
  expect(screen.getByText("4.00% annual growth before fees")).toBeVisible();
  fireEvent.click(screen.getByText(/Allocate Workplace choice/));
  fireEvent.change(screen.getByLabelText("Share of Work (%)"), {
    target: { value: "60" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save share" }));
  await screen.findByText("£600");
  expect(catalogue.allocations).toEqual([
    expect.objectContaining({
      sourceId: "account-a",
      basisPoints: 6000,
      isin: entry.isin,
    }),
  ]);
  unmount();
  render(app);
  fireEvent.change(screen.getByLabelText("Portfolio scope"), {
    target: { value: "investments" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Holdings" }));
  await screen.findByText("Example constituent");
  expect(
    screen.getByText("Example constituent").closest("summary"),
  ).toHaveTextContent("£240");
  expect(fetcher.mock.calls.some(([url]) => url.endsWith(entry.isin))).toBe(
    false,
  );
});

it("shows unit prices while the tracker loads and preserves calendar dates", async () => {
  vi.stubEnv("TZ", "America/New_York");
  stubResizeObserver();
  const pending = new Promise<Response>(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith(market.isin) ? Response.json(market) : pending,
    ),
  );
  render(<FundHistory householdId="household" accounts={[]} />);
  expect(screen.getByText("Loading prices…")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Unit price" }));
  expect(await screen.findByText("2 Oct 26")).toBeInTheDocument();
  expect(screen.queryByText("Loading prices…")).toBeNull();
});

it("keeps a private SIPP separate from an aggregate pension and stops estimates after a transfer", async () => {
  const householdId = "11111111-1111-4111-8111-111111111111";
  const account = {
    id: "pot",
    name: "Pension",
    provider: "Multiple providers",
    currency: "GBP" as const,
    assetType: "stocks" as const,
    expectedAnnualReturn: 0.05,
    isOpen: true,
    latestBalance: 1000,
    latestSnapshotDate: "2026-10-01",
    cagr: null,
    createdAt: "2026-10-01",
    snapshots: [{ date: "2026-10-01", balance: 1000 }],
    capitalFlows: [],
    netContributed: null,
    gainLoss: null,
  };
  stubResizeObserver();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("fund-catalogue"))
        return Response.json({
          revision: 1,
          entries: [defaultFund],
          allocations: [],
          positions: [
            {
              householdId,
              sourceId: "account-pot",
              isin: market.isin,
              date: "2026-10-01",
              units: 5,
              cashMinor: 12,
              closingMinor: 5137,
            },
          ],
        });
      return Response.json({
        ...market,
        isin: url.split("/").at(-1),
        prices: [...market.prices, { date: "2026-10-03", price: 12 }],
      });
    }),
  );
  const { rerender } = render(
    <FundHistory householdId={householdId} accounts={[account]} />,
  );
  expect(
    await screen.findByText(/VUAG/, { selector: "p" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "My valuations" }));
  expect(await screen.findByText("£60.12")).toBeInTheDocument();
  expect(screen.getByText("£1,000.00")).toBeInTheDocument();
  expect(screen.getByText(/Only the Vanguard SIPP/)).toBeInTheDocument();
  const transferred = buildAccountReadModel(
    {
      id: "pot",
      name: "Pension",
      provider: "Multiple providers",
      currency: "GBP",
      assetType: "stocks",
      taxWrapper: "pension",
      expectedAnnualReturn: 0.05,
      createdAt: "2026-10-01",
    },
    [{ accountId: "pot", date: "2026-10-01", balance: 1000 }],
    [
      {
        id: "deposit",
        date: "2026-10-02",
        toAccountId: "pot",
        amount: 100,
      },
    ],
  ).detail;
  rerender(<FundHistory householdId={householdId} accounts={[transferred]} />);
  expect(screen.queryByText("£60.12")).toBeNull();
  expect(screen.getByText(/A later cash movement/)).toBeInTheDocument();
  fireEvent.keyDown(
    screen.getByRole("slider", { name: "My valuations start" }),
    { key: "ArrowRight" },
  );
  expect(
    screen.getByText("No observations available yet."),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Full range" }));
  expect(screen.getByText("£1,000.00")).toBeInTheDocument();
});

it("allows a first SIPP position for a partially allocated pension", async () => {
  const householdId = "11111111-1111-4111-8111-111111111111";
  stubResizeObserver();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("fund-catalogue"))
        return Response.json({
          revision: 1,
          entries: [defaultFund],
          allocations: [
            {
              householdId,
              sourceId: "account-pot",
              isin: market.isin,
              basisPoints: 6000,
            },
          ],
          positions: [],
        });
      return Response.json({ ...market, isin: url.split("/").at(-1) });
    }),
  );
  render(
    <FundHistory
      householdId={householdId}
      accounts={[
        {
          id: "pot",
          name: "Aggregate pension",
          provider: "Multiple providers",
          currency: "GBP",
          assetType: "stocks",
          taxWrapper: "pension",
          expectedAnnualReturn: 0.05,
          isOpen: true,
          latestBalance: 1000,
          latestSnapshotDate: "2026-10-01",
          cagr: null,
          createdAt: "2026-10-01",
          snapshots: [{ date: "2026-10-01", balance: 1000 }],
          capitalFlows: [],
          netContributed: null,
          gainLoss: null,
        },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "My valuations" }));
  expect(
    await screen.findByText("Vanguard SIPP · units and cash"),
  ).toBeInTheDocument();
  expect(screen.getByText("Enter units and cash manually")).toBeInTheDocument();
});

it("reviews and replaces a manually entered ISA position", async () => {
  const householdId = "11111111-1111-4111-8111-111111111111";
  const account = {
    id: "isa",
    name: "Investments",
    provider: "Vanguard",
    currency: "GBP" as const,
    assetType: "stocks" as const,
    taxWrapper: "isa" as const,
    expectedAnnualReturn: 0.05,
    isOpen: true,
    latestBalance: 1000,
    latestSnapshotDate: "2026-10-01",
    cagr: null,
    createdAt: "2026-10-01",
    snapshots: [{ date: "2026-10-01", balance: 1000 }],
    capitalFlows: [],
    netContributed: null,
    gainLoss: null,
  };
  const position = {
    householdId,
    sourceId: "account-isa",
    isin: market.isin,
    date: "2026-10-01",
    units: 5,
    cashMinor: 12,
    closingMinor: 5137,
  };
  let saved: Record<string, unknown> | undefined;
  stubResizeObserver();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("fund-catalogue")) {
        if (init?.method === "PUT") {
          saved = JSON.parse(String(init.body));
          return Response.json({ revision: 2 });
        }
        return Response.json({
          revision: 1,
          entries: [defaultFund],
          allocations: [],
          positions: [position],
        });
      }
      return Response.json({ ...market, isin: url.split("/").at(-1) });
    }),
  );
  render(<FundHistory householdId={householdId} accounts={[account]} />);
  fireEvent.click(screen.getByRole("button", { name: "My valuations" }));
  await screen.findByText("Vanguard ISA · units and cash");
  fireEvent.click(screen.getByText("Enter units and cash manually"));
  for (const [label, value] of [
    ["Date", "2026-10-01"],
    ["Units", "6"],
    ["Cash (£)", "1.23"],
  ] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Review position" }));
  expect(screen.getByText(/This replaces 5 units/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByText(/This replaces 5 units/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review position" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm and replace position" }),
  );
  expect(
    await screen.findByText("Saved to your private catalogue."),
  ).toBeInTheDocument();
  expect(saved).toMatchObject({
    positions: [
      {
        ...position,
        units: 6,
        cashMinor: 123,
        closingMinor: null,
      },
    ],
  });
});

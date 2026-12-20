import { fireEvent, render, screen, within } from "@testing-library/react";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { AccountBalanceChart } from "@/app/_projects/personal-finance-app/components/account-balance-chart";
import { AssetAllocationChart } from "@/app/_projects/personal-finance-app/components/asset-allocation-chart";
import type { AccountDetailView } from "@/app/_projects/personal-finance-app/domain";

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  BarChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Bar: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Cell: () => null,
  LineChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Line: () => null,
  CartesianGrid: () => null,
  ReferenceLine: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: ({
    content,
  }: {
    content: ReactElement<{ active?: boolean; payload?: unknown[] }>;
  }) => (
    <div data-testid="tooltip">
      {cloneElement(content, { active: false })}
      {cloneElement(content, {
        active: true,
        payload: [
          { payload: { date: "2026-02-01", balance0: 0, balance1: 250 } },
        ],
      })}
    </div>
  ),
  Legend: () => null,
}));

describe("overview charts", () => {
  it("gives the allocation chart an accessible data equivalent", () => {
    render(
      <AssetAllocationChart
        currency="GBP"
        data={[
          { assetType: "cash", total: 12_500 },
          { assetType: "debt", total: -2_000 },
        ]}
      />,
    );

    expect(
      screen.getByRole("img", { name: "Net worth composition by asset type" }),
    ).toBeVisible();
    const table = screen.getByRole("table", {
      name: "Net worth composition by asset type",
    });
    expect(table).toHaveTextContent("Cash");
    expect(table).toHaveTextContent("£12,500");
    expect(table).toHaveTextContent("Debt");
  });

  it("gives account history an accessible data equivalent and empty state", () => {
    const account = {
      id: "cash",
      name: "Current account",
      currency: "GBP",
      snapshots: [{ date: "2026-01-31", balance: 1_250 }],
    } as AccountDetailView;
    const { rerender } = render(<AccountBalanceChart accounts={[account]} />);

    expect(
      screen.getByRole("img", { name: "Account balances over time" }),
    ).toBeVisible();
    fireEvent.click(screen.getByText("View balance data"));
    expect(
      screen.getByRole("table", { name: "Account balances over time" }),
    ).toHaveTextContent("£1,250.00");

    rerender(<AccountBalanceChart accounts={[]} />);
    expect(
      screen.getByText("Record an account balance to start its history."),
    ).toBeVisible();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("separates identically named accounts, including IDs that collide with chart fields", () => {
    const accounts = [
      {
        id: "date",
        name: "ISA",
        provider: "First Bank",
        currency: "GBP",
        snapshots: [
          { date: "2026-02-01", balance: 0 },
          { date: "2026-01-01", balance: 100 },
        ],
      },
      {
        id: "nested.key",
        name: "ISA",
        provider: "Second Bank",
        currency: "USD",
        snapshots: [{ date: "2026-02-01", balance: 250 }],
      },
      {
        id: "cash",
        name: "Savings",
        provider: "Bank",
        currency: "GBP",
        snapshots: [{ date: "2026-01-01", balance: 300 }],
      },
    ] as AccountDetailView[];
    render(<AccountBalanceChart accounts={accounts} />);
    const tooltip = screen.getByTestId("tooltip");
    expect(tooltip).toHaveTextContent("First Bank");
    expect(tooltip).toHaveTextContent("£0.00");
    expect(tooltip).toHaveTextContent("Second Bank");
    expect(tooltip).toHaveTextContent("$250.00");
    expect(tooltip).not.toHaveTextContent("Savings");
    fireEvent.click(screen.getByText("View balance data"));
    const rows = within(screen.getByRole("table")).getAllByRole("row");
    expect(rows[0]).toHaveTextContent("ISA · First Bank");
    expect(rows[0]).toHaveTextContent("ISA · Second Bank");
    expect(rows[1]).toHaveTextContent(
      "2026-01-01£100.00No balance recorded£300.00",
    );
    expect(rows[2]).toHaveTextContent("2026-02-01£0.00");
    expect(rows[2]).toHaveTextContent("$250.00No balance recorded");
  });

  it("only intercepts chart gestures when the balance list overflows", () => {
    const account = {
      id: "cash",
      name: "Cash",
      currency: "GBP",
      snapshots: [{ date: "2026-02-01", balance: 0 }],
    } as AccountDetailView;
    const selectDate = vi.fn();
    render(
      <section
        aria-label="Portfolio"
        onMouseMove={selectDate}
        onTouchMove={selectDate}
        onFocus={selectDate}
      >
        <AccountBalanceChart accounts={[account]} />
      </section>,
    );
    const panel = screen.getByRole("tooltip", {
      name: "Account balances on 2026-02-01",
    });
    Object.defineProperty(panel, "clientHeight", { value: 320 });
    fireEvent.mouseMove(panel);
    fireEvent.touchMove(panel);
    expect(selectDate).toHaveBeenCalledTimes(2);

    Object.defineProperty(panel, "scrollHeight", { value: 560 });
    fireEvent.mouseMove(panel);
    fireEvent.touchMove(panel);
    fireEvent.focus(panel);
    expect(selectDate).toHaveBeenCalledTimes(2);
  });

  it("explains when the allocation chart has no data", () => {
    render(<AssetAllocationChart currency="GBP" data={[]} />);

    expect(
      screen.getByText(/record a balance to see how net worth is split/),
    ).toBeVisible();
    expect(screen.queryByRole("img")).toBeNull();
  });
});

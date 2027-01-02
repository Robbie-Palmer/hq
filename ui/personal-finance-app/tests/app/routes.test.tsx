import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import AccountsPage from "@/personal-finance-app/app/assettracker/accounts/page";
import CashFlowPage from "@/personal-finance-app/app/assettracker/cash-flow/page";
import DecisionsPage from "@/personal-finance-app/app/assettracker/decisions/page";
import HistoryPage from "@/personal-finance-app/app/assettracker/history/page";
import ImportsPage from "@/personal-finance-app/app/assettracker/imports/page";
import IncomePage from "@/personal-finance-app/app/assettracker/income/page";
import MortgagePage from "@/personal-finance-app/app/assettracker/mortgage/page";
import PlanningPage from "@/personal-finance-app/app/assettracker/planning/page";
import SettingsPage from "@/personal-finance-app/app/assettracker/settings/page";

vi.mock("@/personal-finance-app/components/accounts-route", () => ({
  AccountsRoute: () => <h1>Accounts</h1>,
}));

vi.mock("@/personal-finance-app/components/history-route", () => ({
  HistoryRoute: () => <h1>Portfolio history</h1>,
}));

vi.mock("@/personal-finance-app/components/income-route", () => ({
  IncomeRoute: () => <h1>Income</h1>,
}));

vi.mock("@/personal-finance-app/components/cash-flow-route", () => ({
  CashFlowRoute: () => <h1>Cash flow</h1>,
}));

vi.mock("@/personal-finance-app/components/planning-route", () => ({
  PlanningRoute: () => <h1>Financial independence</h1>,
}));

vi.mock("@/personal-finance-app/components/mortgage-route", () => ({
  MortgageRoute: () => <h1>Mortgage planning</h1>,
}));

vi.mock("@/personal-finance-app/components/decisions-route", () => ({
  DecisionsRoute: () => <p>Recorded mortgage decisions</p>,
}));

vi.mock("@/personal-finance-app/components/imports-route", () => ({
  ImportsRoute: () => <h1>Imports</h1>,
}));

vi.mock("@/personal-finance-app/components/settings-route", () => ({
  SettingsRoute: () => <h1>Settings</h1>,
}));

vi.mock("@/personal-finance-app/components/asset-tracker-dashboard", () => ({
  AssetTrackerDashboard: () => <p>Overview dashboard</p>,
}));

import { AssetTrackerApp } from "@/personal-finance-app/components/asset-tracker-app";

const routes: Array<{ title: string; page: () => ReactNode }> = [
  { title: "Portfolio history", page: HistoryPage },
  { title: "Income", page: IncomePage },
  { title: "Cash flow", page: CashFlowPage },
  { title: "Financial independence", page: PlanningPage },
  { title: "Mortgage planning", page: MortgagePage },
  { title: "Decisions", page: DecisionsPage },
  { title: "Imports", page: ImportsPage },
  { title: "Settings", page: SettingsPage },
];

describe("Asset Tracker routes", () => {
  it("renders the accounts application route", () => {
    render(<AccountsPage />);

    expect(
      screen.getByRole("heading", { name: "Accounts" }),
    ).toBeInTheDocument();
  });

  it.each(routes)("renders the $title destination", ({ title, page: Page }) => {
    render(<Page />);

    expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
  });

  it("renders recorded mortgage decisions", () => {
    render(<DecisionsPage />);

    expect(screen.getByText("Recorded mortgage decisions")).toBeVisible();
  });

  it("keeps the existing dashboard on the overview", () => {
    render(<AssetTrackerApp />);

    expect(screen.getByText("Overview dashboard")).toBeInTheDocument();
  });
});

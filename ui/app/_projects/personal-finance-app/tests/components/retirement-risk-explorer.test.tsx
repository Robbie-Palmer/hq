import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RetirementRiskExplorer,
  RetirementRiskPanel,
} from "../../components/retirement-risk-explorer";
import { projectRetirementCapital } from "../../domain/retirementCapital";
import { retirementStopScenarios } from "../../domain/retirementProjectionRange";
import { marketThrough } from "../../domain/ukMarketHistory";
import { plan } from "../fixtures/retirementRisk";
import { stopInput } from "../fixtures/retirementStop";

describe("Retirement risk explorer", () => {
  beforeEach(() =>
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    ),
  );
  afterEach(() => vi.unstubAllGlobals());
  it("runs on demand, switches cohort, and invalidates results after an edit", {
    timeout: 10000,
  }, async () => {
    render(<RetirementRiskExplorer plan={plan} currency="GBP" />);
    expect(screen.getByLabelText("UK stocks (%)")).toHaveValue(100);
    expect(screen.queryByText(/complete windows/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replay history" }));
    expect(
      await screen.findByText(
        new RegExp(`${marketThrough - 1871} complete windows`),
        undefined,
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();
    fireEvent.change(
      screen.getByRole("combobox", { name: /Historical start/ }),
      { target: { value: "1990" } },
    );
    expect(screen.getByText(/Original path uses 1990/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("UK stocks (%)"), {
      target: { value: "75" },
    });
    expect(screen.queryByText(/complete windows/)).toBeNull();
    const cashThumb = screen.getByRole("slider", {
      name: "Gilts and cash boundary",
    });
    cashThumb.focus();
    fireEvent.keyDown(cashThumb, { key: "ArrowLeft" });
    expect(screen.getByLabelText("Cash (%)")).toHaveValue(1);
    expect(screen.getByLabelText("Gilts (%)")).toHaveValue(24);
    fireEvent.click(screen.getByRole("button", { name: "Reset mix" }));
    expect(screen.getByLabelText("UK stocks (%)")).toHaveValue(100);
    expect(screen.getByLabelText("Cash (%)")).toHaveValue(0);
  });
  it("shows paired outcome summaries for the requested number of trials", async () => {
    render(<RetirementRiskExplorer plan={plan} currency="GBP" />);
    fireEvent.change(screen.getByLabelText("Experiment"), {
      target: { value: "simulation" },
    });
    fireEvent.change(screen.getByLabelText("Trials"), {
      target: { value: "12" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Run simulation" }));
    expect(await screen.findByText(/12 paths in/)).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Cut after losses" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Middle 80%/)).toBeInTheDocument();
    const band = screen.getByLabelText(/Percentile band/);
    fireEvent.change(band, { target: { value: "alternative" } });
    expect(band).toHaveValue("alternative");
    fireEvent.change(band, { target: { value: "fixed" } });
    expect(band).toHaveValue("fixed");
  });

  it("lets a household with unclassified investments choose its mix or run the control", async () => {
    const base = {
      ...plan,
      accounts: plan.accounts.map((account) => ({
        ...account,
        assetClass: "other" as const,
      })),
    };
    render(<RetirementRiskExplorer plan={base} currency="GBP" />);
    expect(screen.getByText(/No stock or bond/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Replay history" }),
    ).toBeDisabled();
    const form = screen
      .getByRole("combobox", { name: "Experiment" })
      .closest("form");
    if (!form) throw new Error("Missing experiment form");
    fireEvent.submit(form);
    expect(screen.getByLabelText("Risk study")).toBeEmptyDOMElement();
    fireEvent.change(screen.getByLabelText("Gilts (%)"), {
      target: { value: "40" },
    });
    fireEvent.change(screen.getByLabelText("Cash (%)"), {
      target: { value: "30" },
    });
    fireEvent.change(screen.getByLabelText(/cash interest/), {
      target: { value: "4" },
    });
    expect(screen.getByLabelText("UK stocks (%)")).toHaveValue(60);
    expect(screen.getByLabelText("Gilts (%)")).toHaveValue(10);
    fireEvent.change(screen.getByLabelText(/cash interest/), {
      target: { value: "101" },
    });
    expect(screen.getByText(/Enter a cash interest rate/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Replay history" }),
    ).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Experiment"), {
      target: { value: "simulation" },
    });
    fireEvent.click(screen.getByLabelText("Use plan returns only"));
    fireEvent.click(screen.getByRole("button", { name: "Run simulation" }));
    expect(await screen.findByText(/Single forecast/)).toBeInTheDocument();
    expect(screen.getByLabelText("Risk study")).toHaveTextContent(
      /^1 path in \d+ ms$/,
    );
    expect(screen.queryByLabelText(/Percentile band/)).toBeNull();
  });

  it("keeps UK paths off foreign currency plans", () => {
    render(<RetirementRiskExplorer plan={plan} currency="USD" />);
    expect(screen.getByText(/need a GBP plan/)).toBeInTheDocument();
  });

  it("opens on demand and clears the paired budget grid when the shared mix changes", async () => {
    const input = stopInput();
    const scenario = retirementStopScenarios(input).retired;
    const comparison = {
      stopSearch: input,
      centralForecast: {
        scenario,
        assumption: input.assumption,
        forecast: projectRetirementCapital(scenario),
      },
      workChangeDate: input.facts.plannedRetirementDate,
    };
    render(<RetirementRiskPanel comparison={comparison} currency="GBP" />);
    expect(screen.queryByLabelText("Experiment")).toBeNull();
    fireEvent.click(screen.getByText(/Replay UK markets/));
    fireEvent.click(await screen.findByText(/date and spending heatmap/));
    fireEvent.change(screen.getByLabelText("Paths per cell"), {
      target: { value: "10" },
    });
    fireEvent.change(screen.getByLabelText(/Spending in today/), {
      target: { value: "400" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Simulate retirement dates" }),
    );
    expect(
      await screen.findByText(/covered in 10 of 10 paths/),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /Jan 2027, £480 per year/ }),
    );
    expect(screen.getByText(/covered in 0 of 10 paths/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("UK stocks (%)"), {
      target: { value: "55" },
    });
    expect(screen.queryByText(/covered in/)).toBeNull();
  });

  it("cancels a replay without resubmitting the form", async () => {
    const terminate = vi.fn();
    const postMessage = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        terminate = terminate;
        postMessage = postMessage;
      },
    );
    render(<RetirementRiskExplorer plan={plan} currency="GBP" />);
    fireEvent.click(screen.getByRole("button", { name: "Replay history" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => expect(terminate).toHaveBeenCalledOnce());
    expect(postMessage).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Risk study")).toBeEmptyDOMElement();
  });
});

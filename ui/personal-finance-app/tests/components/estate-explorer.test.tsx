import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EstateExplorer } from "../../components/estate-explorer";
import { stopInput } from "../fixtures/retirementStop";

afterEach(() => vi.unstubAllGlobals());

it("compares inheritance outcomes and supports an exempt beneficiary", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const input = stopInput();
  input.endDate = "2030-01-31";
  input.facts.plannedRetirementDate = "2028-01-31";
  const cash = input.facts.accounts[0];
  if (!cash) throw new Error("Missing cash account");
  cash.balance = 1_000_000;
  input.facts.accounts.push({
    id: "home",
    name: "Home",
    provider: "Home",
    assetType: "property",
    liquidity: "illiquid",
    expectedAnnualReturn: 0,
    balance: 600_000,
  });
  render(<EstateExplorer input={input} />);
  fireEvent.click(
    screen.getByText("Retirement date and inheritance after IHT"),
  );
  expect(await screen.findByText("Left to beneficiaries")).toBeVisible();
  expect(screen.getByText("Inheritance Tax")).toBeVisible();
  expect(screen.getByLabelText("Inspect retirement")).toHaveAttribute(
    "aria-valuetext",
    "31 Jan 2028",
  );
  fireEvent.change(screen.getByLabelText("Estate beneficiary"), {
    target: { value: "exempt" },
  });
  await waitFor(() =>
    expect(screen.queryByText(/Estate in scope/)).not.toBeInTheDocument(),
  );
  expect(
    screen.getByText("Unused pension pots").closest("p"),
  ).toHaveTextContent(
    "Unused pension pots included under the 6 April 2027 change.",
  );
});

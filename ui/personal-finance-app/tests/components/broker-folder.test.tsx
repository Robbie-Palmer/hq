import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BrokerEntry } from "finance-tax-rules/share-ledger";
import { afterEach, expect, it, vi } from "vitest";
import { BrokerFolder } from "../../components/broker-folder";

const brokerFile = vi.hoisted(() => vi.fn());
vi.mock("../../domain/brokerImport", () => ({
  brokerFile,
  mergeEntries: (existing: BrokerEntry[], added: BrokerEntry[]) => [
    ...existing,
    ...added,
  ],
}));

const entry: BrokerEntry = {
  ref: "trade-1",
  date: "2026-01-01",
  kind: "buy",
  units: "10",
  amount: 10_000,
  fees: 100,
};

function picker(value: unknown) {
  Object.defineProperty(window, "showDirectoryPicker", {
    configurable: true,
    value,
  });
}

afterEach(() => {
  picker(undefined);
  brokerFile.mockReset();
});

it("stages supported files from an explicitly selected folder and stops scanning", async () => {
  const file = new File(["rows"], "history.csv", {
    lastModified: 1,
    type: "text/csv",
  });
  const folder = {
    name: "Broker exports",
    async *values() {
      yield { kind: "directory", name: "nested" };
      yield { kind: "file", name: "notes.txt" };
      yield { kind: "file", name: "~$open.xlsx" };
      yield {
        kind: "file",
        name: file.name,
        getFile: async () => file,
      };
    },
  };
  picker(vi.fn().mockResolvedValue(folder));
  brokerFile.mockResolvedValue([entry]);
  const stage = vi.fn();
  render(<BrokerFolder isin="GB00BD3RZ582" stage={stage} />);
  fireEvent.click(await screen.findByText("Watch a broker folder"));
  await screen.findByText(/1 files checked/);
  expect(brokerFile).toHaveBeenCalledWith(file, "GB00BD3RZ582");
  expect(stage).toHaveBeenCalledWith([entry]);
  fireEvent.click(screen.getByText("Stop checking folder"));
  expect(screen.getByText(/Select a dedicated folder/)).toBeInTheDocument();
});

it("reports folder errors but ignores a cancelled picker", async () => {
  const folder = {
    name: "Too large",
    async *values() {
      yield {
        kind: "file",
        name: "history.csv",
        getFile: async () =>
          new File([new Uint8Array(20_000_001)], "history.csv"),
      };
    },
  };
  picker(vi.fn().mockResolvedValue(folder));
  const view = render(<BrokerFolder isin="GB00BD3RZ582" stage={vi.fn()} />);
  fireEvent.click(await screen.findByText("Watch a broker folder"));
  await screen.findByText(/Limit this folder to 20 MB/);
  view.unmount();

  picker(
    vi
      .fn()
      .mockRejectedValue(new DOMException("Selection cancelled", "AbortError")),
  );
  render(<BrokerFolder isin="GB00BD3RZ582" stage={vi.fn()} />);
  fireEvent.click(await screen.findByText("Watch a broker folder"));
  await waitFor(() =>
    expect(screen.queryByText(/Selection cancelled/)).not.toBeInTheDocument(),
  );
});

it("reports a picker failure", async () => {
  picker(vi.fn().mockRejectedValue(new Error("Folder access denied")));
  render(<BrokerFolder isin="GB00BD3RZ582" stage={vi.fn()} />);
  fireEvent.click(await screen.findByText("Watch a broker folder"));
  await screen.findByText(/Folder access denied/);
});

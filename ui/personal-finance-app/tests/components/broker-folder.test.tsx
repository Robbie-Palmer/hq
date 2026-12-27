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
  const laterFile = new File(["later"], "history-b.csv", {
    lastModified: 1,
    type: "text/csv",
  });
  const earlierFile = new File(["earlier"], "history-a.csv", {
    lastModified: 2,
    type: "text/csv",
  });
  const earlierEntry = { ...entry, ref: "trade-0" };
  const folder = {
    name: "Broker exports",
    async *values() {
      yield { kind: "directory", name: "nested" };
      yield { kind: "file", name: "notes.txt" };
      yield { kind: "file", name: "~$open.xlsx" };
      yield {
        kind: "file",
        name: laterFile.name,
        getFile: async () => laterFile,
      };
      yield {
        kind: "file",
        name: earlierFile.name,
        getFile: async () => earlierFile,
      };
    },
  };
  picker(vi.fn().mockResolvedValue(folder));
  brokerFile
    .mockResolvedValueOnce([earlierEntry])
    .mockResolvedValueOnce([entry]);
  const stage = vi.fn();
  render(<BrokerFolder isin="GB00BD3RZ582" stage={stage} />);
  fireEvent.click(await screen.findByText("Watch a broker folder"));
  await screen.findByText(/2 files checked/);
  expect(brokerFile).toHaveBeenNthCalledWith(1, earlierFile, "GB00BD3RZ582");
  expect(brokerFile).toHaveBeenNthCalledWith(2, laterFile, "GB00BD3RZ582");
  expect(stage).toHaveBeenCalledWith([earlierEntry, entry]);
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

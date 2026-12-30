import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sheetFrame, op } from "finance-imports/frame";
import { readSheets, readWorkbook } from "finance-imports/node";
import { readHistoryFile } from "finance-imports/browser";

it("loads arbitrary raw cells and reshapes them without converting IDs to numbers", () => {
  const frame = sheetFrame({
    sheet: "Stores",
    data: [
      ["Store", "North", "South"],
      ["001", 2, 1],
      ["002", 0, 4],
    ],
  });
  expect(frame.array("Store")).toEqual(["001", "002"]);
  expect(
    frame
      .fold(["North", "South"])
      .groupby("key")
      .rollup({ units: op.sum("value") })
      .objects(),
  ).toEqual([
    { key: "North", units: 2 },
    { key: "South", units: 5 },
  ]);
});
it.each([["x", "x"], ["x", "__proto__"], ["x", ""], ["x"]])(
  "requires explicit safe headers (%#)",
  (...head) => {
    const input = { sheet: "Raw", data: [head, [0, 1]] };
    expect(() => sheetFrame(input)).toThrow();
    expect(sheetFrame(input, { names: ["x", "y"] }).objects()).toEqual([{ x: 0, y: 1 }]);
  },
);
it.each([
  ["csv", ","],
  ["tsv", "\t"],
])("reads the same %s from Node and browser with no UI imports", async (ext, sep) => {
  const dir = await mkdtemp(join(tmpdir(), "tabular-"));
  try {
    const name = "example." + ext;
    const path = join(dir, name);
    const source = ["Date", "Balance"].join(sep) + "\n" + ["31/01/2024", "12.00"].join(sep);
    await writeFile(path, source);
    expect((await readSheets(path))[0]?.data[1]?.[1]).toEqual("12.00");
    expect(await readWorkbook(path)).toEqual(
      await readHistoryFile({ name, text: async () => source }, new AbortController().signal),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

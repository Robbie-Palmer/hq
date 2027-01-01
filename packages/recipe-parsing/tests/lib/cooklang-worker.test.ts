import { registerHooks } from "node:module";
import { expect, it } from "vitest";

it("parses recipes when Workers supplies a compiled Wasm module", async ({ onTestFinished }) => {
  // Node normally instantiates Wasm imports. Model workerd's default export
  // while exercising the installed Cooklang bindings and binary together.
  let loaded = false;
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (!url.endsWith("/cooklang_wasm_bg.wasm")) return nextLoad(url, context);
      loaded = true;
      return {
        format: "module",
        shortCircuit: true,
        source: `import { readFileSync } from "node:fs";
          export default new WebAssembly.Module(readFileSync(new URL(import.meta.url)));`,
      };
    },
  });
  onTestFinished(() => hooks.deregister());

  const { CooklangParser, getFlatIngredients } = await import("@cooklang/cooklang");
  const [recipe, diagnostics] = new CooklangParser().parse("Sift @flour{100%g}.");

  expect(loaded).toBe(true);
  expect(diagnostics).toBe("");
  expect(getFlatIngredients(recipe)).toMatchObject([{ name: "flour", displayText: "100 g" }]);
});

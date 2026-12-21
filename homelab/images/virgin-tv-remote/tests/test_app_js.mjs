import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function element() {
  return {
    hidden: false,
    style: {},
    classList: { toggle() {} },
    addEventListener() {},
    append() {},
    getAttribute(name) { return name === "src" ? this.src || null : null; },
    replaceChildren() {},
    setAttribute() {},
  };
}

function loadApp() {
  const elements = new Map();
  const document = {
    createElement: element,
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, element());
      return elements.get(selector);
    },
    querySelectorAll() { return []; },
  };
  const sandbox = {
    console,
    document,
    fetch: async () => ({ ok: false }),
    window: { setInterval() {}, setTimeout() {} },
  };
  vm.createContext(sandbox);
  const source = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  vm.runInContext(
    `${source}\nthis.testApi = { finiteNumber, renderArtwork };`,
    sandbox,
  );
  return { elements, ...sandbox.testApi };
}

test("finiteNumber preserves missing values and accepts zero", () => {
  const { finiteNumber } = loadApp();
  assert.equal(finiteNumber(null), null);
  assert.equal(finiteNumber(undefined), null);
  assert.equal(finiteNumber(0), 0);
});

test("renderArtwork restores an unchanged image after a device switch", () => {
  const { elements, renderArtwork } = loadApp();
  const frame = elements.get("#artwork-frame");
  const artwork = elements.get("#artwork");
  const device = {
    artwork_url: "https://images.example.test/programme.jpg",
    artwork_kind: "programme",
    programme: "Morning Live",
  };

  renderArtwork(device);
  assert.equal(frame.hidden, false);
  assert.equal(artwork.src, device.artwork_url);

  renderArtwork({ artwork_url: null });
  assert.equal(frame.hidden, true);

  renderArtwork(device);
  assert.equal(frame.hidden, false);
  assert.equal(artwork.src, device.artwork_url);
});

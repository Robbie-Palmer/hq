import { setup } from "xstate";

// Keep the debounce and retry timers with the account, not the active route.
// The queue serializes writes and reads the latest snapshot on each attempt.
export const shoppingSaveMachine = setup({
  types: {
    events: {} as {
      type: "EDIT" | "INSTALL" | "FAILED" | "SAVED" | "ONLINE" | "CONFLICT";
    },
  },
  guards: { offline: () => navigator.onLine === false },
  actions: { flush: () => {} },
}).createMachine({
  initial: "idle",
  on: {
    EDIT: { target: ".debouncing", reenter: true },
    INSTALL: ".idle",
  },
  states: {
    idle: {},
    debouncing: { after: { 250: "saving" } },
    saving: {
      entry: "flush",
      on: {
        FAILED: [
          { guard: "offline", target: "offline" },
          { target: "retrying" },
        ],
        SAVED: "idle",
        CONFLICT: "conflict",
      },
    },
    retrying: { after: { 15000: "saving" }, on: { ONLINE: "saving" } },
    offline: { on: { ONLINE: "saving" } },
    conflict: {},
  },
});

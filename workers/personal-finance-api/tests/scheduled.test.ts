import { FundIsin } from "personal-finance-contracts/fund-market";
import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/index";

const { connect, close, refresh } = vi.hoisted(() => ({
  connect: vi.fn(() => ({ db: {}, client: {} })),
  close: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("personal-finance-data", async (original) => ({
  ...await original<typeof import("personal-finance-data")>(),
  createRuntimeDatabase: connect,
  closeRuntimeDatabase: close,
}));
vi.mock("../src/fund-market", () => ({ fundMarket: refresh }));

const configured = { FUND_MARKET_USER_ID: "subscriber", EODHD_API_TOKEN: "test" };
afterEach(() => vi.clearAllMocks());

it("skips the database until both a subscriber and a provider are configured", async () => {
  await worker.scheduled({}, { FUND_MARKET_USER_ID: "subscriber" });
  await worker.scheduled({}, { EODHD_API_TOKEN: "test" });
  expect(connect).not.toHaveBeenCalled();
});

it("refreshes each share class using one connection", async () => {
  refresh.mockResolvedValue({ priceStatus: "available", holdingsStatus: "unconfigured" });
  await worker.scheduled({}, configured);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(refresh.mock.calls.map(([, isin]) => isin)).toEqual(FundIsin.options);
  expect(close).toHaveBeenCalledWith(connect.mock.results[0]?.value.client);
});

it("closes the client even if the refresh fails", async () => {
  refresh.mockRejectedValueOnce(new Error("database error"));
  await expect(worker.scheduled({}, configured)).rejects.toThrow("database error");
  expect(close).toHaveBeenCalledTimes(1);
});

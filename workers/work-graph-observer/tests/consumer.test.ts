import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubDelivery } from "work-graph-domain";

const mocks = vi.hoisted(() => ({
  consume: vi.fn(),
  prepareBatch: vi.fn(),
  closeDb: vi.fn(),
  createDb: vi.fn(() => ({})),
  targets: vi.fn(),
}));
vi.mock("work-graph-db", () => ({
  closeDb: mocks.closeDb,
  createDatabaseQueryMetrics: () => ({ queryCount: 8 }),
  createDb: mocks.createDb,
  GitHubDeliveryConsumer: class {
    consume = mocks.consume;
    prepareBatch = mocks.prepareBatch;
  },
  WorkGraphRepository: class {
    listGitHubReconciliationTargets = mocks.targets;
  },
}));
import worker, {
  createTargetScopedDeliveryConsumer,
  runScheduledReconciliation,
  selectReconciliationTargets,
  type ObserverBindings,
} from "../src/index";

describe("queue acknowledgments", () => {
  afterEach(() => vi.resetAllMocks());
  it("acknowledges committed dispositions and retries only failed messages", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.consume
      .mockResolvedValueOnce("processed")
      .mockRejectedValueOnce(new Error("secret database error"))
      .mockResolvedValueOnce("ignored")
      .mockResolvedValueOnce("unmatched");
    const messages = [1, 2, 3, 4].map((id) => ({
      body: { deliveryId: String(id) } as GitHubDelivery,
      ack: vi.fn(),
      retry: vi.fn(),
    }));
    await worker.queue(
      { messages } as unknown as MessageBatch<GitHubDelivery>,
      {
        HYPERDRIVE: { connectionString: "postgres://test" },
      } as ObserverBindings,
    );
    expect(log).toHaveBeenCalledWith(JSON.stringify({
      operation: "github-batch", deliveries: 4, databaseQueries: 8,
    }));
    expect(mocks.prepareBatch).toHaveBeenCalledWith(messages.map(({ body }) => body));
    expect(messages.map((message) => message.ack.mock.calls.length)).toEqual([
      1, 0, 1, 1,
    ]);
    expect(messages.map((message) => message.retry.mock.calls.length)).toEqual([
      0, 1, 0, 0,
    ]);
    expect(error).toHaveBeenCalledWith(
      JSON.stringify({ deliveryId: "2", disposition: "failed" }),
    );
    expect(mocks.closeDb).toHaveBeenCalledOnce();
    log.mockRestore();
    error.mockRestore();
  });

  it("falls back to individual receipt writes on a batch failure", async () => {
    mocks.prepareBatch.mockRejectedValueOnce(new Error("batch failed"));
    mocks.consume.mockResolvedValueOnce("processed");
    const message = { body: { deliveryId: "retry" }, ack: vi.fn(), retry: vi.fn() };
    await worker.queue(
      { messages: [message] } as unknown as MessageBatch<GitHubDelivery>,
      { HYPERDRIVE: { connectionString: "postgres://test" } } as ObserverBindings,
    );
    expect(mocks.consume).toHaveBeenCalledWith(message.body);
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it("runs bounded scheduled reconciliation and closes the database", async () => {
    mocks.targets.mockResolvedValueOnce([]);
    await expect(
      runScheduledReconciliation({
        HYPERDRIVE: { connectionString: "postgres://test" },
        GITHUB_ALLOWED_INSTALLATION_IDS: "[42]",
        GITHUB_ALLOWED_REPOSITORIES: '["example/site"]',
        GITHUB_APP_ID: "123",
        GITHUB_APP_PRIVATE_KEY: "unused-without-targets",
      } as ObserverBindings),
    ).resolves.toEqual({
      targets: 0,
      deliveries: 0,
      processed: 0,
      ignored: 0,
      unmatched: 0,
    });
    expect(mocks.targets).toHaveBeenCalledOnce();
    expect(mocks.closeDb).toHaveBeenCalledOnce();
  });

  it("opens database connections only for one target at a time", async () => {
    const delivery = { deliveryId: "delivery" } as GitHubDelivery;
    mocks.consume.mockResolvedValue("processed");
    const consumer = createTargetScopedDeliveryConsumer("postgres://test");

    await expect(consumer.consume(delivery)).resolves.toBe("processed");
    await consumer.finishTarget();
    await expect(consumer.consume(delivery)).resolves.toBe("processed");
    await consumer.finishTarget();

    expect(mocks.createDb).toHaveBeenCalledTimes(2);
    expect(mocks.closeDb).toHaveBeenCalledTimes(2);
  });

  it("rotates bounded reconciliation targets across twelve-hour slots", () => {
    const targets = Array.from({ length: 12 }, (_, index) => ({
      repository: "example/site",
      number: index + 1,
    }));

    expect(
      selectReconciliationTargets(targets, new Date(0)).map(
        ({ number }) => number,
      ),
    ).toEqual([1, 2, 3]);
    expect(
      selectReconciliationTargets(
        targets,
        new Date(12 * 60 * 60 * 1_000),
      ).map(({ number }) => number),
    ).toEqual([4, 5, 6]);
  });
});

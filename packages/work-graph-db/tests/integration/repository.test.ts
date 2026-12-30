import { and, eq, sql } from "drizzle-orm";
import {
  type DeliveryEvidenceObservation,
  getDirectChildren,
  type GitHubDelivery,
  normalizeGitHubDelivery,
  projectWorkItemStage,
  type WorkGraphError,
  type WorkItemDependency,
} from "work-graph-domain";
import {
  githubDelivery,
  headSha,
  mergeSha,
  repository as githubRepository,
} from "../../../work-graph-domain/tests/fixtures/github";
import {
  classifyRetryableDatabaseFailure,
  closeDb,
  createDatabaseQueryMetrics,
  createDb,
  estimateDatabaseResultRowBytes,
  GitHubDeliveryConsumer,
  isRetryableDatabaseTimeout,
  schema,
  WorkGraphRepository,
} from "../../src/index";

const databaseURL = process.env.DATABASE_URL;
if (!databaseURL) {
  throw new Error("DATABASE_URL is required for integration tests.");
}

const db = createDb(databaseURL);
const repository = new WorkGraphRepository(db);

describe("database query metrics", () => {
  it("counts executed queries, result rows, and estimated result bytes", async () => {
    const metrics = createDatabaseQueryMetrics();
    const measuredDb = createDb(databaseURL, { metrics });
    try {
      const rows = await measuredDb.execute<{
        label: string;
        amount: number;
      }>(sql`select 'measured'::text as label, 42::integer as amount`);
      const [row] = rows;

      expect(rows).toEqual([{ label: "measured", amount: 42 }]);
      if (row === undefined) throw new Error("Expected one measured row.");
      expect(metrics.queryCount).toBe(1);
      expect(metrics.resultRowCount).toBe(1);
      expect(metrics.resultBytesEstimated).toBe(
        estimateDatabaseResultRowBytes(row),
      );
    } finally {
      await closeDb(measuredDb);
    }
  });
});

const recordId = (suffix: number): string =>
  `00000000-0000-4000-8000-${suffix.toString().padStart(12, "0")}`;
const commitSha = (character: string): string => character.repeat(40);

const completionEvidence = {
  mergeEvidence: "https://github.com/example/work-graph/pull/1",
  deploymentEvidence: "https://work-graph.example.test/health",
} as const;

const dependency = (
  dependentWorkItemId: string,
  blockerWorkItemId: string,
): WorkItemDependency => ({ dependentWorkItemId, blockerWorkItemId });

const expectWorkGraphError = (
  result: PromiseSettledResult<unknown>,
  code: WorkGraphError["code"],
): void => {
  expect(result.status).toBe("rejected");
  if (result.status !== "rejected") return;
  expect(result.reason).toEqual(
    expect.objectContaining<Partial<WorkGraphError>>({ code }),
  );
};

type DatabaseError = Error & {
  code?: string;
  constraint_name?: string;
};

const getDatabaseError = (error: unknown): DatabaseError | undefined => {
  if (!(error instanceof Error)) return undefined;
  if ("code" in error && typeof error.code === "string") {
    return error as DatabaseError;
  }
  return "cause" in error ? getDatabaseError(error.cause) : undefined;
};

const rejectedDatabaseError = async (
  operation: Promise<unknown>,
): Promise<DatabaseError | undefined> => {
  try {
    await operation;
    return undefined;
  } catch (error) {
    return getDatabaseError(error);
  }
};

const waitForDatabaseLock = async (): Promise<void> => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [result] = await db.execute<{ waiting: boolean }>(sql`
      select exists (
        select 1
        from pg_stat_activity
        where datname = current_database()
          and pid <> pg_backend_pid()
          and wait_event_type = 'Lock'
      ) as waiting
    `);
    if (result?.waiting === true) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for a PostgreSQL lock waiter.");
};

describe("database timeout classification", () => {
  it.each(["25P03", "25P04", "55P03", "57014"])(
    "recognizes PostgreSQL %s through wrapped errors",
    (code) => {
      const databaseError = Object.assign(new Error("database timeout"), {
        code,
      });

      expect(
        isRetryableDatabaseTimeout(
          new Error("database request failed", { cause: databaseError }),
        ),
      ).toBe(true);
    },
  );

  it("rejects unrelated and non-Error values", () => {
    expect(isRetryableDatabaseTimeout(new Error("database failed"))).toBe(
      false,
    );
    expect(isRetryableDatabaseTimeout({ code: "55P03" })).toBe(false);
  });

  it.each([
    ["53300", "too many connections", "capacity"],
    ["57P03", "the database system is starting up", "capacity"],
    ["58000", "Failed to acquire a connection from the pool.", "capacity"],
    ["58000", "Internal error.", "infrastructure"],
    ["CONNECTION_CLOSED", "write CONNECTION_CLOSED", "infrastructure"],
    ["CONNECTION_ENDED", "socket CONNECTION_ENDED", "infrastructure"],
    [
      "58000",
      "Server connection attempt failed: connection_refused",
      "infrastructure",
    ],
  ] as const)(
    "classifies retryable database failure %s as %s",
    (code, message, expected) => {
      const databaseError = Object.assign(new Error(message), { code });

      expect(
        classifyRetryableDatabaseFailure(
          new Error("database request failed", { cause: databaseError }),
        ),
      ).toBe(expected);
    },
  );

  it.each(["CONNECTION_CLOSED", "CONNECTION_ENDED"])(
    "classifies retryable transport failure from its message: %s",
    (transportCode) => {
      expect(
        classifyRetryableDatabaseFailure(
          new Error(`write ${transportCode} hyperdrive.local:5432`),
        ),
      ).toBe("infrastructure");
    },
  );

  it.each([
    ["58000", "Unsupported Hyperdrive protocol operation"],
    ["28P01", "password authentication failed"],
    ["23505", "duplicate key value violates unique constraint"],
  ])("does not retry permanent database failure %s", (code, message) => {
    expect(
      classifyRetryableDatabaseFailure(
        Object.assign(new Error(message), { code }),
      ),
    ).toBeUndefined();
  });
});

describe("database connection cleanup", () => {
  const databaseWithEnd = (end: () => Promise<void>) =>
    ({ $client: { end } }) as unknown as NonNullable<
      Parameters<typeof closeDb>[0]
    >;

  it("treats an already-closed transport as successful cleanup", async () => {
    await expect(
      closeDb(
        databaseWithEnd(async () => {
          throw new Error("write CONNECTION_CLOSED hyperdrive.local:5432");
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("preserves unrelated connection cleanup failures", async () => {
    await expect(
      closeDb(
        databaseWithEnd(async () => {
          throw new Error("cleanup failed");
        }),
      ),
    ).rejects.toThrow("cleanup failed");
  });
});

beforeAll(async () => {
  const [migrationCount] = await db.execute<{ count: number }>(sql`
    select count(*)::integer as count
    from drizzle.__drizzle_migrations
  `);
  const tables = await db.execute<{ table_name: string }>(sql`
    select table_name
    from information_schema.tables
    where table_schema = 'public'
    order by table_name
  `);
  const locks = await db
    .select({ id: schema.graphMutationLock.id })
    .from(schema.graphMutationLock)
    .orderBy(schema.graphMutationLock.id);
  const lifecycleValues = await db.execute<{ enumlabel: string }>(sql`
    select enumlabel
    from pg_enum
    join pg_type on pg_type.oid = pg_enum.enumtypid
    where pg_type.typname = 'work_item_lifecycle'
    order by enumsortorder
  `);
  const leaseOutcomeValues = await db.execute<{ enumlabel: string }>(sql`
    select enumlabel
    from pg_enum
    join pg_type on pg_type.oid = pg_enum.enumtypid
    where pg_type.typname = 'lease_outcome'
    order by enumsortorder
  `);
  const knowledgeScopeKindValues = await db.execute<{ enumlabel: string }>(sql`
    select enumlabel
    from pg_enum
    join pg_type on pg_type.oid = pg_enum.enumtypid
    where pg_type.typname = 'knowledge_scope_kind'
    order by enumsortorder
  `);
  const knowledgeScopeLifecycleValues = await db.execute<{
    enumlabel: string;
  }>(sql`
    select enumlabel
    from pg_enum
    join pg_type on pg_type.oid = pg_enum.enumtypid
    where pg_type.typname = 'knowledge_scope_lifecycle'
    order by enumsortorder
  `);
  const contextKindValues = await db.execute<{ enumlabel: string }>(sql`
    select enumlabel
    from pg_enum
    join pg_type on pg_type.oid = pg_enum.enumtypid
    where pg_type.typname = 'work_item_context_kind'
    order by enumsortorder
  `);
  const architectureDecisionRoleValues = await db.execute<{
    enumlabel: string;
  }>(sql`
    select enumlabel
    from pg_enum
    join pg_type on pg_type.oid = pg_enum.enumtypid
    where pg_type.typname = 'architecture_decision_role'
    order by enumsortorder
  `);
  const completionPolicyAssignmentSourceValues = await db.execute<{
    enumlabel: string;
  }>(sql`
    select enumlabel
    from pg_enum
    join pg_type on pg_type.oid = pg_enum.enumtypid
    where pg_type.typname = 'completion_policy_assignment_source'
    order by enumsortorder
  `);
  const deliveryActionKindValues = await db.execute<{ enumlabel: string }>(sql`
    select enumlabel
    from pg_enum
    join pg_type on pg_type.oid = pg_enum.enumtypid
    where pg_type.typname = 'delivery_action_kind'
    order by enumsortorder
  `);
  const deliveryRecoveryFallbackValues = await db.execute<{
    enumlabel: string;
  }>(sql`
    select enumlabel
    from pg_enum
    join pg_type on pg_type.oid = pg_enum.enumtypid
    where pg_type.typname = 'delivery_recovery_fallback'
    order by enumsortorder
  `);

  expect(migrationCount?.count).toBe(26);
  expect(tables.map(({ table_name }) => table_name)).toEqual([
    "attention_requests",
    "attention_resolutions",
    "completion_candidate_evaluations",
    "completion_policy_revisions",
    "current_delivery_evidence",
    "delivery_action_requests",
    "delivery_action_results",
    "delivery_evidence_observations",
    "delivery_metadata_revisions",
    "delivery_recoveries",
    "delivery_recovery_deliveries",
    "events",
    "external_deliveries",
    "github_delivery_processing",
    "graph_mutation_locks",
    "idempotency_keys",
    "knowledge_scope_relationships",
    "knowledge_scopes",
    "leases",
    "notes",
    "pull_requests",
    "repository_completion_policy_default_revisions",
    "repository_current_delivery_metadata_revisions",
    "work_item_architecture_decisions",
    "work_item_completion_candidates",
    "work_item_completion_policies",
    "work_item_contexts",
    "work_item_delivery_target_overrides",
    "work_item_dependencies",
    "work_item_hierarchy",
    "work_item_priority_contexts",
    "work_item_pull_request_current_delivery_resolutions",
    "work_item_pull_request_delivery_resolutions",
    "work_item_pull_requests",
    "work_item_references",
    "work_items",
  ]);
  expect(locks).toEqual([{ id: "event-sequence" }, { id: "global" }]);
  expect(lifecycleValues.map(({ enumlabel }) => enumlabel)).toEqual([
    "open",
    "released",
    "cancelled",
  ]);
  expect(leaseOutcomeValues.map(({ enumlabel }) => enumlabel)).toEqual([
    "released",
    "cancelled",
    "decomposed",
    "attention_requested",
    "expired",
  ]);
  expect(knowledgeScopeKindValues.map(({ enumlabel }) => enumlabel)).toEqual([
    "initiative",
    "project",
  ]);
  expect(
    knowledgeScopeLifecycleValues.map(({ enumlabel }) => enumlabel),
  ).toEqual(["active", "archived"]);
  expect(contextKindValues.map(({ enumlabel }) => enumlabel)).toEqual([
    "brief",
    "acceptance_criteria",
  ]);
  expect(
    architectureDecisionRoleValues.map(({ enumlabel }) => enumlabel),
  ).toEqual(["governing", "background"]);
  expect(
    completionPolicyAssignmentSourceValues.map(({ enumlabel }) => enumlabel),
  ).toEqual(["explicit", "repository_default"]);
  expect(deliveryActionKindValues.map(({ enumlabel }) => enumlabel)).toEqual([
    "merge",
    "deployment",
  ]);
  expect(
    deliveryRecoveryFallbackValues.map(({ enumlabel }) => enumlabel),
  ).toEqual(["request_owner_attention", "launch_replacement"]);
});

describe("transactional decomposition", () => {
  const claimParent = async (leaseId: string) => {
    await repository.createWorkItem({ id: "parent", title: "Parent context" });
    const claimed = await repository.claimWorkItem({
      leaseId,
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "parent",
    });
    if (!claimed) throw new Error("Expected the parent claim to succeed.");
    return claimed;
  };

  it("creates ranked children, ends the parent lease, and claims a ready child atomically", async () => {
    const parentLease = await claimParent(recordId(201));
    await repository.createNote({
      id: recordId(211),
      workItemId: "parent",
      leaseId: parentLease.id,
      epoch: parentLease.epoch,
      content: "Discovery context retained on the parent.",
    });
    const result = await repository.decomposeClaimedWorkItem({
      leaseId: parentLease.id,
      epoch: parentLease.epoch,
      workItemId: "parent",
      children: [
        { id: "second", title: "Second child", rank: 20 },
        { id: "first", title: "First child", rank: 10 },
      ],
      dependencies: [dependency("second", "first")],
      claim: {
        workItemId: "first",
        leaseId: recordId(202),
        leaseDurationSeconds: 120,
      },
    });

    expect(result.children).toEqual([
      {
        rank: 10,
        workItem: {
          id: "first",
          title: "First child",
          lifecycle: "open",
          parentId: "parent",
          rank: 10,
          priorityRank: null,
          schedulingInitiativeId: null,
          schedulingProjectId: null,
          expedited: false,
          expediteReason: null,
        },
      },
      {
        rank: 20,
        workItem: {
          id: "second",
          title: "Second child",
          lifecycle: "open",
          parentId: "parent",
          rank: 20,
          priorityRank: null,
          schedulingInitiativeId: null,
          schedulingProjectId: null,
          expedited: false,
          expediteReason: null,
        },
      },
    ]);
    expect(result.endedLease).toEqual(
      expect.objectContaining({
        id: parentLease.id,
        endedAt: expect.any(Date),
        outcome: "decomposed",
      }),
    );
    expect(result.claimedLease).toEqual(
      expect.objectContaining({
        id: recordId(202),
        workItemId: "first",
        workerId: "worker-a",
        epoch: 1,
      }),
    );

    const graph = await repository.load();
    expect(
      graph.workItems
        .filter(({ parentId }) => parentId === "parent")
        .map(({ id }) => id),
    ).toEqual(["first", "second"]);
    expect(graph.dependencies).toEqual([dependency("second", "first")]);
    await expect(repository.getWorkItem("parent")).resolves.toEqual(
      expect.objectContaining({ lifecycle: "open", stage: "blocked" }),
    );
    await expect(repository.getWorkItem("first")).resolves.toEqual(
      expect.objectContaining({ parentId: "parent", stage: "in_progress" }),
    );
    await expect(repository.getWorkItem("second")).resolves.toEqual(
      expect.objectContaining({ parentId: "parent", stage: "blocked" }),
    );
    await expect(repository.listNotes("parent")).resolves.toEqual([
      expect.objectContaining({
        id: recordId(211),
        content: "Discovery context retained on the parent.",
      }),
    ]);
    expect(
      await db
        .select({
          childWorkItemId: schema.workItemHierarchy.childWorkItemId,
          rank: schema.workItemHierarchy.rank,
        })
        .from(schema.workItemHierarchy)
        .orderBy(schema.workItemHierarchy.rank),
    ).toEqual([
      { childWorkItemId: "first", rank: 10 },
      { childWorkItemId: "second", rank: 20 },
    ]);
  });

  it("rolls back children, edges, the receipt, and lease ending when the combined graph cycles", async () => {
    const parentLease = await claimParent(recordId(203));
    const idempotencyKey = recordId(204);

    await expect(
      repository.decomposeClaimedWorkItem(
        {
          leaseId: parentLease.id,
          epoch: parentLease.epoch,
          workItemId: "parent",
          children: [{ id: "child", title: "Child", rank: 1 }],
          dependencies: [dependency("child", "parent")],
        },
        { idempotencyKey },
      ),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({ code: "graph_cycle" }),
    );

    expect((await repository.load()).workItems.map(({ id }) => id)).toEqual([
      "parent",
    ]);
    expect((await repository.load()).dependencies).toEqual([]);
    await expect(repository.getCurrentLease("parent")).resolves.toEqual(
      expect.objectContaining({ id: parentLease.id, endedAt: null }),
    );
    expect(await db.select().from(schema.idempotencyKey)).toEqual([]);
  });

  it("rolls back the decomposition when the requested child is not ready", async () => {
    const parentLease = await claimParent(recordId(212));

    await expect(
      repository.decomposeClaimedWorkItem({
        leaseId: parentLease.id,
        epoch: parentLease.epoch,
        workItemId: "parent",
        children: [
          { id: "blocker", title: "Blocker", rank: 1 },
          { id: "blocked", title: "Blocked", rank: 2 },
        ],
        dependencies: [dependency("blocked", "blocker")],
        claim: {
          workItemId: "blocked",
          leaseId: recordId(213),
          leaseDurationSeconds: 120,
        },
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "decomposition_child_not_claimable",
      }),
    );

    expect((await repository.load()).workItems.map(({ id }) => id)).toEqual([
      "parent",
    ]);
    await expect(repository.getCurrentLease("parent")).resolves.toEqual(
      expect.objectContaining({ id: parentLease.id, endedAt: null }),
    );
    await expect(repository.getCurrentLease("blocked")).resolves.toBeNull();
  });

  it("lets only one competing decomposition consume the fenced parent lease", async () => {
    const parentLease = await claimParent(recordId(205));
    const attempt = (suffix: number) =>
      repository.decomposeClaimedWorkItem(
        {
          leaseId: parentLease.id,
          epoch: parentLease.epoch,
          workItemId: "parent",
          children: [
            { id: `child-${suffix}`, title: `Child ${suffix}`, rank: 1 },
          ],
        },
        { idempotencyKey: recordId(205 + suffix) },
      );

    const results = await Promise.allSettled([attempt(1), attempt(2)]);

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
      1,
    );
    const [rejected] = results.filter(({ status }) => status === "rejected");
    if (!rejected) throw new Error("Expected one decomposition to lose.");
    expectWorkGraphError(rejected, "lease_not_current");
    expect(
      (await repository.load()).workItems.filter(
        ({ parentId }) => parentId === "parent",
      ),
    ).toHaveLength(1);
    expect(await db.select().from(schema.idempotencyKey)).toHaveLength(1);
  });

  it("serializes competing decompositions that would form a combined cycle", async () => {
    await repository.createWorkItem({ id: "a", title: "A" });
    await repository.createWorkItem({ id: "b", title: "B" });
    const [leaseA, leaseB] = await Promise.all([
      repository.claimWorkItem({
        leaseId: recordId(214),
        workerId: "worker-a",
        leaseDurationSeconds: 300,
        workItemId: "a",
      }),
      repository.claimWorkItem({
        leaseId: recordId(215),
        workerId: "worker-b",
        leaseDurationSeconds: 300,
        workItemId: "b",
      }),
    ]);
    if (!leaseA || !leaseB) throw new Error("Expected both claims to succeed.");

    const results = await Promise.allSettled([
      repository.decomposeClaimedWorkItem({
        leaseId: leaseA.id,
        epoch: leaseA.epoch,
        workItemId: "a",
        children: [{ id: "a-child", title: "A child", rank: 1 }],
        dependencies: [dependency("a-child", "b")],
      }),
      repository.decomposeClaimedWorkItem({
        leaseId: leaseB.id,
        epoch: leaseB.epoch,
        workItemId: "b",
        children: [{ id: "b-child", title: "B child", rank: 1 }],
        dependencies: [dependency("b-child", "a")],
      }),
    ]);

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
      1,
    );
    const [rejected] = results.filter(({ status }) => status === "rejected");
    if (!rejected) throw new Error("Expected one cyclic decomposition to fail.");
    expectWorkGraphError(rejected, "graph_cycle");
    const graph = await repository.load();
    expect(graph.workItems).toHaveLength(3);
    expect(graph.dependencies).toHaveLength(1);
    expect(() => projectWorkItemStage(graph, "a")).not.toThrow();
    expect(() => projectWorkItemStage(graph, "b")).not.toThrow();
    expect(
      [
        await repository.getCurrentLease("a"),
        await repository.getCurrentLease("b"),
      ].filter((currentLease) => currentLease !== null),
    ).toHaveLength(1);
  });

  it("replays a concurrent retry with the original children and child lease", async () => {
    const parentLease = await claimParent(recordId(208));
    const request = {
      leaseId: parentLease.id,
      epoch: parentLease.epoch,
      workItemId: "parent",
      children: [{ id: "child", title: "Child", rank: 1 }],
      claim: {
        workItemId: "child",
        leaseId: recordId(209),
        leaseDurationSeconds: 120,
      },
    } as const;
    const options = { idempotencyKey: recordId(210) };

    const [first, replay] = await Promise.all([
      repository.decomposeClaimedWorkItem(request, options),
      repository.decomposeClaimedWorkItem(request, options),
    ]);

    expect(replay).toEqual(first);
    expect((await repository.load()).workItems).toHaveLength(2);
    expect(await repository.listLeases("parent")).toHaveLength(1);
    expect(await repository.listLeases("child")).toHaveLength(1);
    expect(await db.select().from(schema.idempotencyKey)).toHaveLength(1);
  });

  it("rejects invalid child sets before changing the graph", async () => {
    const parentLease = await claimParent(recordId(216));
    const base = {
      leaseId: parentLease.id,
      epoch: parentLease.epoch,
      workItemId: "parent",
    } as const;

    await expect(
      repository.decomposeClaimedWorkItem({ ...base, children: [] }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_decomposition",
      }),
    );
    await expect(
      repository.decomposeClaimedWorkItem({
        ...base,
        children: [{ id: "child", title: "Child", rank: 0 }],
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_child_rank",
      }),
    );
    await expect(
      repository.decomposeClaimedWorkItem({
        ...base,
        children: [
          { id: "child", title: "Child", rank: 1 },
          { id: "child", title: "Duplicate", rank: 2 },
        ],
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "duplicate_work_item",
      }),
    );
    await expect(
      repository.decomposeClaimedWorkItem({
        ...base,
        children: [
          { id: "first", title: "First", rank: 1 },
          { id: "second", title: "Second", rank: 1 },
        ],
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_child_rank",
      }),
    );
    await expect(
      repository.decomposeClaimedWorkItem({
        ...base,
        children: [{ id: "child", title: "Child", rank: 1 }],
        claim: {
          workItemId: "other",
          leaseId: recordId(217),
          leaseDurationSeconds: 60,
        },
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_decomposition",
      }),
    );

    expect((await repository.load()).workItems).toHaveLength(1);
    await expect(repository.getCurrentLease("parent")).resolves.toEqual(
      expect.objectContaining({ id: parentLease.id, endedAt: null }),
    );
  });

  it("translates PostgreSQL conflicts and rolls back every partial change", async () => {
    const parentLease = await claimParent(recordId(218));
    await repository.createWorkItem({ id: "existing", title: "Existing" });

    await expect(
      repository.decomposeClaimedWorkItem({
        leaseId: parentLease.id,
        epoch: parentLease.epoch,
        workItemId: "parent",
        children: [{ id: "existing", title: "Collision", rank: 1 }],
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "duplicate_work_item",
      }),
    );
    await expect(
      repository.decomposeClaimedWorkItem({
        leaseId: parentLease.id,
        epoch: parentLease.epoch,
        workItemId: "parent",
        children: [{ id: "child", title: "Child", rank: 1 }],
        dependencies: [
          dependency("child", "existing"),
          dependency("child", "existing"),
        ],
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "dependency_already_exists",
      }),
    );
    await expect(
      repository.decomposeClaimedWorkItem({
        leaseId: parentLease.id,
        epoch: parentLease.epoch,
        workItemId: "parent",
        children: [{ id: "child", title: "Child", rank: 1 }],
        dependencies: [dependency("child", "child")],
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "self_dependency",
      }),
    );

    expect((await repository.load()).workItems.map(({ id }) => id)).toEqual([
      "parent",
      "existing",
    ]);
    expect((await repository.load()).dependencies).toEqual([]);
    await expect(repository.getCurrentLease("parent")).resolves.toEqual(
      expect.objectContaining({ id: parentLease.id, endedAt: null }),
    );
  });

  it("rolls back when the optional child lease ID already exists", async () => {
    const parentLease = await claimParent(recordId(219));
    await repository.createWorkItem({ id: "other", title: "Other" });
    const duplicateLeaseId = recordId(220);
    await repository.claimWorkItem({
      leaseId: duplicateLeaseId,
      workerId: "worker-b",
      leaseDurationSeconds: 300,
      workItemId: "other",
    });

    await expect(
      repository.decomposeClaimedWorkItem({
        leaseId: parentLease.id,
        epoch: parentLease.epoch,
        workItemId: "parent",
        children: [{ id: "child", title: "Child", rank: 1 }],
        claim: {
          workItemId: "child",
          leaseId: duplicateLeaseId,
          leaseDurationSeconds: 60,
        },
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "duplicate_lease_id",
      }),
    );

    expect((await repository.load()).workItems.map(({ id }) => id)).toEqual([
      "parent",
      "other",
    ]);
    await expect(repository.getCurrentLease("parent")).resolves.toEqual(
      expect.objectContaining({ id: parentLease.id, endedAt: null }),
    );
  });

  it("reconstructs sibling rank and rejects a rank used earlier", async () => {
    const firstLease = await claimParent(recordId(223));
    await repository.decomposeClaimedWorkItem({
      leaseId: firstLease.id,
      epoch: firstLease.epoch,
      workItemId: "parent",
      children: [{ id: "later", title: "Later", rank: 20 }],
    });
    await repository.releaseWorkItem("later", completionEvidence);
    const secondLease = await repository.claimWorkItem({
      leaseId: recordId(224),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "parent",
    });
    if (!secondLease) throw new Error("Expected the parent reclaim to succeed.");

    await expect(
      repository.decomposeClaimedWorkItem({
        leaseId: secondLease.id,
        epoch: secondLease.epoch,
        workItemId: "parent",
        children: [{ id: "first", title: "First", rank: 10 }],
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        children: [
          expect.objectContaining({
            rank: 10,
            workItem: expect.objectContaining({ id: "first", rank: 10 }),
          }),
        ],
      }),
    );

    const reconstructed = await repository.load();
    expect(
      getDirectChildren(reconstructed, "parent").map(({ id, rank }) => ({
        id,
        rank,
      })),
    ).toEqual([
      { id: "first", rank: 10 },
      { id: "later", rank: 20 },
    ]);
    await repository.reparentWorkItem("first", "parent");
    await expect(repository.getWorkItem("first")).resolves.toEqual(
      expect.objectContaining({ rank: 10 }),
    );

    await repository.releaseWorkItem("first", completionEvidence);
    const thirdLease = await repository.claimWorkItem({
      leaseId: recordId(225),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "parent",
    });
    if (!thirdLease) throw new Error("Expected the parent reclaim to succeed.");
    await expect(
      repository.decomposeClaimedWorkItem({
        leaseId: thirdLease.id,
        epoch: thirdLease.epoch,
        workItemId: "parent",
        children: [{ id: "duplicate", title: "Duplicate", rank: 20 }],
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_child_rank",
      }),
    );

    expect((await repository.load()).workItems.map(({ id }) => id)).toEqual([
      "parent",
      "later",
      "first",
    ]);
    await expect(repository.getCurrentLease("parent")).resolves.toEqual(
      expect.objectContaining({ id: thirdLease.id, endedAt: null }),
    );
  });

  it("replays a decomposition without an optional child claim", async () => {
    const parentLease = await claimParent(recordId(221));
    const request = {
      leaseId: parentLease.id,
      epoch: parentLease.epoch,
      workItemId: "parent",
      children: [{ id: "child", title: "Child", rank: 1 }],
    } as const;
    const options = { idempotencyKey: recordId(222) };

    const first = await repository.decomposeClaimedWorkItem(request, options);
    const replay = await repository.decomposeClaimedWorkItem(request, options);

    expect(replay).toEqual(first);
    expect(replay.claimedLease).toBeNull();
    expect(await repository.listLeases("child")).toEqual([]);
  });
});

beforeEach(async () => {
  await db.transaction(async (transaction) => {
    await transaction.execute(
      sql`alter table ${schema.event} disable trigger events_immutable_truncate`,
    );
    await transaction.execute(
      sql`truncate table ${schema.event} restart identity`,
    );
    await transaction.execute(
      sql`alter table ${schema.event} enable trigger events_immutable_truncate`,
    );
  });
  await db.transaction(async (transaction) => {
    await transaction.execute(
      sql`alter table ${schema.note} disable trigger notes_immutable`,
    );
    await transaction.delete(schema.attentionResolution);
    await transaction.delete(schema.attentionRequest);
    await transaction.delete(
      schema.workItemPullRequestCurrentDeliveryResolution,
    );
    await transaction.execute(sql`alter table ${schema.workItemPullRequestDeliveryResolution} disable trigger work_item_pull_request_delivery_resolutions_immutable`);
    await transaction.delete(schema.workItemPullRequestDeliveryResolution);
    await transaction.execute(sql`alter table ${schema.workItemPullRequestDeliveryResolution} enable trigger work_item_pull_request_delivery_resolutions_immutable`);
    await transaction.delete(schema.workItemDeliveryTargetOverride);
    await transaction.execute(sql`alter table ${schema.deliveryRecoveryDelivery} disable trigger delivery_recovery_deliveries_immutable`);
    await transaction.delete(schema.deliveryRecoveryDelivery);
    await transaction.execute(sql`alter table ${schema.deliveryRecoveryDelivery} enable trigger delivery_recovery_deliveries_immutable`);
    await transaction.delete(schema.deliveryRecovery);
    await transaction.execute(sql`alter table ${schema.deliveryActionResult} disable trigger delivery_action_results_immutable`);
    await transaction.delete(schema.deliveryActionResult);
    await transaction.execute(sql`alter table ${schema.deliveryActionResult} enable trigger delivery_action_results_immutable`);
    await transaction.execute(sql`alter table ${schema.deliveryActionRequest} disable trigger delivery_action_requests_immutable`);
    await transaction.delete(schema.deliveryActionRequest);
    await transaction.execute(sql`alter table ${schema.deliveryActionRequest} enable trigger delivery_action_requests_immutable`);
    await transaction.delete(schema.note);
    await transaction.execute(
      sql`alter table ${schema.note} enable trigger notes_immutable`,
    );
    await transaction.delete(schema.lease);
    await transaction.delete(schema.idempotencyKey);
    await transaction.delete(schema.workItemCompletionCandidate);
    await transaction.execute(sql`alter table ${schema.completionCandidateEvaluation} disable trigger completion_candidate_evaluations_immutable`);
    await transaction.delete(schema.completionCandidateEvaluation);
    await transaction.execute(sql`alter table ${schema.completionCandidateEvaluation} enable trigger completion_candidate_evaluations_immutable`);
    await transaction.delete(schema.workItemCompletionPolicy);
    await transaction.execute(sql`alter table ${schema.repositoryCompletionPolicyDefaultRevision} disable trigger repository_completion_policy_default_revisions_immutable`);
    await transaction.delete(schema.repositoryCompletionPolicyDefaultRevision);
    await transaction.execute(sql`alter table ${schema.repositoryCompletionPolicyDefaultRevision} enable trigger repository_completion_policy_default_revisions_immutable`);
    await transaction.execute(sql`alter table ${schema.completionPolicyRevision} disable trigger completion_policy_revisions_immutable`);
    await transaction.delete(schema.completionPolicyRevision);
    await transaction.execute(sql`alter table ${schema.completionPolicyRevision} enable trigger completion_policy_revisions_immutable`);
    await transaction.delete(schema.currentDeliveryEvidence);
    await transaction.execute(sql`alter table ${schema.deliveryEvidenceObservation} disable trigger delivery_evidence_observations_immutable`);
    await transaction.delete(schema.deliveryEvidenceObservation);
    await transaction.execute(sql`alter table ${schema.deliveryEvidenceObservation} enable trigger delivery_evidence_observations_immutable`);
    await transaction.execute(sql`alter table ${schema.externalDelivery} disable trigger external_deliveries_immutable`);
    await transaction.delete(schema.githubDeliveryProcessing);
    await transaction.delete(schema.externalDelivery);
    await transaction.execute(sql`alter table ${schema.externalDelivery} enable trigger external_deliveries_immutable`);
    await transaction.delete(schema.workItemArchitectureDecision);
    await transaction.delete(schema.workItemContext);
    await transaction.delete(schema.workItemReference);
    await transaction.delete(schema.workItemPullRequest);
    await transaction.delete(schema.pullRequest);
    await transaction.delete(
      schema.repositoryCurrentDeliveryMetadataRevision,
    );
    await transaction.execute(sql`alter table ${schema.deliveryMetadataRevision} disable trigger delivery_metadata_revisions_immutable`);
    await transaction.delete(schema.deliveryMetadataRevision);
    await transaction.execute(sql`alter table ${schema.deliveryMetadataRevision} enable trigger delivery_metadata_revisions_immutable`);
    await transaction.delete(schema.knowledgeScopeRelationship);
    await transaction.delete(schema.workItemPriorityContext);
    await transaction.delete(schema.knowledgeScope);
    await transaction.delete(schema.workItemDependency);
    await transaction.delete(schema.workItemHierarchy);
    await transaction.delete(schema.workItem);
  });
});

describe("GitHub delivery consumption", () => {
  const consumer = new GitHubDeliveryConsumer(db);
  async function linkImplementation(role: "implementation" | "related" = "implementation") {
    await repository.createWorkItem({ id: "github-work", title: "Ship" });
    const snapshot = normalizeGitHubDelivery(githubDelivery())?.pullRequest;
    if (!snapshot) throw new Error("Missing PR fixture");
    await repository.refreshPullRequest({ ...snapshot, state: "open", acceptedHeadSha: null, mergeCommitSha: null, observedAt: "2026-10-01T10:00:00.000Z" });
    await repository.putWorkItemPullRequest({ workItemId: "github-work", repository: githubRepository, number: 7, role });
  }
  async function disposition(delivery: GitHubDelivery) {
    const [row] = await db.select().from(schema.githubDeliveryProcessing).where(eq(schema.githubDeliveryProcessing.deliveryId, delivery.deliveryId));
    return row?.disposition;
  }

  it("lists each open implementation PR once for scheduled reconciliation", async () => {
    await linkImplementation();
    await repository.createWorkItem({ id: "second-work", title: "Also ship" });
    await repository.putWorkItemPullRequest({
      workItemId: "second-work",
      repository: githubRepository,
      number: 7,
      role: "implementation",
    });
    await expect(repository.listGitHubReconciliationTargets()).resolves.toEqual([
      { repository: githubRepository, number: 7 },
    ]);

    await repository.cancelWorkItem("github-work");
    expect(await repository.listGitHubReconciliationTargets()).toEqual([
      { repository: githubRepository, number: 7 },
    ]);
    await repository.cancelWorkItem("second-work");
    expect(await repository.listGitHubReconciliationTargets()).toEqual([]);
    await expect(repository.listGitHubReconciliationTargets(0)).rejects.toMatchObject({
      code: "invalid_scheduling_scope",
    });
  });

  it("imports reconciled catalog metadata and resolves changed paths idempotently", async () => {
    await linkImplementation();
    const delivery = githubDelivery();
    Object.assign(delivery.payload.pull_request as object, {
      changed_paths: ["workers/work-graph-api/src/index.ts"],
    });
    Object.assign(delivery.payload, {
      work_graph_delivery_metadata_created_at: "2026-10-01T09:00:00.000Z",
      work_graph_delivery_metadata: {
        repository: githubRepository,
        sourceRevision: "catalog-blob-sha",
        targets: [
          {
            id: "delivery-target:work-graph/api",
            projectId: "project:work-graph",
            repository: githubRepository,
            sourcePaths: [
              {
                path: "workers/work-graph-api",
                mode: "exclusive",
                subjects: ["component:work-graph/work-graph-api"],
              },
            ],
            subjects: ["component:work-graph/work-graph-api"],
            sharedHostId: null,
            requiredCiNames: ["Work Graph API CI"],
            productionEnvironments: ["production-work-graph"],
          },
        ],
      },
    });

    await expect(consumer.consume(delivery)).resolves.toBe("processed");
    await expect(consumer.consume(delivery)).resolves.toBe("processed");

    await expect(db.select().from(schema.deliveryMetadataRevision)).resolves.toEqual([
      expect.objectContaining({ sourceRevision: "catalog-blob-sha" }),
    ]);
    await expect(
      db.select().from(schema.workItemPullRequestDeliveryResolution),
    ).resolves.toEqual([
      expect.objectContaining({
        metadataSourceRevision: "catalog-blob-sha",
        targets: [
          expect.objectContaining({ id: "delivery-target:work-graph/api" }),
        ],
        failureCode: null,
      }),
    ]);
  });

  it("correlates head CI, merge, and deployment when deployment arrives first without changing lifecycle authority", async () => {
    await linkImplementation();
    await repository.createWorkItem({ id: "dependent", title: "Wait for release" });
    await repository.addDependency({ dependentWorkItemId: "dependent", blockerWorkItemId: "github-work" });
    const active = await repository.claimWorkItem({ workItemId: "github-work", workerId: "worker", leaseId: recordId(900), leaseDurationSeconds: 900 });
    const before = await repository.listEvents();
    const deployment = githubDelivery("deployment_status", 3);
    expect(await consumer.consume(deployment)).toBe("unmatched");
    expect(await consumer.consume(githubDelivery("workflow_run", 2))).toBe("processed");
    expect(await consumer.consume(githubDelivery())).toBe("processed");
    expect(await disposition(deployment)).toBe("processed");
    const facts = await repository.listWorkItemDeliveryEvidence({ workItemId: "github-work" });
    expect(facts).toHaveLength(3);
    expect(facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "ci", commitSha: headSha, correlationKind: "pull_request_head" }),
      expect.objectContaining({ kind: "pull_request", commitSha: mergeSha, correlationKind: "pull_request_merge" }),
      expect.objectContaining({ kind: "deployment", commitSha: mergeSha, correlationKind: "pull_request_merge" }),
    ]));
    expect(await repository.getCurrentLease("github-work")).toEqual(active);
    expect(await repository.getCurrentLease("dependent")).toBeNull();
    expect(await repository.getWorkItem("github-work")).toMatchObject({ lifecycle: "open", stage: "in_progress" });
    expect(await repository.getWorkItem("dependent")).toMatchObject({ lifecycle: "open", stage: "blocked" });
    expect((await repository.listEvents()).filter((item) => item.type !== "pull_request.refreshed"))
      .toEqual(before.filter((item) => item.type !== "pull_request.refreshed"));
  });

  it("turns failed requested deployment evidence into one session-bound recovery", async () => {
    await linkImplementation();
    await repository.putCompletionPolicyRevision({
      policyId: "github-production",
      revision: 1,
      requiredCiNames: ["CI"],
      productionEnvironments: ["production"],
      automaticRelease: false,
      createdAt: "2026-10-01T09:00:00.000Z",
    });
    await repository.putDeliveryActionRequest({
      id: recordId(880),
      workItemId: "github-work",
      kind: "deployment",
      provider: "github",
      evidenceKind: "deployment",
      evidenceExternalId: `${githubRepository}/deployments/20`,
      repository: githubRepository,
      commitSha: mergeSha,
      policyId: "github-production",
      policyRevision: 1,
      initiatingSessionId: "session:initiator",
      unavailableSessionFallback: "request_owner_attention",
      requestedAt: "2026-10-01T11:00:00.000Z",
    });
    await consumer.consume(githubDelivery());
    const failed = githubDelivery("deployment_status", 3);
    Object.assign(failed.payload.deployment_status as object, {
      state: "failure",
    });

    await expect(consumer.consume(failed)).resolves.toBe("processed");
    await expect(consumer.consume(failed)).resolves.toBe("processed");

    const recoveries = await repository.listDeliveryRecoveries({
      initiatingSessionId: "session:initiator",
    });
    expect(recoveries).toEqual([
      expect.objectContaining({
        workItemId: "github-work",
        initiatingSessionId: "session:initiator",
        evidence: expect.objectContaining({
          externalId: `${githubRepository}/deployments/20`,
          state: "failure",
        }),
      }),
    ]);
    expect(await repository.getWorkItem("github-work")).toMatchObject({
      stage: "needs_attention",
    });
    expect(await repository.listAttentionRequests({ workItemId: "github-work" }))
      .toEqual([
        expect.objectContaining({
          id: recoveries[0]?.attentionRequestId,
          requestingLeaseId: null,
          deliveryRecoveryId: recoveries[0]?.id,
          kind: "delivery_action_failure",
          blocking: true,
        }),
      ]);
    expect(await db.select().from(schema.deliveryActionResult)).toHaveLength(1);
    expect(await db.select().from(schema.deliveryRecovery)).toHaveLength(1);
    expect(
      (
        await rejectedDatabaseError(
          db
            .update(schema.deliveryActionRequest)
            .set({ commitSha: commitSha("c") })
            .where(eq(schema.deliveryActionRequest.id, recordId(880))),
        )
      )?.code,
    ).toBe("55000");

    const [recovery] = recoveries;
    if (!recovery) throw new Error("Expected a delivery recovery.");
    const delivery = {
      id: recordId(881),
      recoveryId: recovery.id,
      kind: "push" as const,
      targetSessionId: "session:initiator",
      reservedAt: "2026-10-01T12:05:00.000Z",
    };
    await expect(repository.reserveDeliveryRecovery(delivery)).resolves.toMatchObject({
      created: true,
    });
    await expect(repository.reserveDeliveryRecovery(delivery)).resolves.toMatchObject({
      created: false,
    });

    await repository.resolveAttentionRequest({
      id: recordId(882),
      attentionRequestId: recovery.attentionRequestId,
      resolution: "Initiating session recovered the deployment.",
    });
    await expect(
      repository.listDeliveryRecoveries({
        initiatingSessionId: "session:initiator",
      }),
    ).resolves.toEqual([]);
    await expect(
      repository.listDeliveryRecoveries({
        initiatingSessionId: "session:initiator",
        unresolvedOnly: false,
      }),
    ).resolves.toEqual([
      expect.objectContaining({ resolvedAt: expect.any(String) }),
    ]);
  });

  it("reserves at most one owner-authorized replacement launch", async () => {
    await linkImplementation();
    await repository.putCompletionPolicyRevision({
      policyId: "replacement-production",
      revision: 1,
      requiredCiNames: ["CI"],
      productionEnvironments: ["production"],
      automaticRelease: false,
      createdAt: "2026-10-01T09:00:00.000Z",
    });
    await repository.putDeliveryActionRequest({
      id: recordId(883),
      workItemId: "github-work",
      kind: "deployment",
      provider: "github",
      evidenceKind: "deployment",
      evidenceExternalId: `${githubRepository}/deployments/20`,
      repository: githubRepository,
      commitSha: mergeSha,
      policyId: "replacement-production",
      policyRevision: 1,
      initiatingSessionId: null,
      unavailableSessionFallback: "launch_replacement",
      requestedAt: "2026-10-01T11:00:00.000Z",
    });
    await consumer.consume(githubDelivery());
    const failed = githubDelivery("deployment_status", 3);
    Object.assign(failed.payload.deployment_status as object, {
      state: "failure",
    });
    await consumer.consume(failed);
    const [recovery] = await repository.listDeliveryRecoveries({
      workItemId: "github-work",
    });
    if (!recovery) throw new Error("Expected a delivery recovery.");
    const launch = {
      id: recordId(884),
      recoveryId: recovery.id,
      kind: "replacement_launch" as const,
      targetSessionId: null,
      reservedAt: "2026-10-01T12:06:00.000Z",
    };

    await expect(repository.reserveDeliveryRecovery(launch)).resolves.toMatchObject({
      created: true,
    });
    await expect(
      repository.reserveDeliveryRecovery({ ...launch, id: recordId(885) }),
    ).rejects.toMatchObject({
      code: "duplicate_delivery_recovery_delivery",
    });
  });

  it("records a successful requested merge without recovery work", async () => {
    await linkImplementation();
    await repository.putCompletionPolicyRevision({
      policyId: "merge-production",
      revision: 1,
      requiredCiNames: ["CI"],
      productionEnvironments: ["production"],
      automaticRelease: false,
      createdAt: "2026-10-01T09:00:00.000Z",
    });
    await repository.putDeliveryActionRequest({
      id: recordId(886),
      workItemId: "github-work",
      kind: "merge",
      provider: "github",
      evidenceKind: "pull_request",
      evidenceExternalId: `${githubRepository}/pull/7`,
      repository: githubRepository,
      commitSha: mergeSha,
      policyId: "merge-production",
      policyRevision: 1,
      initiatingSessionId: "session:initiator",
      unavailableSessionFallback: "request_owner_attention",
      requestedAt: "2026-10-01T11:00:00.000Z",
    });

    await expect(consumer.consume(githubDelivery())).resolves.toBe("processed");

    await expect(
      repository.listDeliveryRecoveries({ workItemId: "github-work" }),
    ).resolves.toEqual([]);
    await expect(db.select().from(schema.deliveryActionResult)).resolves.toEqual([
      expect.objectContaining({ state: "success" }),
    ]);
    await expect(
      repository.listAttentionRequests({ workItemId: "github-work" }),
    ).resolves.toEqual([]);
  });

  it("reevaluates configured completion candidacy after correlated deliveries and replay", async () => {
    await linkImplementation();
    await repository.putCompletionPolicyRevision({
      policyId: "github-production",
      revision: 1,
      requiredCiNames: ["CI"],
      productionEnvironments: ["production"],
      automaticRelease: false,
      createdAt: "2026-10-01T09:00:00.000Z",
    });
    await repository.assignCompletionPolicy({
      workItemId: "github-work",
      policyId: "github-production",
      policyRevision: 1,
      assignedAt: "2026-10-01T09:01:00.000Z",
    });

    await consumer.consume(githubDelivery("deployment_status", 3));
    await consumer.consume(githubDelivery("workflow_run", 2));
    await consumer.consume(githubDelivery());
    const candidate = await repository.getCompletionCandidate("github-work");

    expect(candidate).toMatchObject({
      workItemId: "github-work",
      policyId: "github-production",
      policyRevision: 1,
      candidate: true,
      reasons: [],
    });
    await expect(consumer.consume(githubDelivery())).resolves.toBe("processed");
    expect(await repository.getCompletionCandidate("github-work")).toEqual(candidate);
    expect(await repository.getWorkItem("github-work")).toMatchObject({
      lifecycle: "open",
    });
  });

  it("automatically releases from stored evidence once and ignores duplicate delivery", async () => {
    await linkImplementation();
    await repository.putCompletionPolicyRevision({
      policyId: "github-automatic",
      revision: 1,
      requiredCiNames: ["CI"],
      productionEnvironments: ["production"],
      automaticRelease: true,
      createdAt: "2026-10-01T09:00:00.000Z",
    });
    await repository.assignCompletionPolicy({
      workItemId: "github-work",
      policyId: "github-automatic",
      policyRevision: 1,
      assignedAt: "2026-10-01T09:01:00.000Z",
    });

    await consumer.consume(githubDelivery("deployment_status", 3));
    await consumer.consume(githubDelivery("workflow_run", 2));
    const mergeDelivery = githubDelivery();
    await consumer.consume(mergeDelivery);
    await expect(consumer.consume(mergeDelivery)).resolves.toBe("processed");

    expect(await repository.getWorkItem("github-work")).toMatchObject({
      lifecycle: "released",
      stage: "released",
    });
    const releases = await repository.listEvents({
      workItemId: "github-work",
      type: "work_item.lifecycle_changed",
      lifecycle: "released",
    });
    expect(releases).toHaveLength(1);
    expect(releases[0]?.data).toMatchObject({
      actor: "completion-policy",
      policyId: "github-automatic",
      policyRevision: 1,
      evidenceObservationIds: expect.arrayContaining([
        expect.any(String),
      ]),
    });
  });

  it("applies an enabled repository default when a PR link recovers retained evidence", async () => {
    await repository.createWorkItem({ id: "github-work", title: "Ship" });
    await repository.putCompletionPolicyRevision({
      policyId: "github-default",
      revision: 1,
      requiredCiNames: ["CI"],
      productionEnvironments: ["production"],
      automaticRelease: true,
      createdAt: "2026-10-01T09:00:00.000Z",
    });
    const policyDefault = {
      repository: githubRepository,
      revision: 1,
      policyId: "github-default",
      policyRevision: 1,
      enabled: true,
      createdAt: "2026-10-01T09:01:00.000Z",
    } as const;
    await expect(
      repository.putRepositoryCompletionPolicyDefaultRevision(policyDefault),
    ).resolves.toEqual(policyDefault);
    await expect(
      repository.putRepositoryCompletionPolicyDefaultRevision({
        ...policyDefault,
        enabled: false,
      }),
    ).rejects.toMatchObject({ code: "invalid_completion_policy_default" });

    await consumer.consume(githubDelivery("deployment_status", 3));
    await consumer.consume(githubDelivery("workflow_run", 2));
    await consumer.consume(githubDelivery());
    await repository.putWorkItemPullRequest({
      workItemId: "github-work",
      repository: githubRepository,
      number: 7,
      role: "implementation",
    });

    expect(await repository.getWorkItem("github-work")).toMatchObject({
      lifecycle: "released",
    });
    expect(await repository.getCompletionCandidate("github-work")).toMatchObject({
      candidate: true,
      policyId: "github-default",
      policyRevision: 1,
    });
  });

  it("fails closed when the latest repository default is disabled", async () => {
    await linkImplementation();
    await repository.putCompletionPolicyRevision({
      policyId: "github-default",
      revision: 1,
      requiredCiNames: ["CI"],
      productionEnvironments: ["production"],
      automaticRelease: true,
      createdAt: "2026-10-01T09:00:00.000Z",
    });
    await repository.putRepositoryCompletionPolicyDefaultRevision({
      repository: githubRepository,
      revision: 1,
      policyId: "github-default",
      policyRevision: 1,
      enabled: true,
      createdAt: "2026-10-01T09:01:00.000Z",
    });
    await repository.putRepositoryCompletionPolicyDefaultRevision({
      repository: githubRepository,
      revision: 2,
      policyId: "github-default",
      policyRevision: 1,
      enabled: false,
      createdAt: "2026-10-01T09:02:00.000Z",
    });

    await consumer.consume(githubDelivery("deployment_status", 3));
    await consumer.consume(githubDelivery("workflow_run", 2));
    await consumer.consume(githubDelivery());

    expect(await repository.getWorkItem("github-work")).toMatchObject({
      lifecycle: "open",
    });
    expect(await repository.getCompletionCandidate("github-work")).toBeNull();
  });

  it("requires linked repositories to agree and preserves explicit assignments", async () => {
    await repository.createWorkItem({
      id: "multi-repository-work",
      title: "Ship across repositories",
    });
    for (const [policyId, repositoryName] of [
      ["first-policy", "example/first"],
      ["second-policy", "example/second"],
    ] as const) {
      await repository.putCompletionPolicyRevision({
        policyId,
        revision: 1,
        requiredCiNames: ["CI"],
        productionEnvironments: ["production"],
        automaticRelease: true,
        createdAt: "2026-10-01T09:00:00.000Z",
      });
      await repository.putRepositoryCompletionPolicyDefaultRevision({
        repository: repositoryName,
        revision: 1,
        policyId,
        policyRevision: 1,
        enabled: true,
        createdAt: "2026-10-01T09:01:00.000Z",
      });
    }

    const linkImplementation = async (
      repositoryName: string,
      number: number,
    ): Promise<void> => {
      await repository.refreshPullRequest({
        repository: repositoryName,
        number,
        url: `https://github.com/${repositoryName}/pull/${number}`,
        headSha: commitSha(String(number)),
        acceptedHeadSha: commitSha(String(number)),
        mergeCommitSha: commitSha(String(number + 2)),
        state: "merged",
        draft: false,
        mergeability: "unknown",
        reviewDecision: "approved",
        checkSummary: "success",
        observedAt: "2026-10-01T10:00:00.000Z",
      });
      await repository.putWorkItemPullRequest({
        workItemId: "multi-repository-work",
        repository: repositoryName,
        number,
        role: "implementation",
      });
    };

    await linkImplementation("example/first", 1);
    await expect(
      repository.getCompletionCandidate("multi-repository-work"),
    ).resolves.toMatchObject({
      candidate: false,
      policyId: "first-policy",
      policyRevision: 1,
    });
    await expect(
      db
        .select({
          policyId: schema.workItemCompletionPolicy.policyId,
          assignmentSource:
            schema.workItemCompletionPolicy.assignmentSource,
        })
        .from(schema.workItemCompletionPolicy)
        .where(
          eq(
            schema.workItemCompletionPolicy.workItemId,
            "multi-repository-work",
          ),
        ),
    ).resolves.toEqual([
      { policyId: "first-policy", assignmentSource: "repository_default" },
    ]);

    await linkImplementation("example/second", 2);
    await expect(
      repository.getCompletionCandidate("multi-repository-work"),
    ).resolves.toBeNull();
    await expect(
      db
        .select()
        .from(schema.workItemCompletionPolicy)
        .where(
          eq(
            schema.workItemCompletionPolicy.workItemId,
            "multi-repository-work",
          ),
        ),
    ).resolves.toEqual([]);

    await repository.assignCompletionPolicy({
      workItemId: "multi-repository-work",
      policyId: "first-policy",
      policyRevision: 1,
      assignedAt: "2026-10-01T11:01:00.000Z",
    });
    await expect(
      repository.evaluateCompletionCandidateAndReleaseIfConfigured({
        id: recordId(907),
        workItemId: "multi-repository-work",
        evaluatedAt: "2026-10-01T11:02:00.000Z",
      }),
    ).resolves.toMatchObject({
      automaticReleaseOutcome: "completion_requirements_not_met",
      evaluation: { policyId: "first-policy", policyRevision: 1 },
    });
    await expect(
      db
        .select({
          policyId: schema.workItemCompletionPolicy.policyId,
          assignmentSource:
            schema.workItemCompletionPolicy.assignmentSource,
        })
        .from(schema.workItemCompletionPolicy)
        .where(
          eq(
            schema.workItemCompletionPolicy.workItemId,
            "multi-repository-work",
          ),
        ),
    ).resolves.toEqual([
      { policyId: "first-policy", assignmentSource: "explicit" },
    ]);
  });

  it("keeps an active worker lease fenced during automatic evaluation and concurrent release", async () => {
    await linkImplementation();
    await repository.putCompletionPolicyRevision({
      policyId: "github-automatic",
      revision: 1,
      requiredCiNames: ["CI"],
      productionEnvironments: ["production"],
      automaticRelease: true,
      createdAt: "2026-10-01T09:00:00.000Z",
    });
    await repository.assignCompletionPolicy({
      workItemId: "github-work",
      policyId: "github-automatic",
      policyRevision: 1,
      assignedAt: "2026-10-01T09:01:00.000Z",
    });
    const activeLease = await repository.claimWorkItem({
      workItemId: "github-work",
      workerId: "worker-a",
      leaseId: recordId(905),
      leaseDurationSeconds: 900,
    });
    if (!activeLease) throw new Error("Expected an active lease.");

    await consumer.consume(githubDelivery("deployment_status", 3));
    await consumer.consume(githubDelivery("workflow_run", 2));
    const mergeDelivery = githubDelivery();
    await consumer.consume(mergeDelivery);
    expect(await repository.getCompletionCandidate("github-work")).toMatchObject({
      candidate: true,
    });
    expect(await repository.getCurrentLease("github-work")).toEqual(activeLease);
    expect(await repository.getWorkItem("github-work")).toMatchObject({
      lifecycle: "open",
      stage: "in_progress",
    });

    await Promise.all([
      consumer.consume(mergeDelivery),
      repository.terminateClaimedWorkItem({
        leaseId: activeLease.id,
        epoch: activeLease.epoch,
        workItemId: "github-work",
        outcome: "released",
        ...completionEvidence,
      }),
    ]);
    expect(
      await repository.listEvents({
        workItemId: "github-work",
        type: "work_item.lifecycle_changed",
        lifecycle: "released",
      }),
    ).toHaveLength(1);
    expect(await repository.listLeases("github-work")).toEqual([
      expect.objectContaining({ id: activeLease.id, outcome: "released" }),
    ]);
  });

  it("deduplicates concurrent queue redelivery and equivalent facts with a new delivery ID", async () => {
    await linkImplementation();
    const delivery = githubDelivery();
    expect(await Promise.all([consumer.consume(delivery), consumer.consume(delivery)])).toEqual(["processed", "processed"]);
    expect(await consumer.consume(githubDelivery("pull_request", 4))).toBe("processed");
    expect(await repository.listWorkItemDeliveryEvidence({ workItemId: "github-work" })).toHaveLength(1);
    await expect(consumer.consume({ ...delivery, payloadDigest: "f".repeat(64) })).rejects.toMatchObject({ code: "external_delivery_reused" });
    expect(await disposition(delivery)).toBe("processed");
  });

  it("ignores incomplete workflows and stores sanitized failure dispositions", async () => {
    const ignored = githubDelivery("workflow_run", 2);
    ignored.payload.action = "requested";
    expect(await consumer.consume(ignored)).toBe("ignored");
    expect(await consumer.consume(ignored)).toBe("ignored");
    const malformed = githubDelivery();
    malformed.payload.pull_request = null;
    await expect(consumer.consume(malformed)).rejects.toThrow();
    expect(await disposition(malformed)).toBe("failed");
    const [failed] = await db.select().from(schema.githubDeliveryProcessing).where(eq(schema.githubDeliveryProcessing.deliveryId, malformed.deliveryId));
    expect(failed).toMatchObject({ observation: null, failureCode: "invalid_observation" });
  });

  it("rolls back projections and retries after a database failure", async () => {
    await linkImplementation();
    await db.execute(sql`create function test_reject_github_evidence() returns trigger language plpgsql as $$ begin raise exception 'private database details'; end $$`);
    await db.execute(sql`create trigger test_reject_github_evidence before insert on delivery_evidence_observations for each row execute function test_reject_github_evidence()`);
    try {
      await expect(consumer.consume(githubDelivery())).rejects.toThrow();
      expect(await disposition(githubDelivery())).toBe("failed");
      const [pr] = await db.select().from(schema.pullRequest);
      expect(pr?.state).toBe("open");
      const [failure] = await db.select().from(schema.githubDeliveryProcessing);
      expect(failure?.failureCode).toBe("processing_failed");
    } finally {
      await db.execute(sql`drop trigger test_reject_github_evidence on delivery_evidence_observations`);
      await db.execute(sql`drop function test_reject_github_evidence()`);
    }
    expect(await consumer.consume(githubDelivery())).toBe("processed");
    expect(await repository.listWorkItemDeliveryEvidence({ workItemId: "github-work" })).toHaveLength(1);
  });

  it("keeps newer projections when old PR and deployment events arrive late", async () => {
    await linkImplementation();
    await consumer.consume(githubDelivery());
    await consumer.consume(githubDelivery("deployment_status", 3));
    const oldPr = githubDelivery("pull_request", 4);
    Object.assign(oldPr.payload.pull_request as object, { merged: false, state: "open", updated_at: "2026-10-01T11:00:00.000Z" });
    await consumer.consume(oldPr);
    const oldDeployment = githubDelivery("deployment_status", 5);
    Object.assign(oldDeployment.payload.deployment_status as object, { state: "pending", created_at: "2026-10-01T11:00:00.000Z" });
    await consumer.consume(oldDeployment);
    const [pr] = await db.select().from(schema.pullRequest);
    expect(pr).toMatchObject({ state: "merged", acceptedHeadSha: headSha, mergeCommitSha: mergeSha });
    const current = await repository.listCurrentDeliveryEvidence();
    expect(current.filter((item) => item.kind === "deployment")[0]?.state).toBe("success");
  });

  it("does not infer links from branches, titles, mismatched repositories, or SHAs", async () => {
    await linkImplementation();
    const unrelated = githubDelivery("workflow_run", 2);
    Object.assign(unrelated.payload.workflow_run as object, { head_sha: "c".repeat(40), head_branch: "github-work", name: "github-work" });
    expect(await consumer.consume(unrelated)).toBe("unmatched");
    const otherRepository = { ...githubDelivery("deployment_status", 3), repository: "other/site" };
    otherRepository.payload.repository = { full_name: "other/site" };
    expect(await consumer.consume(otherRepository)).toBe("unmatched");
    await consumer.consume(githubDelivery());
    expect(await disposition(unrelated)).toBe("unmatched");
    expect(await disposition(otherRepository)).toBe("unmatched");
  });

  it("orders same-second PR, CI attempt, and deployment status observations independently of arrival", async () => {
    await linkImplementation();
    await consumer.consume(githubDelivery());
    const open = githubDelivery("pull_request", 4);
    Object.assign(open.payload.pull_request as object, { merged: false, state: "open" });
    await consumer.consume(open);
    const newerRun = githubDelivery("workflow_run", 2);
    Object.assign(newerRun.payload.workflow_run as object, { run_attempt: 2, conclusion: "failure" });
    await consumer.consume(newerRun);
    await consumer.consume(githubDelivery("workflow_run", 5));
    const deployment = githubDelivery("deployment_status", 3);
    await consumer.consume(deployment);
    const olderStatus = githubDelivery("deployment_status", 6);
    Object.assign(olderStatus.payload.deployment_status as object, { id: 20, state: "pending" });
    await consumer.consume(olderStatus);
    const current = await repository.listCurrentDeliveryEvidence();
    expect(current.find((item) => item.kind === "pull_request")?.state).toBe("success");
    expect(current.find((item) => item.kind === "ci")?.state).toBe("failure");
    expect(current.find((item) => item.kind === "deployment")?.state).toBe("success");
    // A newer occurrence of the same state can reuse the immutable fact while
    // advancing its provider sequence, including a distinct status source URL.
    const failure = githubDelivery("deployment_status", 7);
    Object.assign(failure.payload.deployment_status as object, { id: 22, state: "failure" });
    await consumer.consume(failure);
    const success = githubDelivery("deployment_status", 8);
    Object.assign(success.payload.deployment_status as object, { id: 23, url: "https://api.github.com/repos/example/site/deployments/20/statuses/23" });
    await consumer.consume(success);
    expect((await repository.listCurrentDeliveryEvidence()).find((item) => item.kind === "deployment")?.state).toBe("success");
  });

  it("rejects incompatible facts that reuse the same provider observation identity", async () => {
    await linkImplementation();
    await consumer.consume(githubDelivery("workflow_run", 2));
    const conflicting = githubDelivery("workflow_run", 3);
    Object.assign(conflicting.payload.workflow_run as object, { head_sha: mergeSha });
    await expect(consumer.consume(conflicting)).rejects.toThrow("Malformed GitHub observation");
    expect(await disposition(conflicting)).toBe("failed");
    expect((await repository.listCurrentDeliveryEvidence())[0]?.commitSha).toBe(headSha);
  });

  it("does not correlate related links and recovers unmatched deliveries after explicit linking", async () => {
    await linkImplementation("related");
    expect(await consumer.consume(githubDelivery())).toBe("unmatched");
    expect(await consumer.consume(githubDelivery("workflow_run", 2))).toBe("unmatched");
    expect(await consumer.consume(githubDelivery("deployment_status", 3))).toBe("unmatched");
    await repository.putWorkItemPullRequest({ workItemId: "github-work", repository: githubRepository, number: 7, role: "implementation" });
    // Linking is the only repair trigger here. No second provider event is sent.
    expect(await repository.listWorkItemDeliveryEvidence({ workItemId: "github-work" })).toHaveLength(3);
    expect(await disposition(githubDelivery())).toBe("processed");
    expect(await disposition(githubDelivery("workflow_run", 2))).toBe("processed");
    expect(await disposition(githubDelivery("deployment_status", 3))).toBe("processed");
    expect(await consumer.consume(githubDelivery())).toBe("processed");
  });

  it("batches new immutable receipts and validates duplicate digests independently", async () => {
    const batch = [githubDelivery(), githubDelivery("workflow_run", 2)];
    const insert = vi.spyOn(WorkGraphRepository.prototype, "insertExternalDeliveries");
    try {
      await consumer.prepareBatch(batch);
      for (const delivery of batch) expect(await consumer.consume(delivery)).toBe("unmatched");
      expect(insert).toHaveBeenCalledTimes(1);
      await consumer.prepareBatch(batch);
      await expect(consumer.consume({ ...githubDelivery(), payloadDigest: "a".repeat(64) }))
        .rejects.toThrow("different payload");
      expect(await consumer.consume(githubDelivery("workflow_run", 2))).toBe("unmatched");
    } finally {
      insert.mockRestore();
    }
  });

  it("does not replay an unlinked commit backlog on each PR refresh", async () => {
    const metrics = createDatabaseQueryMetrics();
    const measured = createDb(databaseURL, { metrics });
    try {
      const observer = new GitHubDeliveryConsumer(measured);
      expect(await observer.consume(githubDelivery())).toBe("unmatched");
      const initialQueries = metrics.queryCount;
      for (let n = 2; n <= 11; n++) {
        await consumer.consume(githubDelivery("workflow_run", n));
      }
      Object.assign(metrics, createDatabaseQueryMetrics());
      expect(await observer.consume(githubDelivery("pull_request", 12))).toBe("unmatched");
      expect(metrics.queryCount).toBeLessThanOrEqual(initialQueries);
      expect(await disposition(githubDelivery("workflow_run", 2))).toBe("unmatched");
    } finally {
      await closeDb(measured);
    }
  });

  it("keeps an ambiguous shared commit unmatched", async () => {
    await linkImplementation();
    const snapshot = normalizeGitHubDelivery(githubDelivery())?.pullRequest;
    if (!snapshot) throw new Error("Missing fixture");
    await repository.refreshPullRequest({ ...snapshot, number: 8, url: "https://github.com/example/site/pull/8" });
    await repository.putWorkItemPullRequest({ workItemId: "github-work", repository: githubRepository, number: 8, role: "implementation" });
    expect(await consumer.consume(githubDelivery("workflow_run", 2))).toBe("unmatched");
  });

  it("rolls back the implementation link when reconciliation fails", async () => {
    await linkImplementation("related");
    await consumer.consume(githubDelivery());
    const before = await repository.listEvents();
    const fail = vi.spyOn(WorkGraphRepository.prototype, "recordEvidenceObservation")
      .mockRejectedValueOnce(new Error("Evidence write unavailable"));
    try {
      await expect(repository.putWorkItemPullRequest({ workItemId: "github-work", repository: githubRepository, number: 7, role: "implementation" }))
        .rejects.toThrow("Evidence write unavailable");
      const [link] = await db.select().from(schema.workItemPullRequest);
      expect(link?.role).toBe("related");
      expect(await disposition(githubDelivery())).toBe("unmatched");
      expect(await repository.listEvents()).toEqual(before);
    } finally {
      fail.mockRestore();
    }
  });

  it("retains head CI provenance when the accepted head is also the merged commit", async () => {
    await linkImplementation();
    const merge = githubDelivery();
    Object.assign(merge.payload.pull_request as object, { merge_commit_sha: headSha });
    await consumer.consume(merge);
    await consumer.consume(githubDelivery("workflow_run", 2));
    const current = await repository.listCurrentDeliveryEvidence();
    expect(current.find((item) => item.kind === "ci")?.correlationKind).toBe("pull_request_head");
    expect(current.find((item) => item.kind === "pull_request")?.correlationKind).toBe("pull_request_merge");
  });
});

describe("database request limits", () => {
  it("sets every session limit below the client request budget", async () => {
    const [settings] = await db.execute<{
      idle_in_transaction_session_timeout: string;
      lock_timeout: string;
      statement_timeout: string;
      transaction_timeout: string;
    }>(sql`
      select
        current_setting('lock_timeout') as lock_timeout,
        current_setting('statement_timeout') as statement_timeout,
        current_setting(
          'idle_in_transaction_session_timeout'
        ) as idle_in_transaction_session_timeout,
        current_setting('transaction_timeout') as transaction_timeout
    `);

    expect(settings).toEqual({
      lock_timeout: "5s",
      statement_timeout: "15s",
      idle_in_transaction_session_timeout: "10s",
      transaction_timeout: "20s",
    });
  });

  it("bounds a global-lock wait and rolls back the whole mutation", async () => {
    const timedDb = createDb(databaseURL);
    const timedRepository = new WorkGraphRepository(timedDb);
    const idempotencyKey = recordId(990);
    let markLockAcquired: () => void = () => undefined;
    const lockAcquired = new Promise<void>((resolve) => {
      markLockAcquired = resolve;
    });
    let releaseLock: () => void = () => undefined;
    const lockMayRelease = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const blocker = db.transaction(async (transaction) => {
      await transaction
        .select({ id: schema.graphMutationLock.id })
        .from(schema.graphMutationLock)
        .where(eq(schema.graphMutationLock.id, "global"))
        .for("update");
      markLockAcquired();
      await lockMayRelease;
    });
    await lockAcquired;

    const startedAt = Date.now();
    let databaseError: DatabaseError | undefined;
    try {
      databaseError = await rejectedDatabaseError(
        timedRepository.createWorkItem(
          { id: "timed-out-work", title: "Timed out work" },
          { idempotencyKey },
        ),
      );
    } finally {
      releaseLock();
      await blocker;
      await closeDb(timedDb);
    }

    expect(databaseError?.code).toBe("55P03");
    expect(Date.now() - startedAt).toBeLessThan(7_000);
    await expect(repository.getWorkItem("timed-out-work")).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "work_item_not_found",
      }),
    );
    expect(
      await db
        .select({ id: schema.idempotencyKey.id })
        .from(schema.idempotencyKey)
        .where(eq(schema.idempotencyKey.id, idempotencyKey)),
    ).toEqual([]);
    expect(
      await repository.listEvents({ workItemId: "timed-out-work" }),
    ).toEqual([]);
    expect(await db.select().from(schema.lease)).toEqual([]);
    expect(await db.select().from(schema.note)).toEqual([]);

    await expect(
      repository.createWorkItem(
        { id: "timed-out-work", title: "Timed out work" },
        { idempotencyKey },
      ),
    ).resolves.toEqual(expect.objectContaining({ id: "timed-out-work" }));
  });
});

describe("work-item context persistence", () => {
  it("upserts typed records and resolves inherited context in claim order", async () => {
    await repository.putKnowledgeScope({
      id: "initiative",
      kind: "initiative",
      title: "Initiative",
      canonicalUrl: "https://example.test/initiatives/one",
      markdownUrl: "https://example.test/initiatives/one.md",
    });
    await repository.putKnowledgeScope({
      id: "project",
      kind: "project",
      title: "Project",
      canonicalUrl: "https://example.test/projects/one",
      markdownUrl: "https://example.test/projects/one.md",
    });
    await repository.addKnowledgeScopeRelationship({
      parentKnowledgeScopeId: "initiative",
      childKnowledgeScopeId: "project",
    });
    await repository.createWorkItem({
      id: "parent",
      title: "Parent",
      schedulingInitiativeId: "initiative",
      schedulingProjectId: "project",
    });
    await repository.createWorkItem({
      id: "child",
      title: "Child",
      parentId: "parent",
    });

    await repository.putWorkItemContext({
      workItemId: "parent",
      kind: "brief",
      content: "Parent brief.",
    });
    await repository.putWorkItemContext({
      workItemId: "parent",
      kind: "acceptance_criteria",
      content: "The context is ordered.",
    });
    await repository.putWorkItemContext(
      {
        workItemId: "child",
        kind: "brief",
        content: "Child brief.",
      },
      { idempotencyKey: recordId(301) },
    );
    await repository.putWorkItemContext(
      {
        workItemId: "child",
        kind: "brief",
        content: "Child brief.",
      },
      { idempotencyKey: recordId(301) },
    );
    await repository.putWorkItemArchitectureDecision({
      workItemId: "parent",
      title: "Governing decision",
      url: "https://example.test/adrs/governing",
      role: "governing",
    });
    await repository.putWorkItemArchitectureDecision({
      workItemId: "child",
      title: "Background decision",
      url: "https://example.test/adrs/background",
      role: "background",
    });
    await repository.putWorkItemReference({
      workItemId: "parent",
      title: "Parent reference",
      url: "https://example.test/references/parent",
    });
    await repository.putWorkItemReference({
      workItemId: "child",
      title: "Child reference",
      url: "https://example.test/references/child",
    });

    const graph = await repository.load();
    expect(graph.contexts).toHaveLength(3);
    expect(graph.architectureDecisions).toHaveLength(2);
    expect(graph.references).toHaveLength(2);
    expect(
      (await repository.resolveWorkItemContext("child")).map((record) =>
        record.kind === "architecture_decision"
          ? `${record.kind}:${record.role}:${record.sourceWorkItemId}`
          : `${record.kind}:${record.sourceWorkItemId}`,
      ),
    ).toEqual([
      "brief:child",
      "acceptance_criteria:parent",
      "architecture_decision:background:child",
      "architecture_decision:governing:parent",
      "project:parent",
      "initiative:parent",
      "reference:child",
      "reference:parent",
    ]);
  });

  it("keeps unrelated tickets out of inherited context reads", async () => {
    await repository.createWorkItem({ id: "root", title: "Root" });
    await repository.createWorkItem({ id: "leaf", title: "Leaf", parentId: "root" });
    await repository.putWorkItemContext({
      workItemId: "root",
      kind: "brief",
      content: "Inherited",
    });
    const metrics = createDatabaseQueryMetrics();
    const measured = createDb(databaseURL, { metrics });
    try {
      const reader = new WorkGraphRepository(measured);
      const expected = await reader.resolveWorkItemContext("leaf");
      expect(expected).toContainEqual(expect.objectContaining({ sourceWorkItemId: "root" }));
      const rows = metrics.resultRowCount;
      await repository.createWorkItem({ id: "other", title: "Other" });
      await repository.putWorkItemContext({
        workItemId: "other",
        kind: "brief",
        content: "Unrelated",
      });
      Object.assign(metrics, createDatabaseQueryMetrics());
      expect(await reader.resolveWorkItemContext("leaf")).toEqual(expected);
      expect(metrics.resultRowCount).toBe(rows);
    } finally {
      await closeDb(measured);
    }
  });

  it("removes an architecture-decision link by its normalized URL", async () => {
    await repository.createWorkItem({ id: "ticket", title: "Ticket" });
    await repository.putWorkItemArchitectureDecision({
      workItemId: "ticket",
      title: "Withdrawn draft",
      url: "https://example.test/adrs/050",
      role: "background",
    });
    const identity = {
      workItemId: "ticket",
      url: "https://example.test/adrs/050",
    };
    const options = { idempotencyKey: recordId(304) };

    await expect(
      repository.removeWorkItemArchitectureDecision(identity, options),
    ).resolves.toEqual(identity);
    await expect(
      repository.removeWorkItemArchitectureDecision(identity, options),
    ).resolves.toEqual(identity);

    expect((await repository.load()).architectureDecisions).toEqual([]);
    const events = await repository.listEvents({ workItemId: "ticket" });
    expect(events.map(({ type }) => type)).toEqual([
      "work_item.created",
      "context.put",
      "context.removed",
    ]);
    expect(events.at(-1)?.data).toEqual({
      kind: "architecture_decision",
      url: "https://example.test/adrs/050",
    });
    await expect(
      repository.removeWorkItemArchitectureDecision(identity, {
        idempotencyKey: recordId(305),
      }),
    ).rejects.toMatchObject({ code: "architecture_decision_not_found" });
  });

  it("refreshes one PR snapshot independently from its many work-item links", async () => {
    await repository.createWorkItem({ id: "first", title: "First" });
    await repository.createWorkItem({ id: "second", title: "Second" });
    await expect(
      repository.putWorkItemPullRequest({
        workItemId: "first",
        repository: "example/missing",
        number: 1,
        role: "related",
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "pull_request_not_found",
      }),
    );
    const snapshot = {
      repository: "Example/Work-Graph",
      number: 42,
      url: "https://github.com/example/work-graph/pull/42",
      headSha: "0123456789abcdef0123456789abcdef01234567",
      acceptedHeadSha: null,
      mergeCommitSha: null,
      state: "open" as const,
      draft: true,
      mergeability: "unknown" as const,
      reviewDecision: null,
      checkSummary: "pending" as const,
      observedAt: "2026-09-20T10:00:00.000Z",
    };
    await repository.refreshPullRequest(snapshot, {
      idempotencyKey: recordId(302),
    });
    await repository.refreshPullRequest(snapshot, {
      idempotencyKey: recordId(302),
    });
    const firstLink = {
      workItemId: "first",
      repository: "example/work-graph",
      number: 42,
      role: "implementation" as const,
    };
    await repository.putWorkItemPullRequest(firstLink, {
      idempotencyKey: recordId(303),
    });
    await repository.putWorkItemPullRequest(firstLink, {
      idempotencyKey: recordId(303),
    });
    await repository.putWorkItemPullRequest({
      workItemId: "second",
      repository: "example/work-graph",
      number: 42,
      role: "evidence",
    });
    await repository.refreshPullRequest({
      ...snapshot,
      repository: "example/work-graph",
      headSha: "abcdef0123456789abcdef0123456789abcdef01",
      draft: false,
      mergeability: "mergeable",
      reviewDecision: "approved",
      checkSummary: "success",
      observedAt: "2026-09-20T11:00:00.000Z",
    });
    await repository.refreshPullRequest(snapshot);

    const graph = await repository.load();
    expect(graph.pullRequests).toEqual([
      expect.objectContaining({
        repository: "example/work-graph",
        number: 42,
        draft: false,
        checkSummary: "success",
        observedAt: "2026-09-20T11:00:00.000Z",
      }),
    ]);
    expect(graph.workItemPullRequests).toHaveLength(2);
    expect(await repository.resolveWorkItemContext("first")).toContainEqual(
      expect.objectContaining({
        kind: "pull_request",
        role: "implementation",
        pullRequest: expect.objectContaining({ headSha: "abcdef0123456789abcdef0123456789abcdef01" }),
      }),
    );
    expect((await repository.getWorkItem("second")).stage).toBe("ready");
  });
});

describe("delivery evidence persistence", () => {
  const storeObservation = async (
    suffix: number,
    overrides: Partial<DeliveryEvidenceObservation> = {},
  ) => {
    const deliveryExternalId = `delivery-${suffix}`;
    await repository.recordExternalDelivery({
      provider: "github",
      externalId: deliveryExternalId,
      payloadDigest: suffix.toString(16).padStart(64, "0"),
      receivedAt: new Date(Date.UTC(2026, 8, 22, 10, 0, suffix)).toISOString(),
      ingestedAt: new Date(Date.UTC(2026, 8, 22, 11, 0, suffix)).toISOString(),
    });
    return repository.recordEvidenceObservation({
      id: recordId(600 + suffix),
      deliveryProvider: "github",
      deliveryExternalId,
      provider: "github",
      externalId: `evidence-${suffix}`,
      repository: "example/work-graph",
      commitSha: commitSha("a"),
      kind: "ci",
      state: "success",
      name: "verify",
      environment: null,
      sourceUrl: `https://github.com/example/work-graph/actions/runs/${suffix}`,
      providerObservedAt: new Date(
        Date.UTC(2026, 8, 22, 10, 0, suffix),
      ).toISOString(),
      ingestedAt: new Date(
        Date.UTC(2026, 8, 22, 11, 0, suffix),
      ).toISOString(),
      correlationKind: "pull_request_head",
      pullRequestRepository: "example/work-graph",
      pullRequestNumber: 1,
      ...overrides,
    });
  };

  it("deduplicates deliveries and preserves out-of-order and unmatched observations", async () => {
    const latest = await storeObservation(1, {
      externalId: "workflow-1",
      providerObservedAt: "2026-09-22T12:00:00.000Z",
    });
    await expect(
      repository.recordEvidenceObservation({ ...latest, id: recordId(699) }),
    ).resolves.toEqual(latest);
    const replayedDelivery = await repository.recordExternalDelivery({
      provider: "github",
      externalId: "delivery-1",
      payloadDigest: "1".padStart(64, "0"),
      receivedAt: "2026-09-22T12:30:00.000Z",
      ingestedAt: "2026-09-22T12:30:01.000Z",
    });
    expect(replayedDelivery.receivedAt).not.toBe("2026-09-22T12:30:00.000Z");
    await expect(
      repository.recordExternalDelivery({
        ...replayedDelivery,
        payloadDigest: "f".repeat(64),
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "external_delivery_reused",
      }),
    );

    const stale = await storeObservation(2, {
      externalId: "workflow-1",
      state: "failure",
      providerObservedAt: "2026-09-22T11:00:00.000Z",
      ingestedAt: "2026-09-22T13:00:00.000Z",
    });
    const unmatched = await storeObservation(3, {
      externalId: "unmatched-deployment",
      kind: "deployment",
      environment: "production",
      correlationKind: "unmatched",
      pullRequestRepository: null,
      pullRequestNumber: null,
    });

    expect(await repository.listCurrentDeliveryEvidence()).toEqual([
      expect.objectContaining({ id: latest.id, state: "success" }),
      expect.objectContaining({
        id: unmatched.id,
        correlationKind: "unmatched",
      }),
    ]);
    expect(
      await db.select().from(schema.deliveryEvidenceObservation),
    ).toHaveLength(3);
    expect(stale.state).toBe("failure");
    expect(
      (
        await rejectedDatabaseError(
          db
            .update(schema.deliveryEvidenceObservation)
            .set({ state: "success" })
            .where(eq(schema.deliveryEvidenceObservation.id, stale.id)),
        )
      )?.code,
    ).toBe("55000");
  });

  it("records a policy-versioned candidate without changing lifecycle or an active lease", async () => {
    await repository.createWorkItem({ id: "delivery", title: "Ship delivery" });
    const pullRequests = [
      { number: 1, head: commitSha("a"), merge: commitSha("b") },
      { number: 2, head: commitSha("c"), merge: commitSha("d") },
    ];
    for (const pullRequest of pullRequests) {
      await repository.refreshPullRequest({
        repository: "example/work-graph",
        number: pullRequest.number,
        url: `https://github.com/example/work-graph/pull/${pullRequest.number}`,
        headSha: pullRequest.head,
        acceptedHeadSha: pullRequest.head,
        mergeCommitSha: pullRequest.merge,
        state: "merged",
        draft: false,
        mergeability: "unknown",
        reviewDecision: "approved",
        checkSummary: "success",
        observedAt: "2026-09-22T10:00:00.000Z",
      });
      await repository.putWorkItemPullRequest({
        workItemId: "delivery",
        repository: "example/work-graph",
        number: pullRequest.number,
        role: "implementation",
      });
    }
    await repository.putCompletionPolicyRevision({
      policyId: "repository-default",
      revision: 2,
      requiredCiNames: ["verify"],
      productionEnvironments: ["production"],
      automaticRelease: false,
      createdAt: "2026-09-22T09:00:00.000Z",
    });
    await repository.assignCompletionPolicy({
      workItemId: "delivery",
      policyId: "repository-default",
      policyRevision: 2,
      assignedAt: "2026-09-22T09:30:00.000Z",
    });
    let suffix = 10;
    for (const pullRequest of pullRequests) {
      await storeObservation(suffix, {
        externalId: `pr-${pullRequest.number}`,
        commitSha: pullRequest.merge,
        kind: "pull_request",
        name: null,
        correlationKind: "pull_request_merge",
        pullRequestNumber: pullRequest.number,
      });
      suffix += 1;
      await storeObservation(suffix, {
        externalId: `ci-${pullRequest.number}`,
        commitSha: pullRequest.head,
        pullRequestNumber: pullRequest.number,
      });
      suffix += 1;
      await storeObservation(suffix, {
        externalId: `deployment-${pullRequest.number}`,
        commitSha: pullRequest.merge,
        kind: "deployment",
        name: null,
        environment: "production",
        correlationKind: "pull_request_merge",
        pullRequestNumber: pullRequest.number,
      });
      suffix += 1;
    }
    const activeLease = await repository.claimWorkItem({
      leaseId: recordId(700),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "delivery",
    });
    if (!activeLease) throw new Error("Expected the claim to succeed.");
    const lifecycleEventsBefore = await repository.listEvents();

    const evaluation = await repository.evaluateCompletionCandidate({
      id: recordId(701),
      workItemId: "delivery",
      evaluatedAt: "2026-09-22T14:00:00.000Z",
    });

    expect(evaluation).toEqual(
      expect.objectContaining({
        policyId: "repository-default",
        policyRevision: 2,
        candidate: true,
        reasons: [],
      }),
    );
    await expect(
      repository.getCompletionCandidate("delivery"),
    ).resolves.toEqual(evaluation);
    await expect(repository.getCurrentLease("delivery")).resolves.toEqual(
      activeLease,
    );
    await expect(repository.getWorkItem("delivery")).resolves.toEqual(
      expect.objectContaining({ lifecycle: "open", stage: "in_progress" }),
    );
    expect(await repository.listEvents()).toEqual(lifecycleEventsBefore);

    const firstPullRequest = pullRequests[0];
    if (!firstPullRequest) throw new Error("Expected a pull request fixture.");
    const newerCi = await storeObservation(30, {
      externalId: "ci-1",
      commitSha: firstPullRequest.head,
      state: "failure",
      pullRequestNumber: 1,
    });
    const firstPage = await repository.listWorkItemDeliveryEvidence({
      workItemId: "delivery",
      limit: 4,
    });
    const firstPageCursor = firstPage.at(-1)?.id;
    if (!firstPageCursor) throw new Error("Expected a first evidence page.");
    const secondPage = await repository.listWorkItemDeliveryEvidence({
      workItemId: "delivery",
      cursor: firstPageCursor,
      limit: 4,
    });
    const history = [...firstPage, ...secondPage];
    expect(history).toHaveLength(7);
    expect(
      history.find(
        ({ current, externalId }) => externalId === "ci-1" && !current,
      ),
    ).toEqual(expect.objectContaining({ state: "success", projectedAt: null }));
    expect(history).toContainEqual(
      expect.objectContaining({ id: newerCi.id, current: true }),
    );
    await expect(
      repository.listWorkItemDeliveryEvidence({
        workItemId: "delivery",
        currentOnly: true,
      }),
    ).resolves.toHaveLength(6);
  });

  it("snapshots generated delivery targets and preserves earlier catalog decisions", async () => {
    await repository.putKnowledgeScope({
      id: "work-graph",
      kind: "project",
      title: "Work Graph",
      canonicalUrl: "https://example.test/projects/work-graph",
      markdownUrl: "https://example.test/projects/work-graph.md",
    });
    await repository.createWorkItem({
      id: "generated-targets",
      title: "Resolve generated targets",
      schedulingProjectId: "work-graph",
    });
    const deliveryTarget = (id: string, environment: string) => ({
      id: `delivery-target:work-graph/${id}`,
      projectId: "project:work-graph",
      repository: "example/work-graph",
      sourcePaths: [
        {
          path: "packages/work-graph-domain",
          mode: "shared" as const,
          subjects: ["component:work-graph/work-graph-domain"],
        },
      ],
      subjects: [
        "component:work-graph/work-graph-domain",
        `workload:work-graph/${id}`,
      ],
      sharedHostId: null,
      requiredCiNames: [`${id} CI`],
      productionEnvironments: [environment],
    });
    const targets = [
      deliveryTarget("api", "production-api"),
      deliveryTarget("observer", "production-observer"),
    ];
    await repository.putDeliveryMetadataRevision(
      {
        repository: "example/work-graph",
        sourceRevision: "catalog-v1",
        targets,
      },
      "2026-09-22T09:00:00.000Z",
    );
    await repository.refreshPullRequest({
      repository: "example/work-graph",
      number: 91,
      url: "https://github.com/example/work-graph/pull/91",
      headSha: commitSha("7"),
      acceptedHeadSha: null,
      mergeCommitSha: null,
      state: "open",
      draft: false,
      mergeability: "mergeable",
      reviewDecision: "approved",
      checkSummary: "success",
      observedAt: "2026-09-22T10:00:00.000Z",
      changedPaths: ["packages/work-graph-domain/src/evidence.ts"],
    });
    await repository.putWorkItemPullRequest({
      workItemId: "generated-targets",
      repository: "example/work-graph",
      number: 91,
      role: "implementation",
    });

    const [first] = await db
      .select()
      .from(schema.workItemPullRequestDeliveryResolution);
    expect(first).toMatchObject({
      metadataSourceRevision: "catalog-v1",
      changedPaths: ["packages/work-graph-domain/src/evidence.ts"],
      failureCode: null,
      subjects: [
        "component:work-graph/work-graph-domain",
        "workload:work-graph/api",
        "workload:work-graph/observer",
      ],
      targets: [
        { id: "delivery-target:work-graph/api" },
        { id: "delivery-target:work-graph/observer" },
      ],
    });

    await repository.putDeliveryMetadataRevision(
      {
        repository: "example/work-graph",
        sourceRevision: "catalog-v2",
        targets: [
          deliveryTarget("api", "production-api-v2"),
          deliveryTarget("observer", "production-observer"),
        ],
      },
      "2026-09-22T11:00:00.000Z",
    );
    await repository.putDeliveryMetadataRevision(
      {
        repository: "example/work-graph",
        sourceRevision: "catalog-redelivered-old",
        targets,
      },
      "2026-09-22T08:00:00.000Z",
    );
    await repository.putDeliveryTargetOverride({
      workItemId: "generated-targets",
      targetIds: ["delivery-target:work-graph/api"],
      updatedAt: "2026-09-22T12:00:00.000Z",
    });
    await expect(
      repository.putDeliveryTargetOverride({
        workItemId: "generated-targets",
        targetIds: ["delivery-target:recipe-site/site-ui"],
        updatedAt: "2026-09-22T13:00:00.000Z",
      }),
    ).rejects.toMatchObject({ code: "delivery_override_outside_policy" });

    const resolutions = await db
      .select()
      .from(schema.workItemPullRequestDeliveryResolution)
      .where(
        eq(
          schema.workItemPullRequestDeliveryResolution.workItemId,
          "generated-targets",
        ),
      )
      .orderBy(schema.workItemPullRequestDeliveryResolution.resolvedAt);
    expect(resolutions).toHaveLength(3);
    expect(
      resolutions.find(
        ({ metadataSourceRevision }) =>
          metadataSourceRevision === "catalog-v1",
      ),
    ).toMatchObject({
      metadataSourceRevision: "catalog-v1",
      targets: [
        { productionEnvironments: ["production-api"] },
        { productionEnvironments: ["production-observer"] },
      ],
    });
    expect(
      resolutions.find(({ overrideTargetIds }) => overrideTargetIds.length > 0),
    ).toMatchObject({
      metadataSourceRevision: "catalog-v2",
      overrideTargetIds: ["delivery-target:work-graph/api"],
      targets: [
        {
          id: "delivery-target:work-graph/api",
          productionEnvironments: ["production-api-v2"],
        },
      ],
    });

    const catalogV3 = {
      repository: "example/work-graph",
      sourceRevision: "catalog-v3",
      targets: [
        deliveryTarget("api", "production-api-v3"),
        deliveryTarget("observer", "production-observer"),
      ],
    };
    await repository.putDeliveryMetadataRevision(
      catalogV3,
      "2026-09-22T14:00:00.000Z",
      { reconcileLinkedPullRequests: false },
    );
    const currentResolutionRevision = async () => {
      const [current] = await db
        .select({
          sourceRevision:
            schema.workItemPullRequestDeliveryResolution.metadataSourceRevision,
        })
        .from(schema.workItemPullRequestCurrentDeliveryResolution)
        .innerJoin(
          schema.workItemPullRequestDeliveryResolution,
          eq(
            schema.workItemPullRequestDeliveryResolution.id,
            schema.workItemPullRequestCurrentDeliveryResolution.resolutionId,
          ),
        )
        .where(
          eq(
            schema.workItemPullRequestCurrentDeliveryResolution.workItemId,
            "generated-targets",
          ),
        );
      return current?.sourceRevision;
    };
    await expect(currentResolutionRevision()).resolves.toBe("catalog-v2");

    await repository.putDeliveryMetadataRevision(
      catalogV3,
      "2026-09-22T14:00:00.000Z",
    );
    await expect(currentResolutionRevision()).resolves.toBe("catalog-v3");
  });

  it("fails completion closed while delivery target resolution is stale", async () => {
    const repositoryName = "example/stale-resolution";
    const headSha = commitSha("e");
    const mergeSha = commitSha("f");
    const catalog = (sourceRevision: string, environment: string) => ({
      repository: repositoryName,
      sourceRevision,
      targets: [
        {
          id: "delivery-target:stale-resolution/api",
          projectId: "project:stale-resolution",
          repository: repositoryName,
          sourcePaths: [
            {
              path: "workers/api",
              mode: "exclusive" as const,
              subjects: ["component:stale-resolution/api"],
            },
          ],
          subjects: ["component:stale-resolution/api"],
          sharedHostId: null,
          requiredCiNames: ["verify"],
          productionEnvironments: [environment],
        },
      ],
    });
    await repository.createWorkItem({
      id: "stale-resolution",
      title: "Reject stale resolution",
    });
    await repository.putDeliveryMetadataRevision(
      catalog("catalog-v1", "production-v1"),
      "2026-09-22T09:00:00.000Z",
    );
    await repository.refreshPullRequest({
      repository: repositoryName,
      number: 93,
      url: `https://github.com/${repositoryName}/pull/93`,
      headSha,
      acceptedHeadSha: headSha,
      mergeCommitSha: mergeSha,
      state: "merged",
      draft: false,
      mergeability: "unknown",
      reviewDecision: "approved",
      checkSummary: "success",
      observedAt: "2026-09-22T10:00:00.000Z",
      changedPaths: ["workers/api/src/index.ts"],
    });
    await repository.putWorkItemPullRequest({
      workItemId: "stale-resolution",
      repository: repositoryName,
      number: 93,
      role: "implementation",
    });
    await repository.putCompletionPolicyRevision({
      policyId: "stale-resolution-policy",
      revision: 1,
      requiredCiNames: ["verify"],
      productionEnvironments: ["production-v1"],
      automaticRelease: false,
      createdAt: "2026-09-22T09:30:00.000Z",
    });
    await repository.assignCompletionPolicy({
      workItemId: "stale-resolution",
      policyId: "stale-resolution-policy",
      policyRevision: 1,
      assignedAt: "2026-09-22T09:31:00.000Z",
    });
    await storeObservation(80, {
      repository: repositoryName,
      externalId: "stale-resolution-pr",
      commitSha: mergeSha,
      kind: "pull_request",
      name: null,
      correlationKind: "pull_request_merge",
      pullRequestRepository: repositoryName,
      pullRequestNumber: 93,
    });
    await storeObservation(81, {
      repository: repositoryName,
      externalId: "stale-resolution-ci",
      commitSha: headSha,
      pullRequestRepository: repositoryName,
      pullRequestNumber: 93,
    });
    await storeObservation(82, {
      repository: repositoryName,
      externalId: "stale-resolution-deployment",
      commitSha: mergeSha,
      kind: "deployment",
      name: null,
      environment: "production-v1",
      correlationKind: "pull_request_merge",
      pullRequestRepository: repositoryName,
      pullRequestNumber: 93,
    });
    await expect(
      repository.evaluateCompletionCandidate({
        id: recordId(780),
        workItemId: "stale-resolution",
        evaluatedAt: "2026-09-22T12:00:00.000Z",
      }),
    ).resolves.toMatchObject({ candidate: true, reasons: [] });

    await repository.putDeliveryMetadataRevision(
      catalog("catalog-v2", "production-v2"),
      "2026-09-22T13:00:00.000Z",
      { reconcileLinkedPullRequests: false },
    );
    await expect(
      repository.evaluateCompletionCandidate({
        id: recordId(781),
        workItemId: "stale-resolution",
        evaluatedAt: "2026-09-22T14:00:00.000Z",
      }),
    ).resolves.toMatchObject({
      candidate: false,
      reasons: expect.arrayContaining(["missing_delivery_target_resolution"]),
    });
  });

  it("makes a replayed metadata revision current after a catalog revert", async () => {
    await repository.putKnowledgeScope({
      id: "catalog-revert-project",
      kind: "project",
      title: "Catalog revert project",
      canonicalUrl: "https://example.test/projects/catalog-revert",
      markdownUrl: "https://example.test/projects/catalog-revert.md",
    });
    await repository.createWorkItem({
      id: "catalog-revert",
      title: "Revert generated delivery metadata",
      schedulingProjectId: "catalog-revert-project",
    });
    const target = (environment: string) => ({
      id: "delivery-target:catalog-revert/api",
      projectId: "project:catalog-revert-project",
      repository: "example/catalog-revert",
      sourcePaths: [
        {
          path: "workers/api",
          mode: "exclusive" as const,
          subjects: ["component:catalog-revert/api"],
        },
      ],
      subjects: ["component:catalog-revert/api"],
      sharedHostId: null,
      requiredCiNames: ["API CI"],
      productionEnvironments: [environment],
    });
    const catalogA = {
      repository: "example/catalog-revert",
      sourceRevision: "catalog-a",
      targets: [target("production-a")],
    };
    await repository.putDeliveryMetadataRevision(
      catalogA,
      "2026-09-22T09:00:00.000Z",
    );
    await repository.refreshPullRequest({
      repository: "example/catalog-revert",
      number: 95,
      url: "https://github.com/example/catalog-revert/pull/95",
      headSha: commitSha("5"),
      acceptedHeadSha: null,
      mergeCommitSha: null,
      state: "open",
      draft: false,
      mergeability: "mergeable",
      reviewDecision: "approved",
      checkSummary: "success",
      observedAt: "2026-09-22T10:00:00.000Z",
      changedPaths: ["workers/api/src/index.ts"],
      deliveryMetadataSourceRevision: "catalog-a",
    });
    await repository.putWorkItemPullRequest({
      workItemId: "catalog-revert",
      repository: "example/catalog-revert",
      number: 95,
      role: "implementation",
    });

    await repository.putDeliveryMetadataRevision(
      {
        repository: "example/catalog-revert",
        sourceRevision: "catalog-b",
        targets: [target("production-b")],
      },
      "2026-09-22T11:00:00.000Z",
    );
    await expect(
      repository.listAttentionRequests({
        workItemId: "catalog-revert",
        state: "unresolved",
      }),
    ).resolves.toEqual([
      expect.objectContaining({
        kind: "delivery_target_resolution",
        note: expect.stringContaining("delivery_metadata_stale"),
      }),
    ]);

    await repository.putDeliveryMetadataRevision(
      catalogA,
      "2026-09-22T12:00:00.000Z",
    );

    await expect(
      db
        .select()
        .from(schema.repositoryCurrentDeliveryMetadataRevision)
        .where(
          eq(
            schema.repositoryCurrentDeliveryMetadataRevision.repository,
            "example/catalog-revert",
          ),
        ),
    ).resolves.toEqual([
      {
        repository: "example/catalog-revert",
        sourceRevision: "catalog-a",
        selectedAt: new Date("2026-09-22T12:00:00.000Z"),
      },
    ]);
    const [currentResolution] = await db
      .select({
        metadataSourceRevision:
          schema.workItemPullRequestDeliveryResolution
            .metadataSourceRevision,
        failureCode:
          schema.workItemPullRequestDeliveryResolution.failureCode,
      })
      .from(schema.workItemPullRequestCurrentDeliveryResolution)
      .innerJoin(
        schema.workItemPullRequestDeliveryResolution,
        eq(
          schema.workItemPullRequestCurrentDeliveryResolution.resolutionId,
          schema.workItemPullRequestDeliveryResolution.id,
        ),
      )
      .where(
        eq(
          schema.workItemPullRequestCurrentDeliveryResolution.workItemId,
          "catalog-revert",
        ),
      );
    expect(currentResolution).toEqual({
      metadataSourceRevision: "catalog-a",
      failureCode: null,
    });
    await expect(
      repository.listAttentionRequests({
        workItemId: "catalog-revert",
        state: "unresolved",
      }),
    ).resolves.toEqual([]);
  });

  it("does not resolve overrides against legacy pull requests without changed paths", async () => {
    await repository.createWorkItem({
      id: "legacy-delivery-paths",
      title: "Keep legacy delivery links unchanged",
    });
    await repository.refreshPullRequest({
      repository: "example/work-graph",
      number: 93,
      url: "https://github.com/example/work-graph/pull/93",
      headSha: commitSha("3"),
      acceptedHeadSha: null,
      mergeCommitSha: null,
      state: "open",
      draft: false,
      mergeability: "unknown",
      reviewDecision: null,
      checkSummary: "unknown",
      observedAt: "2026-09-22T10:00:00.000Z",
    });
    await repository.putWorkItemPullRequest({
      workItemId: "legacy-delivery-paths",
      repository: "example/work-graph",
      number: 93,
      role: "implementation",
    });

    await repository.putDeliveryTargetOverride({
      workItemId: "legacy-delivery-paths",
      targetIds: ["delivery-target:work-graph/api"],
      updatedAt: "2026-09-22T11:00:00.000Z",
    });

    await expect(
      db
        .select()
        .from(schema.workItemPullRequestDeliveryResolution)
        .where(
          eq(
            schema.workItemPullRequestDeliveryResolution.workItemId,
            "legacy-delivery-paths",
          ),
        ),
    ).resolves.toEqual([]);
    await expect(
      repository.listAttentionRequests({ workItemId: "legacy-delivery-paths" }),
    ).resolves.toEqual([]);
  });

  it("makes a replayed successful delivery resolution current again", async () => {
    await repository.putKnowledgeScope({
      id: "replayed-delivery-project",
      kind: "project",
      title: "Replayed delivery project",
      canonicalUrl: "https://example.test/projects/replayed-delivery",
      markdownUrl: "https://example.test/projects/replayed-delivery.md",
    });
    await repository.createWorkItem({
      id: "replayed-delivery-resolution",
      title: "Replay a generated target resolution",
      schedulingProjectId: "replayed-delivery-project",
    });
    const target = (id: string, path: string) => ({
      id: `delivery-target:replayed-delivery-project/${id}`,
      projectId: "project:replayed-delivery-project",
      repository: "example/work-graph",
      sourcePaths: [
        {
          path,
          mode: "shared" as const,
          subjects: [`component:replayed-delivery-project/${id}`],
        },
      ],
      subjects: [`workload:replayed-delivery-project/${id}`],
      sharedHostId: "shared-host:replayed-delivery",
      requiredCiNames: [`${id} CI`],
      productionEnvironments: [`production-${id}`],
    });
    await repository.putDeliveryMetadataRevision(
      {
        repository: "example/work-graph",
        sourceRevision: "replay-catalog-v0",
        targets: [target("api", "packages"), target("observer", "packages")],
      },
      "2026-09-22T09:00:00.000Z",
    );
    await repository.refreshPullRequest({
      repository: "example/work-graph",
      number: 94,
      url: "https://github.com/example/work-graph/pull/94",
      headSha: commitSha("4"),
      acceptedHeadSha: null,
      mergeCommitSha: null,
      state: "open",
      draft: false,
      mergeability: "mergeable",
      reviewDecision: "approved",
      checkSummary: "success",
      observedAt: "2026-09-22T10:00:00.000Z",
      changedPaths: ["packages/api/src/index.ts"],
    });
    await repository.putWorkItemPullRequest({
      workItemId: "replayed-delivery-resolution",
      repository: "example/work-graph",
      number: 94,
      role: "implementation",
    });
    await repository.putDeliveryMetadataRevision(
      {
        repository: "example/work-graph",
        sourceRevision: "replay-catalog-v1",
        targets: [
          target("api", "packages/api"),
          target("observer", "packages/observer"),
        ],
      },
      "2026-09-22T11:00:00.000Z",
    );
    const apiTargetId = "delivery-target:replayed-delivery-project/api";
    const observerTargetId =
      "delivery-target:replayed-delivery-project/observer";
    await repository.putDeliveryTargetOverride({
      workItemId: "replayed-delivery-resolution",
      targetIds: [apiTargetId],
      updatedAt: "2026-09-22T12:00:00.000Z",
    });
    const [apiResolution] = await db
      .select()
      .from(schema.workItemPullRequestDeliveryResolution)
      .where(
        and(
          eq(
            schema.workItemPullRequestDeliveryResolution.workItemId,
            "replayed-delivery-resolution",
          ),
          eq(
            schema.workItemPullRequestDeliveryResolution.overrideTargetIds,
            [apiTargetId],
          ),
        ),
      );
    if (!apiResolution) throw new Error("Expected the API resolution.");

    await repository.putDeliveryTargetOverride({
      workItemId: "replayed-delivery-resolution",
      targetIds: [observerTargetId],
      updatedAt: "2026-09-22T13:00:00.000Z",
    });
    await expect(
      repository.listAttentionRequests({
        workItemId: "replayed-delivery-resolution",
        state: "unresolved",
      }),
    ).resolves.toHaveLength(1);

    await repository.putDeliveryTargetOverride({
      workItemId: "replayed-delivery-resolution",
      targetIds: [apiTargetId],
      updatedAt: "2026-09-22T14:00:00.000Z",
    });

    await expect(
      db
        .select()
        .from(schema.workItemPullRequestCurrentDeliveryResolution)
        .where(
          eq(
            schema.workItemPullRequestCurrentDeliveryResolution.workItemId,
            "replayed-delivery-resolution",
          ),
        ),
    ).resolves.toEqual([
      expect.objectContaining({
        resolutionId: apiResolution.id,
        selectedAt: expect.any(Date),
      }),
    ]);
    await expect(
      repository.listAttentionRequests({
        workItemId: "replayed-delivery-resolution",
        state: "unresolved",
      }),
    ).resolves.toEqual([]);

    await repository.putCompletionPolicyRevision({
      policyId: "replayed-delivery-policy",
      revision: 1,
      requiredCiNames: ["verify"],
      productionEnvironments: ["production"],
      automaticRelease: false,
      createdAt: "2026-09-22T09:00:00.000Z",
    });
    await repository.assignCompletionPolicy({
      workItemId: "replayed-delivery-resolution",
      policyId: "replayed-delivery-policy",
      policyRevision: 1,
      assignedAt: "2026-09-22T09:30:00.000Z",
    });
    const evaluation = await repository.evaluateCompletionCandidate({
      id: recordId(794),
      workItemId: "replayed-delivery-resolution",
      evaluatedAt: "2026-09-22T15:00:00.000Z",
    });
    expect(evaluation.reasons).not.toContain(
      "missing_delivery_target_resolution",
    );
  });

  it("fails closed with blocking attention when generated metadata is unavailable", async () => {
    await repository.createWorkItem({
      id: "missing-generated-targets",
      title: "Missing generated targets",
    });
    await repository.refreshPullRequest({
      repository: "example/missing",
      number: 92,
      url: "https://github.com/example/missing/pull/92",
      headSha: commitSha("8"),
      acceptedHeadSha: null,
      mergeCommitSha: null,
      state: "open",
      draft: false,
      mergeability: "mergeable",
      reviewDecision: null,
      checkSummary: "pending",
      observedAt: "2026-09-22T10:00:00.000Z",
      changedPaths: ["workers/missing/src/index.ts"],
    });
    await repository.putWorkItemPullRequest({
      workItemId: "missing-generated-targets",
      repository: "example/missing",
      number: 92,
      role: "implementation",
    });

    await expect(
      repository.listAttentionRequests({
        workItemId: "missing-generated-targets",
      }),
    ).resolves.toEqual([
      expect.objectContaining({
        deliveryResolutionId: expect.any(String),
        kind: "delivery_target_resolution",
        blocking: true,
        resolution: null,
      }),
    ]);
    const [resolution] = await db
      .select()
      .from(schema.workItemPullRequestDeliveryResolution)
      .where(
        eq(
          schema.workItemPullRequestDeliveryResolution.workItemId,
          "missing-generated-targets",
        ),
      );
    expect(resolution).toMatchObject({
      metadataSourceRevision: "unavailable",
      targets: [],
      failureCode: "delivery_metadata_missing",
    });

    await repository.putDeliveryMetadataRevision(
      {
        repository: "example/missing",
        sourceRevision: "catalog-current",
        targets: [
          {
            id: "delivery-target:missing/api",
            projectId: "project:missing",
            repository: "example/missing",
            sourcePaths: [
              {
                path: "workers/missing",
                mode: "exclusive",
                subjects: ["component:missing/api"],
              },
            ],
            subjects: ["component:missing/api"],
            sharedHostId: null,
            requiredCiNames: ["Missing API CI"],
            productionEnvironments: ["production-missing"],
          },
        ],
      },
      "2026-09-22T11:00:00.000Z",
    );
    await repository.refreshPullRequest({
      repository: "example/missing",
      number: 92,
      url: "https://github.com/example/missing/pull/92",
      headSha: commitSha("8"),
      acceptedHeadSha: null,
      mergeCommitSha: null,
      state: "open",
      draft: false,
      mergeability: "mergeable",
      reviewDecision: null,
      checkSummary: "pending",
      observedAt: "2026-09-22T12:00:00.000Z",
      changedPaths: ["workers/missing/src/index.ts"],
      deliveryMetadataSourceRevision: "catalog-stale",
    });
    await expect(
      repository.listAttentionRequests({
        workItemId: "missing-generated-targets",
        state: "unresolved",
      }),
    ).resolves.toEqual([
      expect.objectContaining({
        kind: "delivery_target_resolution",
        note: expect.stringContaining("delivery_metadata_stale"),
      }),
    ]);
    expect(
      (
        await db
          .select()
          .from(schema.workItemPullRequestDeliveryResolution)
          .where(
            eq(
              schema.workItemPullRequestDeliveryResolution.workItemId,
              "missing-generated-targets",
            ),
          )
      ).some(({ failureCode }) => failureCode === "delivery_metadata_stale"),
    ).toBe(true);
  });

  it("atomically releases only after every implementation pull request satisfies policy", async () => {
    await repository.createWorkItem({ id: "automatic", title: "Ship automatically" });
    const pullRequests = [
      { number: 1, head: commitSha("a"), merge: commitSha("b") },
      { number: 2, head: commitSha("c"), merge: commitSha("d") },
    ];
    for (const item of pullRequests) {
      await repository.refreshPullRequest({
        repository: "example/work-graph",
        number: item.number,
        url: `https://github.com/example/work-graph/pull/${item.number}`,
        headSha: item.head,
        acceptedHeadSha: item.head,
        mergeCommitSha: item.merge,
        state: "merged",
        draft: false,
        mergeability: "unknown",
        reviewDecision: "approved",
        checkSummary: "success",
        observedAt: "2026-09-22T10:00:00.000Z",
      });
      await repository.putWorkItemPullRequest({
        workItemId: "automatic",
        repository: "example/work-graph",
        number: item.number,
        role: "implementation",
      });
    }
    await repository.putCompletionPolicyRevision({
      policyId: "automatic-production",
      revision: 4,
      requiredCiNames: ["verify"],
      productionEnvironments: ["production"],
      automaticRelease: true,
      createdAt: "2026-09-22T09:00:00.000Z",
    });
    await repository.assignCompletionPolicy({
      workItemId: "automatic",
      policyId: "automatic-production",
      policyRevision: 4,
      assignedAt: "2026-09-22T09:30:00.000Z",
    });
    let suffix = 40;
    for (const item of pullRequests) {
      await storeObservation(suffix, {
        externalId: `automatic-pr-${item.number}`,
        commitSha: item.merge,
        kind: "pull_request",
        name: null,
        correlationKind: "pull_request_merge",
        pullRequestNumber: item.number,
      });
      suffix += 1;
      await storeObservation(suffix, {
        externalId: `automatic-ci-${item.number}`,
        commitSha: item.head,
        pullRequestNumber: item.number,
      });
      suffix += 1;
      await storeObservation(suffix, {
        externalId: `automatic-deployment-${item.number}`,
        commitSha: item.merge,
        kind: "deployment",
        name: null,
        environment: "production",
        correlationKind: "pull_request_merge",
        pullRequestNumber: item.number,
      });
      suffix += 1;
    }

    const input = {
      id: recordId(750),
      workItemId: "automatic",
      evaluatedAt: "2026-09-22T14:00:00.000Z",
    };
    const released = await repository.evaluateCompletionCandidateAndReleaseIfConfigured(input);
    expect(released).toMatchObject({
      automaticReleaseOutcome: "released",
      evaluation: {
        candidate: true,
        policyId: "automatic-production",
        policyRevision: 4,
        evidenceObservationIds: expect.arrayContaining([
          recordId(640),
          recordId(641),
          recordId(642),
          recordId(643),
          recordId(644),
          recordId(645),
        ]),
      },
    });
    await expect(
      repository.evaluateCompletionCandidateAndReleaseIfConfigured(input),
    ).resolves.toMatchObject({ automaticReleaseOutcome: "already_terminal" });
    expect(await repository.getWorkItem("automatic")).toMatchObject({
      lifecycle: "released",
    });
    const releases = await repository.listEvents({
      workItemId: "automatic",
      type: "work_item.lifecycle_changed",
      lifecycle: "released",
    });
    expect(releases).toHaveLength(1);
    expect(releases[0]?.data).toMatchObject({
      actor: "completion-policy",
      policyId: "automatic-production",
      policyRevision: 4,
      completionCandidateEvaluationId: input.id,
      evidenceObservationIds: expect.arrayContaining([
        recordId(640),
        recordId(645),
      ]),
      mergeEvidenceUrls: [
        "https://github.com/example/work-graph/actions/runs/40",
        "https://github.com/example/work-graph/actions/runs/43",
      ],
      deploymentEvidenceUrls: [
        "https://github.com/example/work-graph/actions/runs/42",
        "https://github.com/example/work-graph/actions/runs/45",
      ],
    });
    expect(releases[0]?.data).not.toHaveProperty("mergeEvidence");
    expect(releases[0]?.data).not.toHaveProperty("deploymentEvidence");
  });

  it("rechecks stale failure and graph blockers before release", async () => {
    await repository.createWorkItem({ id: "guarded", title: "Guarded release" });
    const attentionLease = await repository.claimWorkItem({
      workItemId: "guarded",
      workerId: "worker-a",
      leaseId: recordId(760),
      leaseDurationSeconds: 300,
    });
    if (!attentionLease) throw new Error("Expected the attention lease.");
    await repository.createAttentionRequest({
      id: recordId(761),
      workItemId: "guarded",
      leaseId: attentionLease.id,
      epoch: attentionLease.epoch,
      kind: "decision",
      question: "Is the production failure acceptable?",
      blocking: true,
    });
    await repository.createWorkItem({
      id: "unfinished-child",
      title: "Unfinished child",
      parentId: "guarded",
    });
    await repository.createWorkItem({
      id: "blocking-dependency",
      title: "Blocking dependency",
    });
    await repository.addDependency(
      dependency("guarded", "blocking-dependency"),
    );
    const head = commitSha("e");
    const merge = commitSha("f");
    await repository.refreshPullRequest({
      repository: "example/work-graph",
      number: 3,
      url: "https://github.com/example/work-graph/pull/3",
      headSha: head,
      acceptedHeadSha: head,
      mergeCommitSha: merge,
      state: "merged",
      draft: false,
      mergeability: "unknown",
      reviewDecision: "approved",
      checkSummary: "success",
      observedAt: "2026-09-22T10:00:00.000Z",
    });
    await repository.putWorkItemPullRequest({
      workItemId: "guarded",
      repository: "example/work-graph",
      number: 3,
      role: "implementation",
    });
    await repository.putCompletionPolicyRevision({
      policyId: "guarded-production",
      revision: 1,
      requiredCiNames: ["verify"],
      productionEnvironments: ["production"],
      automaticRelease: true,
      createdAt: "2026-09-22T09:00:00.000Z",
    });
    await repository.assignCompletionPolicy({
      workItemId: "guarded",
      policyId: "guarded-production",
      policyRevision: 1,
      assignedAt: "2026-09-22T09:30:00.000Z",
    });
    await storeObservation(60, {
      externalId: "guarded-pr",
      commitSha: merge,
      kind: "pull_request",
      name: null,
      correlationKind: "pull_request_merge",
      pullRequestNumber: 3,
    });
    await storeObservation(61, {
      externalId: "guarded-ci",
      commitSha: head,
      pullRequestNumber: 3,
    });
    await storeObservation(62, {
      externalId: "guarded-deployment",
      commitSha: merge,
      kind: "deployment",
      name: null,
      environment: "production",
      correlationKind: "pull_request_merge",
      pullRequestNumber: 3,
    });
    await storeObservation(63, {
      externalId: "guarded-deployment",
      commitSha: merge,
      kind: "deployment",
      state: "failure",
      name: null,
      environment: "production",
      correlationKind: "pull_request_merge",
      pullRequestNumber: 3,
      providerObservedAt: "2026-09-22T12:00:00.000Z",
    });
    const result = await repository.evaluateCompletionCandidateAndReleaseIfConfigured({
      id: recordId(762),
      workItemId: "guarded",
      evaluatedAt: "2026-09-22T14:00:00.000Z",
    });
    expect(result).toMatchObject({
      automaticReleaseOutcome: "completion_requirements_not_met",
      evaluation: {
        candidate: false,
        reasons: expect.arrayContaining([
          "missing_production_deployment",
          "unfinished_children",
          "unsatisfied_dependencies",
          "unresolved_blocking_attention",
        ]),
      },
    });
    expect(await repository.getWorkItem("guarded")).toMatchObject({
      lifecycle: "open",
    });
  });
});

describe("knowledge scope persistence", () => {
  const putInitiative = () =>
    repository.putKnowledgeScope({
      id: "semi-autonomous-development",
      kind: "initiative",
      title: "Semi-autonomous software development",
      canonicalUrl:
        "https://example.test/initiatives/semi-autonomous-development",
      markdownUrl:
        "https://example.test/initiatives/semi-autonomous-development.md",
      sourceRevision: "abc123",
    });

  const putProject = () =>
    repository.putKnowledgeScope({
      id: "work-graph",
      kind: "project",
      title: "Work Graph",
      canonicalUrl: "https://example.test/projects/work-graph",
      markdownUrl: "https://example.test/projects/work-graph.md",
    });

  it("upserts mirrors and lists them by stable source key", async () => {
    await putProject();
    await putInitiative();
    await repository.putKnowledgeScope({
      id: "work-graph",
      kind: "project",
      title: "Work Graph coordination service",
      canonicalUrl: "https://example.test/projects/work-graph",
      markdownUrl: "https://example.test/projects/work-graph.md",
      sourceRevision: "def456",
    });

    await expect(repository.getKnowledgeScope("work-graph")).resolves.toEqual({
      id: "work-graph",
      kind: "project",
      title: "Work Graph coordination service",
      canonicalUrl: "https://example.test/projects/work-graph",
      markdownUrl: "https://example.test/projects/work-graph.md",
      sourceRevision: "def456",
      lifecycle: "active",
      archiveReason: null,
      rank: 1024,
    });
    await expect(
      repository.listKnowledgeScopes({ kind: "project" }),
    ).resolves.toEqual([
      expect.objectContaining({ id: "work-graph", kind: "project" }),
    ]);
    await expect(
      repository.listKnowledgeScopes({ cursor: "semi-autonomous-development" }),
    ).resolves.toEqual([
      expect.objectContaining({ id: "work-graph" }),
    ]);
  });

  it("inserts scopes at the median and moves them beside relative anchors", async () => {
    const put = (id: string) =>
      repository.putKnowledgeScope({
        id,
        kind: "project",
        title: id,
        canonicalUrl: `https://example.test/projects/${id}`,
        markdownUrl: `https://example.test/projects/${id}.md`,
      });
    await put("alpha");
    await put("bravo");
    await put("charlie");
    await put("delta");

    const before = await Promise.all(
      ["alpha", "bravo", "charlie", "delta"].map((id) =>
        repository.getKnowledgeScope(id),
      ),
    );
    expect(
      [...before]
        .sort((left, right) => left.rank! - right.rank!)
        .map(({ id }) => id),
    ).toEqual(["alpha", "charlie", "delta", "bravo"]);

    await repository.moveKnowledgeScopePriority("bravo", {
      higherThanId: "delta",
    });
    const afterAbove = await Promise.all(
      ["alpha", "bravo", "charlie", "delta"].map((id) =>
        repository.getKnowledgeScope(id),
      ),
    );
    expect(
      [...afterAbove]
        .sort((left, right) => left.rank! - right.rank!)
        .map(({ id }) => id),
    ).toEqual(["alpha", "charlie", "bravo", "delta"]);

    await repository.moveKnowledgeScopePriority("alpha", {
      lowerThanId: "charlie",
    });
    const afterBelow = await Promise.all(
      ["alpha", "bravo", "charlie", "delta"].map((id) =>
        repository.getKnowledgeScope(id),
      ),
    );
    expect(
      [...afterBelow]
        .sort((left, right) => left.rank! - right.rank!)
        .map(({ id }) => id),
    ).toEqual(["charlie", "alpha", "bravo", "delta"]);
  });

  it("replays a scope upsert without accepting different input", async () => {
    const options = { idempotencyKey: recordId(301) };
    const input = {
      id: "work-graph",
      kind: "project" as const,
      title: "Work Graph",
      canonicalUrl: "https://example.test/projects/work-graph",
      markdownUrl: "https://example.test/projects/work-graph.md",
    };

    const first = await repository.putKnowledgeScope(input, options);
    await expect(repository.putKnowledgeScope(input, options)).resolves.toEqual(
      first,
    );
    await expect(
      repository.putKnowledgeScope({ ...input, title: "Changed" }, options),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "idempotency_key_reused",
      }),
    );
  });

  it("archives scopes outside active ranking and restores them at the median", async () => {
    const put = (id: string) =>
      repository.putKnowledgeScope({
        id,
        kind: "project",
        title: id,
        canonicalUrl: `https://example.test/projects/${id}`,
        markdownUrl: `https://example.test/projects/${id}.md`,
      });
    await put("alpha");
    await put("bravo");

    await expect(
      repository.archiveKnowledgeScope(
        "alpha",
        { reason: "Completed project" },
        { idempotencyKey: recordId(320) },
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        id: "alpha",
        lifecycle: "archived",
        archiveReason: "Completed project",
        rank: null,
      }),
    );
    await expect(repository.listKnowledgeScopes()).resolves.toEqual([
      expect.objectContaining({ id: "bravo", rank: 1024 }),
    ]);
    await expect(
      repository.listKnowledgeScopes({ includeArchived: true }),
    ).resolves.toEqual([
      expect.objectContaining({ id: "alpha", lifecycle: "archived" }),
      expect.objectContaining({ id: "bravo", lifecycle: "active" }),
    ]);

    await repository.putKnowledgeScope({
      id: "alpha",
      kind: "project",
      title: "Alpha renamed",
      canonicalUrl: "https://example.test/projects/alpha",
      markdownUrl: "https://example.test/projects/alpha.md",
    });
    await expect(repository.getKnowledgeScope("alpha")).resolves.toEqual(
      expect.objectContaining({
        title: "Alpha renamed",
        lifecycle: "archived",
        archiveReason: "Completed project",
        rank: null,
      }),
    );

    await expect(
      repository.restoreKnowledgeScope("alpha", {
        idempotencyKey: recordId(321),
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        id: "alpha",
        lifecycle: "active",
        archiveReason: null,
        rank: 2048,
      }),
    );
  });

  it("keeps scopes active while they schedule open work", async () => {
    await putProject();
    await repository.createWorkItem({
      id: "ticket",
      title: "Open ticket",
      schedulingProjectId: "work-graph",
    });

    await expect(
      repository.archiveKnowledgeScope("work-graph", {
        reason: "No longer managed here",
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "knowledge_scope_has_open_work",
      }),
    );
  });

  it("hides archived relationships and rejects new scheduling assignments", async () => {
    await putInitiative();
    await putProject();
    const relationship = {
      parentKnowledgeScopeId: "semi-autonomous-development",
      childKnowledgeScopeId: "work-graph",
    };
    await repository.addKnowledgeScopeRelationship(relationship);
    await repository.archiveKnowledgeScope("work-graph", {
      reason: "Managed outside Work Graph",
    });

    await expect(repository.listKnowledgeScopeRelationships()).resolves.toEqual(
      [],
    );
    await expect(
      repository.listKnowledgeScopeRelationships({ includeArchived: true }),
    ).resolves.toEqual([relationship]);
    await expect(
      repository.createWorkItem({
        id: "ticket",
        title: "New ticket",
        schedulingProjectId: "work-graph",
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_knowledge_scope_lifecycle",
      }),
    );
  });

  it("adds, removes, and rejects cyclic scope relationships", async () => {
    await putInitiative();
    await putProject();
    const relationship = {
      parentKnowledgeScopeId: "semi-autonomous-development",
      childKnowledgeScopeId: "work-graph",
    };
    const addOptions = { idempotencyKey: recordId(302) };
    const removeOptions = { idempotencyKey: recordId(303) };

    await repository.addKnowledgeScopeRelationship(relationship, addOptions);
    await repository.addKnowledgeScopeRelationship(relationship, addOptions);
    await expect(repository.listKnowledgeScopeRelationships()).resolves.toEqual([
      relationship,
    ]);
    await expect(
      repository.addKnowledgeScopeRelationship({
        parentKnowledgeScopeId: "work-graph",
        childKnowledgeScopeId: "semi-autonomous-development",
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "knowledge_scope_cycle",
      }),
    );

    await repository.removeKnowledgeScopeRelationship(
      relationship,
      removeOptions,
    );
    await repository.removeKnowledgeScopeRelationship(
      relationship,
      removeOptions,
    );
    await expect(repository.listKnowledgeScopeRelationships()).resolves.toEqual(
      [],
    );
  });

  it("keeps the relationship selected by a ticket scheduling context", async () => {
    await putInitiative();
    await putProject();
    const relationship = {
      parentKnowledgeScopeId: "semi-autonomous-development",
      childKnowledgeScopeId: "work-graph",
    };
    await repository.addKnowledgeScopeRelationship(relationship);
    await repository.createWorkItem({
      id: "ticket",
      title: "Ticket",
      schedulingProjectId: "work-graph",
    });

    await expect(
      repository.removeKnowledgeScopeRelationship(relationship),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_scheduling_scope",
      }),
    );
    await expect(repository.listKnowledgeScopeRelationships()).resolves.toEqual([
      relationship,
    ]);
  });

  it("pages scope relationships by parent and child ID", async () => {
    await putInitiative();
    for (const id of ["project-a", "project-b"]) {
      await repository.putKnowledgeScope({
        id,
        kind: "project",
        title: id,
        canonicalUrl: `https://example.test/projects/${id}`,
        markdownUrl: `https://example.test/projects/${id}.md`,
      });
      await repository.addKnowledgeScopeRelationship({
        parentKnowledgeScopeId: "semi-autonomous-development",
        childKnowledgeScopeId: id,
      });
    }

    const first = {
      parentKnowledgeScopeId: "semi-autonomous-development",
      childKnowledgeScopeId: "project-a",
    };
    const second = {
      parentKnowledgeScopeId: "semi-autonomous-development",
      childKnowledgeScopeId: "project-b",
    };
    await expect(
      repository.listKnowledgeScopeRelationships({ limit: 1 }),
    ).resolves.toEqual([first]);
    await expect(
      repository.listKnowledgeScopeRelationships({ cursor: first, limit: 1 }),
    ).resolves.toEqual([second]);
  });

  it("rejects relationships with missing scopes", async () => {
    await putProject();
    await expect(
      repository.addKnowledgeScopeRelationship({
        parentKnowledgeScopeId: "missing",
        childKnowledgeScopeId: "work-graph",
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "knowledge_scope_not_found",
      }),
    );
    await expect(repository.getKnowledgeScope("missing")).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "knowledge_scope_not_found",
      }),
    );
  });
});

describe("critical-path projection persistence", () => {
  const putScope = (id: string, kind: "initiative" | "project") =>
    repository.putKnowledgeScope({
      id,
      kind,
      title: id,
      canonicalUrl: `https://example.test/${kind}s/${id}`,
      markdownUrl: `https://example.test/${kind}s/${id}.md`,
    });

  it("projects global, scoped, and rooted paths with operational state", async () => {
    await putScope("initiative", "initiative");
    await putScope("project-a", "project");
    await putScope("project-b", "project");
    await repository.addKnowledgeScopeRelationship({
      parentKnowledgeScopeId: "initiative",
      childKnowledgeScopeId: "project-a",
    });
    await repository.addKnowledgeScopeRelationship({
      parentKnowledgeScopeId: "initiative",
      childKnowledgeScopeId: "project-b",
    });
    await repository.createWorkItem({
      id: "outcome",
      title: "Outcome",
      schedulingInitiativeId: "initiative",
      schedulingProjectId: "project-a",
    });
    await repository.createWorkItem({
      id: "implementation",
      title: "Implementation",
      parentId: "outcome",
    });
    await repository.createWorkItem({
      id: "review",
      title: "Review",
      parentId: "outcome",
    });
    await repository.createWorkItem({
      id: "blocker",
      title: "Blocker",
      schedulingInitiativeId: "initiative",
      schedulingProjectId: "project-b",
    });
    await repository.addDependency(dependency("implementation", "blocker"));

    const blockerLease = await repository.claimWorkItem({
      leaseId: recordId(701),
      workerId: "blocker-worker",
      leaseDurationSeconds: 300,
      workItemId: "blocker",
    });
    expect(blockerLease).not.toBeNull();
    const reviewLease = await repository.claimWorkItem({
      leaseId: recordId(702),
      workerId: "review-worker",
      leaseDurationSeconds: 300,
      workItemId: "review",
    });
    if (!reviewLease) throw new Error("Expected the review claim to succeed.");
    await repository.createAttentionRequest({
      id: recordId(703),
      workItemId: "review",
      leaseId: reviewLease.id,
      epoch: reviewLease.epoch,
      kind: "decision",
      question: "Approve the review?",
      blocking: true,
    });

    const scoped = await repository.projectCriticalPath({
      initiativeId: "initiative",
      projectId: "project-a",
    });
    expect(scoped.targetOutcomeIds).toEqual(["outcome"]);
    expect(scoped.nodes.map(({ item }) => item.id)).toEqual([
      "outcome",
      "implementation",
      "blocker",
      "review",
    ]);
    expect(scoped.blockingAttentionIds).toEqual(["review"]);
    expect(
      scoped.nodes.find(({ item }) => item.id === "blocker")?.stage,
    ).toBe("in_progress");
    const excludedTarget = await repository.projectCriticalPath({
      includeProjectIds: ["project-a", "project-b"],
      excludeProjectIds: ["project-b"],
    });
    expect(excludedTarget.targetOutcomeIds).toEqual(["outcome"]);
    expect(
      excludedTarget.nodes.map(({ item }) => item.id),
    ).toContain("blocker");
    await expect(
      repository.projectCriticalPath({
        includeInitiativeIds: [],
        includeProjectIds: [],
      }),
    ).resolves.toEqual(
      expect.objectContaining({ targetOutcomeIds: ["outcome", "blocker"] }),
    );

    await expect(
      repository.projectCriticalPath({ initiativeId: "initiative" }),
    ).resolves.toEqual(
      expect.objectContaining({ targetOutcomeIds: ["outcome", "blocker"] }),
    );
    await expect(
      repository.projectCriticalPath({ projectId: "project-b" }),
    ).resolves.toEqual(expect.objectContaining({ targetOutcomeIds: ["blocker"] }));
    await expect(
      repository.projectCriticalPath({ rootWorkItemId: "outcome" }),
    ).resolves.toEqual(expect.objectContaining({ targetOutcomeIds: ["outcome"] }));
    await expect(repository.projectCriticalPath()).resolves.toEqual(
      expect.objectContaining({ targetOutcomeIds: ["outcome", "blocker"] }),
    );
  });

  it("rejects invalid, missing, inactive, and mismatched scopes", async () => {
    await putScope("initiative", "initiative");
    await putScope("project", "project");
    await repository.createWorkItem({ id: "outcome", title: "Outcome" });

    await expect(
      repository.projectCriticalPath({
        projectId: "project",
        rootWorkItemId: "outcome",
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_critical_path_scope",
      }),
    );
    await expect(
      repository.projectCriticalPath({ projectId: "missing" }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "knowledge_scope_not_found",
      }),
    );
    await expect(
      repository.projectCriticalPath({ excludeProjectIds: ["missing"] }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "knowledge_scope_not_found",
      }),
    );
    await expect(
      repository.projectCriticalPath({ initiativeId: "project" }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_critical_path_scope",
      }),
    );
    await repository.archiveKnowledgeScope("initiative", {
      reason: "Completed",
    });
    await expect(
      repository.projectCriticalPath({ initiativeId: "initiative" }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_critical_path_scope",
      }),
    );
    await expect(
      repository.projectCriticalPath({ rootWorkItemId: "missing" }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "work_item_not_found",
      }),
    );
  });
});

afterAll(async () => {
  await closeDb(db);
});

describe("lease-backed claiming", () => {
  const leaseId = (suffix: number): string =>
    `00000000-0000-4000-8000-${suffix.toString().padStart(12, "0")}`;

  it("creates a lease only for work whose readiness predicates pass", async () => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    await repository.createWorkItem({
      id: "child",
      title: "Child",
      parentId: "parent",
    });
    await repository.createWorkItem({ id: "dependent", title: "Dependent" });
    await repository.createWorkItem({ id: "blocker", title: "Blocker" });
    await repository.addDependency(dependency("dependent", "blocker"));

    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(1),
        workerId: "worker-a",
        leaseDurationSeconds: 300,
        workItemId: "parent",
      }),
    ).resolves.toBeNull();
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(2),
        workerId: "worker-a",
        leaseDurationSeconds: 300,
        workItemId: "dependent",
      }),
    ).resolves.toBeNull();

    await repository.releaseWorkItem("child", completionEvidence);
    await repository.cancelWorkItem("blocker");

    const parentLease = await repository.claimWorkItem({
      leaseId: leaseId(3),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "parent",
    });
    const dependentLease = await repository.claimWorkItem({
      leaseId: leaseId(4),
      workerId: "worker-b",
      leaseDurationSeconds: 300,
      workItemId: "dependent",
    });

    expect(parentLease).toEqual(
      expect.objectContaining({
        id: leaseId(3),
        workItemId: "parent",
        workerId: "worker-a",
        epoch: 1,
        endedAt: null,
        outcome: null,
      }),
    );
    expect(dependentLease?.workItemId).toBe("dependent");
    if (!parentLease) throw new Error("Expected the parent claim to succeed.");
    await expect(repository.getCurrentLease("parent")).resolves.toEqual(
      parentLease,
    );
    await expect(repository.getWorkItem("parent")).resolves.toEqual(
      expect.objectContaining({
        stage: "in_progress",
        currentLease: parentLease,
      }),
    );
  });

  it("inherits dependency readiness from parent work", async () => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    await repository.createWorkItem({
      id: "child",
      title: "Child",
      parentId: "parent",
    });
    await repository.createWorkItem({ id: "blocker", title: "Blocker" });
    await repository.addDependency(dependency("parent", "blocker"));

    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(5),
        workerId: "worker-a",
        leaseDurationSeconds: 300,
        workItemId: "child",
      }),
    ).resolves.toBeNull();

    await repository.releaseWorkItem("blocker", completionEvidence);
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(6),
        workerId: "worker-a",
        leaseDurationSeconds: 300,
        workItemId: "child",
      }),
    ).resolves.toEqual(
      expect.objectContaining({ workItemId: "child", epoch: 1 }),
    );
  });

  it("returns every work item made ready by a claimed release", async () => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    await repository.createWorkItem({
      id: "blocker",
      title: "Blocker",
      parentId: "parent",
    });
    await repository.createWorkItem({ id: "dependent", title: "Dependent" });
    await repository.createWorkItem({ id: "ancestor", title: "Ancestor" });
    await repository.createWorkItem({
      id: "descendant",
      title: "Descendant",
      parentId: "ancestor",
    });
    await repository.createWorkItem({
      id: "still-blocked",
      title: "Still blocked",
    });
    await repository.createWorkItem({
      id: "other-blocker",
      title: "Other blocker",
    });
    await repository.addDependency(dependency("dependent", "blocker"));
    await repository.addDependency(dependency("ancestor", "blocker"));
    await repository.addDependency(dependency("still-blocked", "blocker"));
    await repository.addDependency(
      dependency("still-blocked", "other-blocker"),
    );
    const blockerLease = await repository.claimWorkItem({
      leaseId: leaseId(7),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "blocker",
    });
    if (!blockerLease) throw new Error("Expected blocker to be claimable.");

    const result = await repository.terminateClaimedWorkItem({
      leaseId: blockerLease.id,
      epoch: blockerLease.epoch,
      workItemId: "blocker",
      outcome: "released",
      ...completionEvidence,
    });

    expect(result.lease.outcome).toBe("released");
    expect(result.unblockedWorkItemIds).toEqual([
      "dependent",
      "descendant",
      "parent",
    ]);
  });

  it("lets exactly one worker win a race for a specified item", async () => {
    await repository.createWorkItem({ id: "work", title: "Contended work" });

    const claims = await Promise.all([
      repository.claimWorkItem({
        leaseId: leaseId(10),
        workerId: "worker-a",
        leaseDurationSeconds: 300,
        workItemId: "work",
      }),
      repository.claimWorkItem({
        leaseId: leaseId(11),
        workerId: "worker-b",
        leaseDurationSeconds: 300,
        workItemId: "work",
      }),
    ]);

    expect(claims.filter((claim) => claim !== null)).toHaveLength(1);
    expect(claims.filter((claim) => claim === null)).toHaveLength(1);
    expect(await repository.listLeases("work")).toHaveLength(1);
  });

  it("starts the lease duration after graph-lock waiting ends", async () => {
    await repository.createWorkItem({ id: "work", title: "Delayed claim" });

    let announceLock: (() => void) | undefined;
    const graphLocked = new Promise<void>((resolve) => {
      announceLock = resolve;
    });
    let releaseLock: (() => void) | undefined;
    const holdLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const lockTransaction = db.transaction(async (transaction) => {
      await transaction
        .select({ id: schema.graphMutationLock.id })
        .from(schema.graphMutationLock)
        .for("update");
      announceLock?.();
      await holdLock;
    });
    await graphLocked;

    const claim = repository.claimWorkItem({
      leaseId: leaseId(12),
      workerId: "worker-a",
      leaseDurationSeconds: 1,
      workItemId: "work",
    });
    try {
      await waitForDatabaseLock();
      await db.execute(sql`select pg_sleep(1.1)`);
    } finally {
      releaseLock?.();
      await lockTransaction;
    }

    const claimed = await claim;
    if (!claimed) throw new Error("Expected the delayed claim to succeed.");
    const [clock] = await db.execute<{ currentTime: string }>(sql`
      select clock_timestamp() as "currentTime"
    `);
    expect(claimed.expiresAt.getTime()).toBeGreaterThan(
      clock ? new Date(clock.currentTime).getTime() : Number.POSITIVE_INFINITY,
    );
  });

  it("uses SKIP LOCKED to claim other work while a candidate is held", async () => {
    await repository.createWorkItem({ id: "a", title: "First" });
    await repository.createWorkItem({ id: "b", title: "Second" });

    let announceLock: (() => void) | undefined;
    const itemLocked = new Promise<void>((resolve) => {
      announceLock = resolve;
    });
    let releaseLock: (() => void) | undefined;
    const holdLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const lockTransaction = db.transaction(async (transaction) => {
      await transaction
        .select({ id: schema.workItem.id })
        .from(schema.workItem)
        .where(eq(schema.workItem.id, "a"))
        .for("update");
      announceLock?.();
      await holdLock;
    });
    await itemLocked;

    try {
      await expect(
        repository.claimWorkItem({
          leaseId: leaseId(20),
          workerId: "worker-b",
          leaseDurationSeconds: 300,
        }),
      ).resolves.toEqual(expect.objectContaining({ workItemId: "b" }));
    } finally {
      releaseLock?.();
      await lockTransaction;
    }
  });

  it("uses the same fixture-driven order for queue reads and scheduler claims", async () => {
    await repository.createWorkItem({
      id: "routine",
      title: "Routine maintenance",
    });
    await repository.createWorkItem({
      id: "release",
      title: "Release",
    });
    await repository.moveWorkItemPriority("release", {
      higherThanId: "routine",
    });
    await repository.createWorkItem({ id: "database", title: "Database" });
    const releaseLease = await repository.claimWorkItem({
      leaseId: leaseId(21),
      workerId: "planner",
      leaseDurationSeconds: 300,
      workItemId: "release",
    });
    if (!releaseLease) throw new Error("Expected the release claim to succeed.");
    await repository.decomposeClaimedWorkItem({
      leaseId: releaseLease.id,
      epoch: releaseLease.epoch,
      workItemId: "release",
      children: [
        { id: "release-api", title: "Release API", rank: 1 },
        { id: "release-ui", title: "Release UI", rank: 2 },
      ],
      dependencies: [dependency("release-api", "database")],
    });

    expect((await repository.listWorkItems()).map(({ id }) => id)).toEqual([
      "release",
      "release-api",
      "database",
      "release-ui",
      "routine",
    ]);
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(22),
        workerId: "worker-a",
        leaseDurationSeconds: 300,
      }),
    ).resolves.toEqual(expect.objectContaining({ workItemId: "database" }));
  });

  it("filters ordered queue reads and scheduler claims by inherited scopes", async () => {
    await repository.putKnowledgeScope({
      id: "initiative",
      kind: "initiative",
      title: "Initiative",
      canonicalUrl: "https://example.test/initiatives/initiative",
      markdownUrl: "https://example.test/initiatives/initiative.md",
    });
    await repository.putKnowledgeScope({
      id: "work-graph",
      kind: "project",
      title: "Work Graph",
      canonicalUrl: "https://example.test/projects/work-graph",
      markdownUrl: "https://example.test/projects/work-graph.md",
    });
    await repository.putKnowledgeScope({
      id: "other-project",
      kind: "project",
      title: "Other Project",
      canonicalUrl: "https://example.test/projects/other-project",
      markdownUrl: "https://example.test/projects/other-project.md",
    });
    await repository.addKnowledgeScopeRelationship({
      parentKnowledgeScopeId: "initiative",
      childKnowledgeScopeId: "work-graph",
    });
    await repository.addKnowledgeScopeRelationship({
      parentKnowledgeScopeId: "initiative",
      childKnowledgeScopeId: "other-project",
    });
    await repository.createWorkItem({ id: "unscoped", title: "Unscoped" });
    await repository.createWorkItem({
      id: "other-plan",
      title: "Other plan",
      schedulingInitiativeId: "initiative",
      schedulingProjectId: "other-project",
    });
    await repository.createWorkItem({ id: "plan", title: "Plan" });
    await repository.setWorkItemSchedulingScope("plan", {
      schedulingInitiativeId: null,
      schedulingProjectId: "work-graph",
    });
    await expect(repository.getWorkItem("plan")).resolves.toEqual(
      expect.objectContaining({
        schedulingInitiativeId: "initiative",
        schedulingProjectId: "work-graph",
      }),
    );
    await expect(
      repository.listEvents({ workItemId: "plan" }),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "work_item.scheduling_scope_changed",
          data: expect.objectContaining({
            schedulingInitiativeId: "initiative",
            schedulingProjectId: "work-graph",
          }),
        }),
      ]),
    );
    const eventCount = (
      await repository.listEvents({ workItemId: "plan" })
    ).length;
    await repository.setWorkItemSchedulingScope("plan", {
      schedulingInitiativeId: "initiative",
      schedulingProjectId: "work-graph",
    });
    expect(
      await repository.listEvents({ workItemId: "plan" }),
    ).toHaveLength(eventCount);
    await repository.createWorkItem({
      id: "child-a",
      title: "First child",
      parentId: "plan",
    });
    await repository.createWorkItem({
      id: "child-b",
      title: "Second child",
      parentId: "plan",
    });
    await repository.createWorkItem({
      id: "child-a-leaf",
      title: "First leaf",
      parentId: "child-a",
    });

    const allIds = (await repository.listWorkItems()).map(({ id }) => id);
    const projectIds = (
      await repository.listWorkItems({ projectId: "work-graph" })
    ).map(({ id }) => id);
    expect(projectIds).toEqual(
      allIds.filter((id) =>
        ["plan", "child-a", "child-a-leaf", "child-b"].includes(id),
      ),
    );
    await expect(
      repository.listWorkItems({ initiativeId: "initiative" }),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "plan" }),
        expect.objectContaining({ id: "child-a" }),
        expect.objectContaining({ id: "child-b" }),
      ]),
    );
    await expect(
      repository.listWorkItems({ parentId: "plan" }),
    ).resolves.toEqual([
      expect.objectContaining({ id: "child-a" }),
      expect.objectContaining({ id: "child-b" }),
    ]);
    await expect(
      repository.listWorkItems({ includeParentTitles: ["pLaN"] }),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "plan" }),
        expect.objectContaining({ id: "child-a-leaf" }),
      ]),
    );
    expect(
      (
        await repository.listWorkItems({
          includeParentTitles: ["Plan"],
          excludeParentTitles: ["fIrSt ChIlD"],
        })
      ).map(({ id }) => id),
    ).toEqual(expect.arrayContaining(["plan", "child-b"]));
    const withoutFirstChild = (
      await repository.listWorkItems({
        includeParentTitles: ["Plan"],
        excludeParentTitles: ["First child"],
      })
    ).map(({ id }) => id);
    expect(withoutFirstChild).not.toContain("child-a");
    expect(withoutFirstChild).not.toContain("child-a-leaf");
    const includedProjects = await repository.listWorkItems({
      includeProjectIds: ["work-graph", "other-project"],
      excludeProjectIds: ["other-project"],
    });
    expect(includedProjects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "plan" }),
        expect.objectContaining({ id: "child-a" }),
        expect.objectContaining({ id: "child-b" }),
      ]),
    );
    expect(includedProjects.some(({ id }) => id === "other-plan")).toBe(
      false,
    );
    expect(
      (
        await repository.listWorkItems({
          excludeProjectIds: ["work-graph", "other-project"],
        })
      ).map(({ id }) => id),
    ).toContain("unscoped");

    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(24),
        workerId: "worker-a",
        leaseDurationSeconds: 300,
        includeParentTitles: ["Plan"],
      }),
    ).resolves.toEqual(
      expect.objectContaining({ workItemId: "child-a-leaf" }),
    );
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(25),
        workerId: "worker-b",
        leaseDurationSeconds: 300,
        parentId: "plan",
      }),
    ).resolves.toEqual(expect.objectContaining({ workItemId: "child-b" }));
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(26),
        workerId: "worker-c",
        leaseDurationSeconds: 300,
        workItemId: "unscoped",
        projectId: "work-graph",
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_claim_scope",
      }),
    );
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(27),
        workerId: "worker-d",
        leaseDurationSeconds: 300,
        includeProjectIds: ["work-graph", "other-project"],
        excludeProjectIds: ["work-graph"],
      }),
    ).resolves.toEqual(expect.objectContaining({ workItemId: "other-plan" }));
    await expect(
      repository.listWorkItems({ excludeProjectIds: ["missing"] }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "knowledge_scope_not_found",
      }),
    );
  });

  it("clears an occupied rank before moving a root into a project queue", async () => {
    await repository.putKnowledgeScope({
      id: "initiative",
      kind: "initiative",
      title: "Initiative",
      canonicalUrl: "https://example.test/initiatives/initiative",
      markdownUrl: "https://example.test/initiatives/initiative.md",
    });
    await repository.putKnowledgeScope({
      id: "work-graph",
      kind: "project",
      title: "Work Graph",
      canonicalUrl: "https://example.test/projects/work-graph",
      markdownUrl: "https://example.test/projects/work-graph.md",
    });
    await repository.addKnowledgeScopeRelationship({
      parentKnowledgeScopeId: "initiative",
      childKnowledgeScopeId: "work-graph",
    });
    await repository.createWorkItem({
      id: "project-ticket",
      title: "Existing project ticket",
      schedulingProjectId: "work-graph",
    });
    await repository.createWorkItem({ id: "plan", title: "Plan" });

    const existing = await repository.getWorkItem("project-ticket");
    const plan = await repository.getWorkItem("plan");
    expect(existing.priorityRank).toBe(plan.priorityRank);

    await expect(
      repository.setWorkItemSchedulingScope("plan", {
        schedulingInitiativeId: "initiative",
        schedulingProjectId: "work-graph",
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        id: "plan",
        schedulingInitiativeId: "initiative",
        schedulingProjectId: "work-graph",
      }),
    );
    expect(
      (await repository.listWorkItems({ projectId: "work-graph" })).map(
        ({ id }) => id,
      ),
    ).toEqual(["project-ticket", "plan"]);

    await repository.putKnowledgeScope({
      id: "other-initiative",
      kind: "initiative",
      title: "Other initiative",
      canonicalUrl: "https://example.test/initiatives/other",
      markdownUrl: "https://example.test/initiatives/other.md",
    });
    await repository.addKnowledgeScopeRelationship({
      parentKnowledgeScopeId: "other-initiative",
      childKnowledgeScopeId: "work-graph",
    });
    const assigned = await repository.getWorkItem("plan");

    await expect(
      repository.setWorkItemSchedulingScope("plan", {
        schedulingInitiativeId: "other-initiative",
        schedulingProjectId: "work-graph",
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        schedulingInitiativeId: "other-initiative",
        priorityRank: assigned.priorityRank,
      }),
    );
  });

  it("donates an explicit expedite to unresolved blockers", async () => {
    await repository.createWorkItem({ id: "normal", title: "Normal work" });
    await repository.createWorkItem({ id: "shared", title: "Shared blocker" });
    await repository.createWorkItem({ id: "urgent", title: "Urgent work" });
    await repository.addDependency(dependency("urgent", "shared"));
    await repository.expediteWorkItem(
      "urgent",
      "Restore production authentication.",
    );

    const ordered = await repository.listWorkItems();
    expect(ordered.map(({ id }) => id)).toEqual([
      "urgent",
      "shared",
      "normal",
    ]);
    expect(ordered.find(({ id }) => id === "shared")?.priority).toEqual(
      expect.objectContaining({
        expedited: false,
        effectiveExpedited: true,
        donatedFromWorkItemId: "urgent",
      }),
    );
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(23),
        workerId: "worker-a",
        leaseDurationSeconds: 300,
      }),
    ).resolves.toEqual(expect.objectContaining({ workItemId: "shared" }));

    await repository.unexpediteWorkItem("urgent");
    expect((await repository.getWorkItem("urgent")).expedited).toBe(false);
    expect((await repository.listWorkItems()).map(({ id }) => id)).toEqual([
      "normal",
      "urgent",
      "shared",
    ]);
  });

  it("matches full-graph projections for targeted point reads", async () => {
    await repository.createWorkItem({ id: "routine", title: "Routine work" });
    await repository.createWorkItem({ id: "blocker", title: "Blocker" });
    await repository.createWorkItem({ id: "middle", title: "Middle" });
    await repository.createWorkItem({
      id: "urgent-parent",
      title: "Urgent parent",
      expedited: true,
      expediteReason: "Restore service.",
    });
    await repository.createWorkItem({
      id: "urgent-child",
      title: "Urgent child",
      parentId: "urgent-parent",
    });
    await repository.addDependency(dependency("urgent-child", "middle"));
    await repository.addDependency(dependency("middle", "blocker"));

    const listed = await repository.listWorkItems();
    for (const expected of listed) {
      await expect(repository.getWorkItem(expected.id)).resolves.toEqual(
        expected,
      );
    }
    expect(
      (await repository.getWorkItem("blocker")).priority,
    ).toMatchObject({
      effectiveExpedited: true,
      donatedFromWorkItemId: "urgent-child",
    });
  });

  it("includes inherited priority donors even when a page omits them", async () => {
    await repository.createWorkItem({ id: "blocker", title: "Blocker" });
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    await repository.createWorkItem({
      id: "child",
      title: "Urgent child",
      parentId: "parent",
      expedited: true,
      expediteReason: "Restore service.",
    });
    await repository.addDependency(dependency("parent", "blocker"));
    const expected = (await repository.listWorkItems()).find(
      ({ id }) => id === "blocker",
    );
    expect(expected?.priority.donatedFromWorkItemId).toBe("child");
    await expect(repository.getWorkItem("blocker")).resolves.toEqual(expected);
    await expect(repository.listWorkItemPage({
      workItemIds: ["blocker"],
      limit: 1,
    })).resolves.toEqual([expected]);
    await repository.cancelWorkItem("parent");
    const after = (await repository.listWorkItems()).find(
      ({ id }) => id === "blocker",
    );
    await expect(repository.getWorkItem("blocker")).resolves.toEqual(after);
  });

  it("matches the full queue projection across stages, scopes, cursors, and point reads", async () => {
    await repository.putKnowledgeScope({
      id: "delivery",
      kind: "initiative",
      title: "Delivery",
      canonicalUrl: "https://example.test/initiatives/delivery",
      markdownUrl: "https://example.test/initiatives/delivery.md",
    });
    await repository.putKnowledgeScope({
      id: "work-graph",
      kind: "project",
      title: "Work Graph",
      canonicalUrl: "https://example.test/projects/work-graph",
      markdownUrl: "https://example.test/projects/work-graph.md",
    });
    await repository.addKnowledgeScopeRelationship({
      parentKnowledgeScopeId: "delivery",
      childKnowledgeScopeId: "work-graph",
    });
    await repository.createWorkItem({
      id: "urgent",
      title: "Urgent delivery",
      schedulingInitiativeId: "delivery",
      schedulingProjectId: "work-graph",
      expedited: true,
      expediteReason: "Restore delivery.",
    });
    await repository.createWorkItem({
      id: "urgent-child",
      title: "Urgent child",
      parentId: "urgent",
    });
    await repository.createWorkItem({ id: "blocker", title: "Blocker" });
    await repository.addDependency(dependency("urgent-child", "blocker"));
    for (const id of ["routine", "active", "stale", "attention", "released", "cancelled"]) {
      await repository.createWorkItem({ id, title: id });
    }

    const activeLease = await repository.claimWorkItem({
      leaseId: recordId(801),
      workerId: "active-worker",
      leaseDurationSeconds: 300,
      workItemId: "active",
    });
    const staleLease = await repository.claimWorkItem({
      leaseId: recordId(802),
      workerId: "stale-worker",
      leaseDurationSeconds: 300,
      workItemId: "stale",
    });
    const attentionLease = await repository.claimWorkItem({
      leaseId: recordId(803),
      workerId: "attention-worker",
      leaseDurationSeconds: 300,
      workItemId: "attention",
    });
    const releasedLease = await repository.claimWorkItem({
      leaseId: recordId(804),
      workerId: "release-worker",
      leaseDurationSeconds: 300,
      workItemId: "released",
    });
    const cancelledLease = await repository.claimWorkItem({
      leaseId: recordId(805),
      workerId: "cancel-worker",
      leaseDurationSeconds: 300,
      workItemId: "cancelled",
    });
    if (
      !activeLease ||
      !staleLease ||
      !attentionLease ||
      !releasedLease ||
      !cancelledLease
    ) {
      throw new Error("Expected projection fixture claims to succeed.");
    }
    await db
      .update(schema.lease)
      .set({
        acquiredAt: new Date("2000-01-01T00:00:00Z"),
        expiresAt: new Date("2000-01-01T00:01:00Z"),
      })
      .where(eq(schema.lease.id, staleLease.id));
    await repository.createAttentionRequest({
      id: recordId(806),
      workItemId: "attention",
      leaseId: attentionLease.id,
      epoch: attentionLease.epoch,
      kind: "decision",
      question: "Which path should continue?",
      blocking: true,
    });
    await repository.terminateClaimedWorkItem({
      leaseId: releasedLease.id,
      epoch: releasedLease.epoch,
      workItemId: "released",
      outcome: "released",
      ...completionEvidence,
    });
    await repository.terminateClaimedWorkItem({
      leaseId: cancelledLease.id,
      epoch: cancelledLease.epoch,
      workItemId: "cancelled",
      outcome: "cancelled",
    });

    const fullProjection = await repository.listWorkItems();
    await expect(
      repository.listWorkItemPage({ limit: fullProjection.length + 1 }),
    ).resolves.toEqual(fullProjection);

    const scopedProjection = await repository.listWorkItems({
      includeProjectIds: ["work-graph"],
    });
    await expect(
      repository.listWorkItemPage({
        includeProjectIds: ["work-graph"],
        limit: 100,
      }),
    ).resolves.toEqual(scopedProjection);

    for (const filters of [
      { includeParentTitles: ["URGENT DELIVERY"], includeInitiativeIds: ["delivery"] },
      { excludeParentTitles: ["urgent child"], includeProjectIds: ["work-graph"] },
      { excludeProjectIds: ["work-graph"] },
    ]) {
      await expect(repository.listWorkItemPage({ ...filters, limit: 100 }))
        .resolves.toEqual(await repository.listWorkItems(filters));
    }

    for (const stage of [
      "ready",
      "blocked",
      "in_progress",
      "stale",
      "needs_attention",
      "released",
      "cancelled",
    ] as const) {
      await expect(
        repository.listWorkItemPage({ stage, limit: 100 }),
      ).resolves.toEqual(fullProjection.filter((item) => item.stage === stage));
    }

    const cursorIndex = fullProjection.findIndex(({ id }) => id === "active");
    expect(cursorIndex).toBeGreaterThanOrEqual(0);
    const expectedAfterCursor = fullProjection
      .slice(cursorIndex + 1)
      .filter(({ stage }) => stage === "ready")
      .slice(0, 3);
    await expect(
      repository.listWorkItemPage({
        cursor: "active",
        stage: "ready",
        limit: 3,
      }),
    ).resolves.toEqual(expectedAfterCursor);
    const closedIndex = fullProjection.findIndex(({ id }) => id === "released");
    expect(closedIndex).toBeGreaterThanOrEqual(0);
    await expect(
      repository.listWorkItemPage({ cursor: "released", stage: "ready", limit: 100 }),
    ).resolves.toEqual(
      fullProjection.slice(closedIndex + 1).filter(({ stage }) => stage === "ready"),
    );
    await expect(
      repository.listWorkItemPage({ cursor: "missing", limit: 3 }),
    ).resolves.toEqual([]);

    for (const expected of fullProjection) {
      await expect(repository.getWorkItem(expected.id)).resolves.toEqual(
        expected,
      );
    }
  });

  it("bounds transferred queue rows and serves the expected twelve-agent workload", async () => {
    const itemCount = 240;
    await db.insert(schema.workItem).values(
      Array.from({ length: itemCount }, (_, index) => ({
        id: `queue-${index.toString().padStart(3, "0")}`,
        title: `Queue item ${index}`,
      })),
    );
    await db.insert(schema.workItemPriorityContext).values(
      Array.from({ length: itemCount }, (_, index) => ({
        workItemId: `queue-${index.toString().padStart(3, "0")}`,
        rank: (index + 1) * 1_024,
      })),
    );
    const beforeMetrics = createDatabaseQueryMetrics();
    const afterMetrics = createDatabaseQueryMetrics();
    const beforeDb = createDb(databaseURL, { metrics: beforeMetrics });
    const afterDb = createDb(databaseURL, { metrics: afterMetrics });
    try {
      await beforeDb.execute(sql`select 1`);
      await afterDb.execute(sql`select 1`);
      Object.assign(beforeMetrics, createDatabaseQueryMetrics());
      Object.assign(afterMetrics, createDatabaseQueryMetrics());
      const beforeStartedAt = performance.now();
      const before = await new WorkGraphRepository(beforeDb).listWorkItems();
      const beforeDurationMs = performance.now() - beforeStartedAt;
      const afterStartedAt = performance.now();
      const after = await new WorkGraphRepository(afterDb).listWorkItemPage({
        stage: "ready",
        limit: 6,
      });
      const afterDurationMs = performance.now() - afterStartedAt;
      expect(before).toHaveLength(itemCount);
      expect(after).toHaveLength(6);
      expect(after).toEqual(before.slice(0, 6));
      expect(afterMetrics.queryCount).toBeLessThan(beforeMetrics.queryCount);
      expect(afterMetrics.resultRowCount).toBe(6);
      expect(afterMetrics.resultRowCount).toBeLessThan(
        beforeMetrics.resultRowCount,
      );
      console.info(
        "queue-read-characteristics",
        JSON.stringify({
          before: { ...beforeMetrics, durationMs: beforeDurationMs },
          after: { ...afterMetrics, durationMs: afterDurationMs },
        }),
      );
    } finally {
      await closeDb(beforeDb);
      await closeDb(afterDb);
    }

    const expectedAgentWorkload = 12;
    const concurrentDb = createDb(databaseURL, {
      maxConnections: expectedAgentWorkload,
    });
    try {
      const concurrentRepository = new WorkGraphRepository(concurrentDb);
      const concurrencyStartedAt = performance.now();
      const results = await Promise.allSettled(
        Array.from({ length: expectedAgentWorkload }, () =>
          concurrentRepository.listWorkItemPage({
            stage: "ready",
            limit: 6,
          }),
        ),
      );
      expect(results.every(({ status }) => status === "fulfilled")).toBe(true);
      expect(
        results.every(
          (result) => result.status === "fulfilled" && result.value.length === 6,
        ),
      ).toBe(true);
      console.info(
        "queue-read-concurrency",
        JSON.stringify({
          agents: expectedAgentWorkload,
          durationMs: performance.now() - concurrencyStartedAt,
          failures: results.filter(({ status }) => status === "rejected").length,
        }),
      );
    } finally {
      await closeDb(concurrentDb);
    }
  });

  it("reclaims stale work with a higher epoch and expires the old lease", async () => {
    await repository.createWorkItem({ id: "work", title: "Stale work" });
    const firstLease = await repository.claimWorkItem({
      leaseId: leaseId(30),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!firstLease) throw new Error("Expected the first claim to succeed.");

    await db
      .update(schema.lease)
      .set({
        acquiredAt: new Date("2000-01-01T00:00:00Z"),
        expiresAt: new Date("2000-01-01T00:01:00Z"),
      })
      .where(eq(schema.lease.id, firstLease.id));

    expect((await repository.getWorkItem("work")).stage).toBe("stale");

    const reclaimed = await repository.claimWorkItem({
      leaseId: leaseId(31),
      workerId: "worker-b",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    expect(reclaimed).toEqual(
      expect.objectContaining({
        id: leaseId(31),
        workItemId: "work",
        workerId: "worker-b",
        epoch: 2,
      }),
    );

    const history = await repository.listLeases("work");
    expect(history[0]).toEqual(
      expect.objectContaining({
        id: firstLease.id,
        epoch: 1,
        outcome: "expired",
      }),
    );
    expect(history[0]?.endedAt).toBeInstanceOf(Date);
    expect(history[1]).toEqual(reclaimed);

    await expect(
      repository.renewLease({
        leaseId: firstLease.id,
        epoch: firstLease.epoch,
        leaseDurationSeconds: 300,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "lease_not_current",
      }),
    );
    await expect(
      repository.terminateClaimedWorkItem({
        leaseId: firstLease.id,
        epoch: firstLease.epoch,
        workItemId: "work",
        outcome: "released",
        ...completionEvidence,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "lease_not_current",
      }),
    );
  });

  it("recovers stale child work after an ancestor gains a blocker", async () => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    await repository.createWorkItem({
      id: "started",
      title: "Started child",
      parentId: "parent",
    });
    await repository.createWorkItem({
      id: "not-started",
      title: "Not-started child",
      parentId: "parent",
    });
    await repository.createWorkItem({ id: "blocker", title: "Blocker" });
    const firstLease = await repository.claimWorkItem({
      leaseId: leaseId(32),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "started",
    });
    if (!firstLease) throw new Error("Expected the first claim to succeed.");

    await repository.addDependency(dependency("parent", "blocker"));
    await db
      .update(schema.lease)
      .set({
        acquiredAt: new Date("2000-01-01T00:00:00Z"),
        expiresAt: new Date("2000-01-01T00:01:00Z"),
      })
      .where(eq(schema.lease.id, firstLease.id));

    expect(await repository.getWorkItem("started")).toEqual(
      expect.objectContaining({ stage: "stale" }),
    );
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(33),
        workerId: "scheduler",
        leaseDurationSeconds: 300,
        parentId: "parent",
      }),
    ).resolves.toBeNull();
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(34),
        workerId: "worker-b",
        leaseDurationSeconds: 300,
        workItemId: "not-started",
      }),
    ).resolves.toBeNull();

    const recoveryAttempts = await Promise.all([
      repository.claimWorkItem({
        leaseId: leaseId(35),
        workerId: "worker-b",
        leaseDurationSeconds: 300,
        workItemId: "started",
      }),
      repository.claimWorkItem({
        leaseId: leaseId(36),
        workerId: "worker-c",
        leaseDurationSeconds: 300,
        workItemId: "started",
      }),
    ]);
    const recovered = recoveryAttempts.find((claim) => claim !== null);
    expect(recoveryAttempts.filter((claim) => claim !== null)).toHaveLength(1);
    expect(recovered).toEqual(
      expect.objectContaining({ workItemId: "started", epoch: 2 }),
    );
    if (!recovered) throw new Error("Expected one recovery to succeed.");

    await expect(
      repository.renewLease({
        leaseId: firstLease.id,
        epoch: firstLease.epoch,
        leaseDurationSeconds: 300,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "lease_not_current",
      }),
    );
    await expect(
      repository.terminateClaimedWorkItem({
        leaseId: firstLease.id,
        epoch: firstLease.epoch,
        workItemId: "started",
        outcome: "released",
        ...completionEvidence,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "lease_not_current",
      }),
    );

    await repository.terminateClaimedWorkItem({
      leaseId: recovered.id,
      epoch: recovered.epoch,
      workItemId: "started",
      outcome: "released",
      ...completionEvidence,
    });

    expect(await repository.listLeases("started")).toEqual([
      expect.objectContaining({ epoch: 1, outcome: "expired" }),
      expect.objectContaining({ epoch: 2, outcome: "released" }),
    ]);
    expect(
      (await repository.listEvents({ workItemId: "started" })).map(
        ({ type }) => type,
      ),
    ).toEqual([
      "work_item.created",
      "lease.claimed",
      "lease.ended",
      "lease.claimed",
      "lease.ended",
      "work_item.lifecycle_changed",
    ]);
    expect((await repository.getWorkItem("started")).lifecycle).toBe(
      "released",
    );
    expect(await repository.listDependencies({ workItemId: "parent" })).toEqual(
      [dependency("parent", "blocker")],
    );
  });

  it("renews only the active lease at the current epoch", async () => {
    await repository.createWorkItem({ id: "work", title: "Renewable work" });
    const claimed = await repository.claimWorkItem({
      leaseId: leaseId(40),
      workerId: "worker-a",
      leaseDurationSeconds: 60,
      workItemId: "work",
    });
    if (!claimed) throw new Error("Expected the claim to succeed.");

    await expect(
      repository.renewLease({
        leaseId: claimed.id,
        epoch: claimed.epoch + 1,
        leaseDurationSeconds: 600,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "lease_not_current",
      }),
    );

    const renewed = await repository.renewLease({
      leaseId: claimed.id,
      epoch: claimed.epoch,
      leaseDurationSeconds: 600,
    });
    expect(renewed.expiresAt.getTime()).toBeGreaterThan(
      claimed.expiresAt.getTime(),
    );
    expect(renewed.acquiredAt).toEqual(claimed.acquiredAt);
  });

  it("rejects renewal when a lease expires while waiting for its item lock", async () => {
    await repository.createWorkItem({ id: "work", title: "Expiring work" });
    const claimed = await repository.claimWorkItem({
      leaseId: leaseId(41),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!claimed) throw new Error("Expected the claim to succeed.");
    await db
      .update(schema.lease)
      .set({ expiresAt: sql`clock_timestamp() + interval '1 second'` })
      .where(eq(schema.lease.id, claimed.id));

    let announceLock: (() => void) | undefined;
    const itemLocked = new Promise<void>((resolve) => {
      announceLock = resolve;
    });
    let releaseLock: (() => void) | undefined;
    const holdLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const lockTransaction = db.transaction(async (transaction) => {
      await transaction
        .select({ id: schema.workItem.id })
        .from(schema.workItem)
        .where(eq(schema.workItem.id, "work"))
        .for("update");
      announceLock?.();
      await holdLock;
    });
    await itemLocked;

    const renewalResult = Promise.allSettled([
      repository.renewLease({
        leaseId: claimed.id,
        epoch: claimed.epoch,
        leaseDurationSeconds: 300,
      }),
    ]);
    try {
      await waitForDatabaseLock();
      await db.execute(sql`select pg_sleep(1.1)`);
    } finally {
      releaseLock?.();
      await lockTransaction;
    }

    const [renewal] = await renewalResult;
    if (!renewal) throw new Error("Expected one renewal result.");
    expectWorkGraphError(renewal, "lease_not_current");
  });

  it("terminates claimed work and retains the lease outcome", async () => {
    await repository.createWorkItem({ id: "work", title: "Claimed work" });
    const claimed = await repository.claimWorkItem({
      leaseId: leaseId(50),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!claimed) throw new Error("Expected the claim to succeed.");

    await expect(
      repository.releaseWorkItem("work", completionEvidence),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "work_item_has_current_lease",
      }),
    );

    const completed = await repository.terminateClaimedWorkItem({
      leaseId: claimed.id,
      epoch: claimed.epoch,
      workItemId: "work",
      outcome: "released",
      ...completionEvidence,
    });

    expect(completed.lease.outcome).toBe("released");
    expect(completed.lease.endedAt).toBeInstanceOf(Date);
    expect(completed.unblockedWorkItemIds).toEqual([]);
    expect(projectWorkItemStage(await repository.load(), "work")).toBe(
      "released",
    );
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(51),
        workerId: "worker-b",
        leaseDurationSeconds: 300,
        workItemId: "work",
      }),
    ).resolves.toBeNull();
    await expect(
      repository.terminateClaimedWorkItem({
        leaseId: claimed.id,
        epoch: claimed.epoch,
        workItemId: "work",
        outcome: "cancelled",
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "lease_not_current",
      }),
    );
  });

  it("rejects direct termination when a claim commits during its lock wait", async () => {
    await repository.createWorkItem({ id: "work", title: "Contended work" });

    let announceLock: (() => void) | undefined;
    const itemLocked = new Promise<void>((resolve) => {
      announceLock = resolve;
    });
    let finishClaim: (() => void) | undefined;
    const holdClaim = new Promise<void>((resolve) => {
      finishClaim = resolve;
    });
    const claimTransaction = db.transaction(async (transaction) => {
      await transaction
        .select({ id: schema.workItem.id })
        .from(schema.workItem)
        .where(eq(schema.workItem.id, "work"))
        .for("update");
      announceLock?.();
      await holdClaim;
      await transaction.insert(schema.lease).values({
        id: leaseId(52),
        workItemId: "work",
        workerId: "worker-a",
        epoch: 1,
        expiresAt: sql`clock_timestamp() + interval '5 minutes'`,
      });
    });
    await itemLocked;

    const terminationResult = Promise.allSettled([
      repository.releaseWorkItem("work", completionEvidence),
    ]);
    try {
      await waitForDatabaseLock();
    } finally {
      finishClaim?.();
    }
    await claimTransaction;

    const [termination] = await terminationResult;
    if (!termination) throw new Error("Expected one termination result.");
    expectWorkGraphError(termination, "work_item_has_current_lease");
    expect(
      (await repository.load()).workItems.find(({ id }) => id === "work")
        ?.lifecycle,
    ).toBe("open");
    expect(await repository.getCurrentLease("work")).toEqual(
      expect.objectContaining({ id: leaseId(52), epoch: 1 }),
    );
  });

  it("expires a stale lease before direct termination", async () => {
    await repository.createWorkItem({ id: "work", title: "Abandoned work" });
    await db.insert(schema.lease).values({
      id: leaseId(53),
      workItemId: "work",
      workerId: "worker-a",
      epoch: 1,
      acquiredAt: new Date(Date.now() - 120_000),
      expiresAt: new Date(Date.now() - 60_000),
    });

    await repository.cancelWorkItem("work");

    expect(
      (await repository.load()).workItems.find(({ id }) => id === "work")
        ?.lifecycle,
    ).toBe("cancelled");
    expect(await repository.getCurrentLease("work")).toBeNull();
    expect(await repository.listLeases("work")).toEqual([
      expect.objectContaining({
        id: leaseId(53),
        epoch: 1,
        outcome: "expired",
        endedAt: expect.any(Date),
      }),
    ]);
  });

  it("fails closed when claim coordination cannot lock the graph", async () => {
    await repository.createWorkItem({ id: "work", title: "Unclaimable work" });
    await db
      .delete(schema.graphMutationLock)
      .where(eq(schema.graphMutationLock.id, "global"));

    try {
      await expect(
        repository.claimWorkItem({
          leaseId: leaseId(60),
          workerId: "worker-a",
          leaseDurationSeconds: 300,
        }),
      ).rejects.toThrow("The global graph mutation lock row is missing.");
      expect(await repository.listLeases("work")).toEqual([]);
    } finally {
      await db.insert(schema.graphMutationLock).values({ id: "global" });
    }
  });

  it("rejects malformed lease commands before reaching PostgreSQL", async () => {
    await repository.createWorkItem({ id: "work", title: "Valid work" });

    await expect(
      repository.releaseWorkItem("work", {
        mergeEvidence: " ",
        deploymentEvidence: completionEvidence.deploymentEvidence,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_completion_evidence",
      }),
    );

    await expect(
      repository.claimWorkItem({
        leaseId: "not-a-uuid",
        workerId: "worker-a",
        leaseDurationSeconds: 300,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_lease_id",
      }),
    );
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(70),
        workerId: " ",
        leaseDurationSeconds: 300,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_worker_id",
      }),
    );
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(71),
        workerId: "worker-a",
        leaseDurationSeconds: 0,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_lease_duration",
      }),
    );
    await expect(
      repository.terminateClaimedWorkItem({
        leaseId: leaseId(72),
        epoch: 1,
        workItemId: "work",
        outcome: "released",
        ...completionEvidence,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "lease_not_current",
      }),
    );

    await repository.createWorkItem({ id: "other", title: "Other work" });
    await repository.claimWorkItem({
      leaseId: leaseId(73),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    await expect(
      repository.claimWorkItem({
        leaseId: leaseId(73),
        workerId: "worker-b",
        leaseDurationSeconds: 300,
        workItemId: "other",
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "duplicate_lease_id",
      }),
    );
  });
});

describe("lease-fenced notes and attention", () => {
  it("rejects audit records whose lease belongs to another work item", async () => {
    await repository.createWorkItem({ id: "work", title: "Work" });
    await repository.createWorkItem({ id: "other", title: "Other" });
    const claimed = await repository.claimWorkItem({
      leaseId: recordId(230),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!claimed) throw new Error("Expected work to be claimed.");

    expect(
      await rejectedDatabaseError(
        db.insert(schema.note).values({
          id: recordId(231),
          workItemId: "other",
          leaseId: claimed.id,
          author: "worker-a",
          content: "Mismatched provenance",
        }),
      ),
    ).toEqual(
      expect.objectContaining({
        code: "23503",
        constraint_name: "notes_lease_work_item_fk",
      }),
    );
    expect(
      await rejectedDatabaseError(
        db.insert(schema.attentionRequest).values({
          id: recordId(232),
          workItemId: "other",
          requestingLeaseId: claimed.id,
          kind: "review",
          question: "Can this mismatched lease be recorded?",
          blocking: false,
        }),
      ),
    ).toEqual(
      expect.objectContaining({
        code: "23503",
        constraint_name: "attention_requests_lease_work_item_fk",
      }),
    );
    expect(await db.select().from(schema.note)).toHaveLength(0);
    expect(await db.select().from(schema.attentionRequest)).toHaveLength(0);
  });

  it("filters and bounds attention requests in PostgreSQL", async () => {
    const work = [
      { id: "first", leaseId: recordId(240) },
      { id: "resolved", leaseId: recordId(241) },
      { id: "last", leaseId: recordId(242) },
    ] as const;
    for (const item of work) {
      await repository.createWorkItem({ id: item.id, title: item.id });
      const claimed = await repository.claimWorkItem({
        leaseId: item.leaseId,
        workerId: "worker-a",
        leaseDurationSeconds: 300,
        workItemId: item.id,
      });
      if (!claimed) throw new Error(`Expected ${item.id} to be claimed.`);
    }

    const first = await repository.createAttentionRequest({
      id: recordId(243),
      workItemId: "first",
      leaseId: work[0].leaseId,
      epoch: 1,
      kind: "decision",
      question: "First question",
      blocking: true,
    });
    const resolved = await repository.createAttentionRequest({
      id: recordId(244),
      workItemId: "resolved",
      leaseId: work[1].leaseId,
      epoch: 1,
      kind: "review",
      question: "Resolved question",
      blocking: false,
    });
    const resolution = await repository.resolveAttentionRequest({
      id: recordId(245),
      attentionRequestId: resolved.attentionRequest.id,
      resolution: "Resolved answer",
    });
    const last = await repository.createAttentionRequest({
      id: recordId(246),
      workItemId: "last",
      leaseId: work[2].leaseId,
      epoch: 1,
      kind: "decision",
      question: "Last question",
      blocking: true,
    });

    expect(
      await repository.listAttentionRequests({
        state: "unresolved",
        blocking: true,
        limit: 1,
      }),
    ).toEqual([{ ...first.attentionRequest, resolution: null }]);
    expect(
      await repository.listAttentionRequests({
        state: "unresolved",
        blocking: true,
        cursor: first.attentionRequest.id,
        limit: 1,
      }),
    ).toEqual([{ ...last.attentionRequest, resolution: null }]);
    expect(
      await repository.listAttentionRequests({
        workItemId: "resolved",
        state: "resolved",
        blocking: false,
        limit: 1,
      }),
    ).toEqual([
      {
        ...resolved.attentionRequest,
        resolution: resolution.resolution,
      },
    ]);
  });

  it("records an idempotent note only for the current lease epoch", async () => {
    await repository.createWorkItem({ id: "work", title: "Work" });
    const claimed = await repository.claimWorkItem({
      leaseId: recordId(201),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!claimed) throw new Error("Expected work to be claimed.");
    const input = {
      id: recordId(202),
      workItemId: "work",
      leaseId: claimed.id,
      epoch: claimed.epoch,
      content: "The API contract is generated from the route registry.",
    };
    const options = { idempotencyKey: recordId(203) };

    const first = await repository.createNote(input, options);
    const replay = await repository.createNote(input, options);

    expect(replay).toEqual(first);
    expect(await repository.listNotes("work")).toEqual([first]);
    const second = await repository.createNote({
      ...input,
      id: recordId(206),
      content: "The CLI exposes this second note through a cursor.",
    });
    expect(
      await repository.listNotes({ workItemId: "work", limit: 1 }),
    ).toEqual([first]);
    expect(
      await repository.listNotes({
        workItemId: "work",
        cursor: first.id,
        limit: 1,
      }),
    ).toEqual([second]);
    await expect(
      repository.createNote(
        { ...input, id: recordId(204), epoch: claimed.epoch + 1 },
        { idempotencyKey: recordId(205) },
      ),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "lease_not_current",
      }),
    );
  });

  it("appends one immutable attributed note without changing released history", async () => {
    await repository.createWorkItem({ id: "work", title: "Work" });
    const claimed = await repository.claimWorkItem({
      leaseId: recordId(250),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!claimed) throw new Error("Expected work to be claimed.");
    const workingNote = await repository.createNote({
      id: recordId(251),
      workItemId: "work",
      leaseId: claimed.id,
      epoch: claimed.epoch,
      content: "Working history",
    });
    await repository.terminateClaimedWorkItem({
      workItemId: "work",
      leaseId: claimed.id,
      epoch: claimed.epoch,
      outcome: "released",
      ...completionEvidence,
    });

    const [workItemBefore] = await db
      .select()
      .from(schema.workItem)
      .where(eq(schema.workItem.id, "work"));
    const leasesBefore = await repository.listLeases("work");
    const releaseEventsBefore = await repository.listEvents({
      workItemId: "work",
      type: "work_item.lifecycle_changed",
      lifecycle: "released",
    });
    const input = {
      id: recordId(252),
      workItemId: "work",
      author: "reviewer-a",
      content: "Production exposed a follow-up.",
    };
    const options = { idempotencyKey: recordId(253) };

    const first = await repository.createPostReleaseNote(input, options);
    const replay = await repository.createPostReleaseNote(input, options);

    expect(replay).toEqual(first);
    expect(first).toEqual(
      expect.objectContaining({
        leaseId: null,
        author: "reviewer-a",
        content: "Production exposed a follow-up.",
        createdAt: expect.any(Date),
      }),
    );
    expect(await repository.listNotes("work")).toEqual([workingNote, first]);
    expect(await db.select().from(schema.workItem)).toContainEqual(
      workItemBefore,
    );
    expect(await repository.listLeases("work")).toEqual(leasesBefore);
    expect(
      await repository.listEvents({
        workItemId: "work",
        type: "work_item.lifecycle_changed",
        lifecycle: "released",
      }),
    ).toEqual(releaseEventsBefore);

    expect(
      await rejectedDatabaseError(
        db
          .update(schema.note)
          .set({ content: "Edited history" })
          .where(eq(schema.note.id, workingNote.id)),
      ),
    ).toEqual(expect.objectContaining({ code: "55000" }));
    expect(
      await rejectedDatabaseError(
        db.delete(schema.note).where(eq(schema.note.id, first.id)),
      ),
    ).toEqual(expect.objectContaining({ code: "55000" }));
  });

  it("rejects post-release discussion on open and cancelled work", async () => {
    await repository.createWorkItem({ id: "open", title: "Open" });
    await repository.createWorkItem({ id: "cancelled", title: "Cancelled" });
    await repository.cancelWorkItem("cancelled");

    for (const [index, workItemId] of ["open", "cancelled"].entries()) {
      await expect(
        repository.createPostReleaseNote({
          id: recordId(260 + index),
          workItemId,
          author: "reviewer-a",
          content: "Should not be recorded.",
        }),
      ).rejects.toEqual(
        expect.objectContaining<Partial<WorkGraphError>>({
          code: "work_item_not_released",
        }),
      );
    }
  });

  it("requires an explicit claim to resume work after attention resolution", async () => {
    await repository.createWorkItem({ id: "work", title: "Work" });
    const claimed = await repository.claimWorkItem({
      leaseId: recordId(206),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!claimed) throw new Error("Expected work to be claimed.");
    const requestInput = {
      id: recordId(207),
      workItemId: "work",
      leaseId: claimed.id,
      epoch: claimed.epoch,
      kind: "decision",
      question: "Should this endpoint accept non-blocking requests?",
      note: "The schema can represent either choice.",
      blocking: true,
    };
    const requestOptions = { idempotencyKey: recordId(208) };

    const opened = await repository.createAttentionRequest(
      requestInput,
      requestOptions,
    );
    const replay = await repository.createAttentionRequest(
      requestInput,
      requestOptions,
    );

    expect(replay).toEqual(opened);
    expect(opened.attentionRequest).toEqual(
      expect.objectContaining({
        requestingLeaseId: claimed.id,
        kind: "decision",
        question: "Should this endpoint accept non-blocking requests?",
        note: "The schema can represent either choice.",
        blocking: true,
      }),
    );
    expect(opened.endedLease).toEqual(
      expect.objectContaining({
        workerId: "worker-a",
        outcome: "attention_requested",
      }),
    );
    expect((await repository.getWorkItem("work")).stage).toBe(
      "needs_attention",
    );
    expect(await repository.listAttentionRequests()).toEqual([
      { ...opened.attentionRequest, resolution: null },
    ]);
    await expect(
      repository.claimWorkItem({
        leaseId: recordId(209),
        workerId: "worker-b",
        leaseDurationSeconds: 300,
        workItemId: "work",
      }),
    ).resolves.toBeNull();

    const resolutionInput = {
      id: recordId(210),
      attentionRequestId: opened.attentionRequest.id,
      resolution: "Keep both forms and let blocking control the lease.",
    };
    const resolutionOptions = { idempotencyKey: recordId(211) };
    const resolution = await repository.resolveAttentionRequest(
      resolutionInput,
      resolutionOptions,
    );
    const resolutionReplay = await repository.resolveAttentionRequest(
      resolutionInput,
      resolutionOptions,
    );

    expect(resolutionReplay).toEqual(resolution);
    expect(await repository.listAttentionRequests()).toEqual([
      {
        ...opened.attentionRequest,
        resolution: resolution.resolution,
      },
    ]);
    expect((await repository.getWorkItem("work")).stage).toBe("ready");
    await expect(
      repository.claimWorkItem({
        leaseId: recordId(212),
        workerId: "worker-b",
        leaseDurationSeconds: 300,
      }),
    ).resolves.toBeNull();

    await repository.createWorkItem({ id: "fresh", title: "Fresh work" });
    const automaticClaim = await repository.claimWorkItem({
      leaseId: recordId(213),
      workerId: "worker-b",
      leaseDurationSeconds: 300,
    });
    expect(automaticClaim).toEqual(
      expect.objectContaining({ workItemId: "fresh", epoch: 1 }),
    );

    const resumed = await repository.claimWorkItem({
      leaseId: recordId(214),
      workerId: "worker-b",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    expect(resumed).toEqual(
      expect.objectContaining({ workerId: "worker-b", epoch: 2 }),
    );
  });

  it("recomputes other blockers after resolving attention", async () => {
    await repository.createWorkItem({ id: "work", title: "Work" });
    await repository.createWorkItem({ id: "blocker", title: "Blocker" });
    const claimed = await repository.claimWorkItem({
      leaseId: recordId(213),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!claimed) throw new Error("Expected work to be claimed.");
    const opened = await repository.createAttentionRequest({
      id: recordId(214),
      workItemId: "work",
      leaseId: claimed.id,
      epoch: claimed.epoch,
      kind: "input",
      question: "Which prerequisite applies?",
      blocking: true,
    });
    await repository.addDependency(dependency("work", "blocker"));

    await repository.resolveAttentionRequest({
      id: recordId(215),
      attentionRequestId: opened.attentionRequest.id,
      resolution: "The blocker must finish first.",
    });

    expect((await repository.getWorkItem("work")).stage).toBe("blocked");
  });

  it("keeps a lease active for non-blocking attention", async () => {
    await repository.createWorkItem({ id: "work", title: "Work" });
    const claimed = await repository.claimWorkItem({
      leaseId: recordId(216),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!claimed) throw new Error("Expected work to be claimed.");

    const opened = await repository.createAttentionRequest({
      id: recordId(217),
      workItemId: "work",
      leaseId: claimed.id,
      epoch: claimed.epoch,
      kind: "review",
      question: "Can someone check the wording while implementation continues?",
      blocking: false,
    });

    expect(opened.endedLease).toBeNull();
    expect((await repository.getWorkItem("work")).stage).toBe("in_progress");
    expect(await repository.getCurrentLease("work")).toEqual(claimed);
  });

  it("accepts exactly one of two concurrent resolutions", async () => {
    await repository.createWorkItem({ id: "work", title: "Work" });
    const claimed = await repository.claimWorkItem({
      leaseId: recordId(218),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!claimed) throw new Error("Expected work to be claimed.");
    const opened = await repository.createAttentionRequest({
      id: recordId(219),
      workItemId: "work",
      leaseId: claimed.id,
      epoch: claimed.epoch,
      kind: "decision",
      question: "Choose one answer.",
      blocking: true,
    });

    const results = await Promise.allSettled([
      repository.resolveAttentionRequest({
        id: recordId(220),
        attentionRequestId: opened.attentionRequest.id,
        resolution: "First answer.",
      }),
      repository.resolveAttentionRequest({
        id: recordId(221),
        attentionRequestId: opened.attentionRequest.id,
        resolution: "Second answer.",
      }),
    ]);

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
      1,
    );
    const [rejected] = results.filter(({ status }) => status === "rejected");
    if (!rejected) throw new Error("Expected one resolution to be rejected.");
    expectWorkGraphError(rejected, "attention_request_already_resolved");
  });
});

describe("Work Graph PostgreSQL persistence", () => {
  it("persists a sparse work item without fixed task or readiness fields", async () => {
    await repository.createWorkItem({
      id: "sparse",
      title: "Sparse work item",
    });

    expect(await repository.load()).toEqual({
      workItems: [
        {
          id: "sparse",
          title: "Sparse work item",
          lifecycle: "open",
          parentId: null,
          rank: null,
          priorityRank: 1024,
          schedulingInitiativeId: null,
          schedulingProjectId: null,
          expedited: false,
          expediteReason: null,
        },
      ],
      dependencies: [],
      contexts: [],
      architectureDecisions: [],
      references: [],
      pullRequests: [],
      workItemPullRequests: [],
    });

    const columns = await db.execute<{ column_name: string }>(sql`
      select column_name
      from information_schema.columns
      where table_schema = 'public' and table_name = 'work_items'
      order by ordinal_position
    `);
    expect(columns.map(({ column_name }) => column_name)).toEqual([
      "id",
      "title",
      "lifecycle",
      "created_at",
      "updated_at",
      "expedited",
      "expedite_reason",
    ]);
  });

  it("rejects scheduling scopes on work that inherits parent priority", async () => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });

    await expect(
      repository.createWorkItem({
        id: "child",
        title: "Child",
        parentId: "parent",
        schedulingInitiativeId: "initiative",
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_scheduling_scope",
      }),
    );

    await repository.createWorkItem({
      id: "valid-child",
      title: "Valid child",
      parentId: "parent",
    });
    await expect(
      repository.setWorkItemSchedulingScope("valid-child", {
        schedulingInitiativeId: null,
        schedulingProjectId: null,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_priority_move",
      }),
    );
  });

  it("serializes concurrent retries of one sparse work-item creation", async () => {
    const key = "00000000-0000-4000-8000-000000000081";
    const request = () =>
      repository.createWorkItem(
        { id: "retried", title: "Created once" },
        { idempotencyKey: key },
      );

    const [first, retry] = await Promise.all([request(), request()]);

    expect(first).toEqual(retry);
    expect((await repository.load()).workItems).toEqual([
      {
        id: "retried",
        title: "Created once",
        lifecycle: "open",
        parentId: null,
        rank: null,
        priorityRank: 1024,
        schedulingInitiativeId: null,
        schedulingProjectId: null,
        expedited: false,
        expediteReason: null,
      },
    ]);
    await expect(
      repository.createWorkItem(
        { id: "different", title: "Different input" },
        { idempotencyKey: key },
      ),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "idempotency_key_reused",
      }),
    );
    expect(await db.select().from(schema.idempotencyKey)).toHaveLength(1);
  });

  it("includes expedite state in work-item creation idempotency", async () => {
    const key = "00000000-0000-4000-8000-000000000082";
    const options = { idempotencyKey: key };
    await repository.createWorkItem(
      {
        id: "urgent",
        title: "Urgent work",
        expedited: true,
        expediteReason: "Restore production.",
      },
      options,
    );

    await expect(
      repository.createWorkItem(
        { id: "urgent", title: "Urgent work" },
        options,
      ),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "idempotency_key_reused",
      }),
    );
  });

  it("derives readiness from persisted hierarchy, dependencies, and lifecycle", async () => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    await repository.createWorkItem({
      id: "child",
      title: "Child",
      parentId: "parent",
    });
    await repository.createWorkItem({ id: "blocker", title: "Blocker" });
    await repository.addDependency(dependency("parent", "blocker"));

    const blocked = await repository.listWorkItems();
    expect(blocked.find(({ id }) => id === "parent")?.stage).toBe("blocked");
    expect(blocked.find(({ id }) => id === "child")?.stage).toBe("blocked");

    await repository.releaseWorkItem("child", completionEvidence);
    await repository.cancelWorkItem("blocker");

    const ready = await repository.getWorkItem("parent");
    expect(ready).toEqual(
      expect.objectContaining({
        id: "parent",
        lifecycle: "open",
        stage: "ready",
        currentLease: null,
      }),
    );
    expect((await repository.load()).dependencies).toEqual([
      dependency("parent", "blocker"),
    ]);
  });

  it("records explicit terminal changes once", async () => {
    await repository.createWorkItem({ id: "released", title: "Released" });
    await repository.createWorkItem({ id: "cancelled", title: "Cancelled" });

    await repository.releaseWorkItem("released", completionEvidence);
    await repository.cancelWorkItem("cancelled");

    const graph = await repository.load();
    expect(projectWorkItemStage(graph, "released")).toBe("released");
    expect(projectWorkItemStage(graph, "cancelled")).toBe("cancelled");
    await expect(repository.cancelWorkItem("released")).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "work_item_already_terminal",
      }),
    );
  });

  it("reparents work without replacing its identity or lifecycle", async () => {
    await repository.createWorkItem({
      id: "old-parent",
      title: "Old parent",
    });
    await repository.createWorkItem({
      id: "new-parent",
      title: "New parent",
    });
    await repository.createWorkItem({
      id: "work",
      title: "Stable work",
      parentId: "old-parent",
    });
    await repository.releaseWorkItem("work", completionEvidence);

    await repository.reparentWorkItem("work", "new-parent");

    expect(
      (await repository.load()).workItems.find(({ id }) => id === "work"),
    ).toEqual({
      id: "work",
      title: "Stable work",
      lifecycle: "released",
      parentId: "new-parent",
      rank: null,
      priorityRank: null,
      schedulingInitiativeId: null,
      schedulingProjectId: null,
      expedited: false,
      expediteReason: null,
    });
  });

  it("rolls back a work item whose parent does not exist", async () => {
    await expect(
      repository.createWorkItem({
        id: "orphan",
        title: "Orphan",
        parentId: "missing",
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "work_item_not_found",
      }),
    );

    expect((await repository.load()).workItems).toEqual([]);
  });

  it("preserves domain errors across database transactions", async () => {
    await repository.createWorkItem({ id: "existing", title: "Existing" });

    await expect(
      repository.createWorkItem({ id: "existing", title: "Duplicate" }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "duplicate_work_item",
      }),
    );
    await expect(
      repository.createWorkItem(
        { id: "invalid-key", title: "Invalid key" },
        { idempotencyKey: "not-a-uuid" },
      ),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_idempotency_key",
      }),
    );
    await expect(repository.reparentWorkItem("", null)).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_work_item_id",
      }),
    );
    await expect(
      repository.reparentWorkItem("existing", ""),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "invalid_parent_id",
      }),
    );
    await expect(
      repository.releaseWorkItem("missing", completionEvidence),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "work_item_not_found",
      }),
    );
    await expect(repository.getWorkItem("missing")).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "work_item_not_found",
      }),
    );
    await expect(
      repository.addDependency(dependency("existing", "missing")),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "work_item_not_found",
      }),
    );
  });
});

describe("atomic graph mutations", () => {
  const createThreeItems = async (): Promise<void> => {
    await repository.createWorkItem({ id: "a", title: "A" });
    await repository.createWorkItem({ id: "b", title: "B" });
    await repository.createWorkItem({ id: "c", title: "C" });
  };

  it("rejects hierarchy cycles and leaves the previous parent intact", async () => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    await repository.createWorkItem({
      id: "child",
      title: "Child",
      parentId: "parent",
    });

    await expect(
      repository.reparentWorkItem("parent", "child"),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({ code: "graph_cycle" }),
    );

    const graph = await repository.load();
    expect(graph.workItems.find(({ id }) => id === "parent")?.parentId).toBe(
      null,
    );
    expect(graph.workItems.find(({ id }) => id === "child")?.parentId).toBe(
      "parent",
    );
  });

  it("rejects direct constraint violations with domain errors", async () => {
    await repository.createWorkItem({ id: "a", title: "A" });
    await repository.createWorkItem({ id: "b", title: "B" });

    await expect(repository.reparentWorkItem("a", "a")).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({ code: "graph_cycle" }),
    );
    await expect(
      repository.addDependency(dependency("a", "a")),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "self_dependency",
      }),
    );

    const edge = dependency("a", "b");
    await repository.addDependency(edge);
    await expect(repository.addDependency(edge)).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "dependency_already_exists",
      }),
    );
  });

  it("can move a child back to the graph root", async () => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    await repository.createWorkItem({
      id: "child",
      title: "Child",
      parentId: "parent",
    });

    await repository.reparentWorkItem("child", null);

    expect(
      (await repository.load()).workItems.find(({ id }) => id === "child")
        ?.parentId,
    ).toBeNull();
  });

  it("replays reparenting with the same mutation key", async () => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    await repository.createWorkItem({ id: "child", title: "Child" });
    const options = {
      idempotencyKey: "00000000-0000-4000-8000-000000000084",
    };

    await repository.reparentWorkItem("child", "parent", options);
    await repository.reparentWorkItem("child", "parent", options);

    expect(
      (await repository.load()).workItems.find(({ id }) => id === "child")
        ?.parentId,
    ).toBe("parent");
    expect(
      (await repository.listEvents({ workItemId: "child" })).filter(
        ({ type }) => type === "work_item.reparented",
      ),
    ).toHaveLength(1);
  });

  it("rejects reusing a reparent mutation key for a different parent", async () => {
    await repository.createWorkItem({ id: "first", title: "First" });
    await repository.createWorkItem({ id: "second", title: "Second" });
    await repository.createWorkItem({ id: "child", title: "Child" });
    const options = {
      idempotencyKey: "00000000-0000-4000-8000-000000000085",
    };

    await repository.reparentWorkItem("child", "first", options);
    await expect(
      repository.reparentWorkItem("child", "second", options),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "idempotency_key_reused",
      }),
    );
  });

  it("fails closed when the graph-mutation lock is missing", async () => {
    await repository.createWorkItem({ id: "a", title: "A" });
    await repository.createWorkItem({ id: "b", title: "B" });
    await db
      .delete(schema.graphMutationLock)
      .where(eq(schema.graphMutationLock.id, "global"));

    try {
      await expect(
        repository.addDependency(dependency("a", "b")),
      ).rejects.toThrow("The global graph mutation lock row is missing.");
      expect((await repository.load()).dependencies).toEqual([]);
    } finally {
      await db.insert(schema.graphMutationLock).values({ id: "global" });
    }
  });

  it("rejects direct and transitive dependency cycles atomically", async () => {
    await createThreeItems();
    await repository.addDependency(dependency("a", "b"));
    await repository.addDependency(dependency("b", "c"));

    await expect(
      repository.addDependency(dependency("c", "a")),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({ code: "graph_cycle" }),
    );

    expect((await repository.load()).dependencies).toEqual([
      dependency("a", "b"),
      dependency("b", "c"),
    ]);
  });

  it("replays dependency additions and removals with separate mutation keys", async () => {
    await repository.createWorkItem({ id: "a", title: "A" });
    await repository.createWorkItem({ id: "b", title: "B" });
    const edge = dependency("a", "b");
    const addOptions = {
      idempotencyKey: "00000000-0000-4000-8000-000000000082",
    };
    const removeOptions = {
      idempotencyKey: "00000000-0000-4000-8000-000000000083",
    };

    await repository.addDependency(edge, addOptions);
    await repository.addDependency(edge, addOptions);
    expect((await repository.load()).dependencies).toEqual([edge]);

    await expect(
      repository.removeDependency(edge, addOptions),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "idempotency_key_reused",
      }),
    );
    await repository.removeDependency(edge, removeOptions);
    await repository.removeDependency(edge, removeOptions);

    expect((await repository.load()).dependencies).toEqual([]);
    expect(await db.select().from(schema.idempotencyKey)).toHaveLength(2);
  });

  it.each([
    ["child depending on its parent", "child", "parent"],
    ["parent depending on its descendant", "parent", "child"],
  ])("rejects a %s in the combined waits-for graph", async (_name, from, to) => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    await repository.createWorkItem({
      id: "child",
      title: "Child",
      parentId: "parent",
    });

    await expect(
      repository.addDependency(dependency(from, to)),
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({ code: "graph_cycle" }),
    );
    expect((await repository.load()).dependencies).toEqual([]);
  });

  it("serializes concurrent hierarchy and dependency edits", async () => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    await repository.createWorkItem({ id: "child", title: "Child" });

    const results = await Promise.allSettled([
      repository.reparentWorkItem("child", "parent"),
      repository.addDependency(dependency("child", "parent")),
    ]);

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
      1,
    );
    const [rejection] = results.filter(({ status }) => status === "rejected");
    if (!rejection) throw new Error("Expected one graph mutation to fail.");
    expectWorkGraphError(rejection, "graph_cycle");

    const graph = await repository.load();
    expect(() => projectWorkItemStage(graph, "parent")).not.toThrow();
    expect(
      graph.dependencies.length +
        graph.workItems.filter(({ parentId }) => parentId !== null).length,
    ).toBe(1);
  });

  it("removes dependencies without merging them into hierarchy", async () => {
    await createThreeItems();
    const edge = dependency("a", "b");
    await repository.addDependency(edge);
    await repository.reparentWorkItem("c", "a");

    await repository.removeDependency(edge);

    const graph = await repository.load();
    expect(graph.dependencies).toEqual([]);
    expect(graph.workItems.find(({ id }) => id === "c")?.parentId).toBe("a");
    await expect(repository.removeDependency(edge)).rejects.toEqual(
      expect.objectContaining<Partial<WorkGraphError>>({
        code: "dependency_not_found",
      }),
    );
  });
});

describe("immutable event history", () => {
  it("records graph changes once and lists them by work item and sequence", async () => {
    const createOptions = { idempotencyKey: recordId(901) };
    await repository.createWorkItem(
      { id: "parent", title: "Parent" },
      createOptions,
    );
    await repository.createWorkItem(
      { id: "parent", title: "Parent" },
      createOptions,
    );
    await repository.createWorkItem({
      id: "child",
      title: "Child",
      parentId: "parent",
    });
    await repository.reparentWorkItem("child", null);
    await repository.addDependency(dependency("child", "parent"));
    await repository.removeDependency(dependency("child", "parent"));

    const childEvents = await repository.listEvents({ workItemId: "child" });
    expect(childEvents.map(({ type }) => type)).toEqual([
      "work_item.created",
      "work_item.reparented",
      "dependency.added",
      "dependency.removed",
    ]);
    expect(childEvents[0]?.data).toEqual({
      title: "Child",
      parentId: "parent",
      rank: null,
      priorityRank: null,
      schedulingInitiativeId: null,
      schedulingProjectId: null,
    });

    const afterFirst = await repository.listEvents({
      afterSequence: childEvents[0]?.sequence,
      limit: 2,
    });
    expect(afterFirst).toHaveLength(2);
    expect(
      afterFirst.every(
        ({ sequence }) => sequence > (childEvents[0]?.sequence ?? 0),
      ),
    ).toBe(true);
    expect(
      (await repository.listEvents()).filter(
        ({ type, workItemId }) =>
          type === "work_item.created" && workItemId === "parent",
      ),
    ).toHaveLength(1);
  });

  it("keeps sequence cursors stable across concurrent transaction commits", async () => {
    const concurrentDb = createDb(databaseURL);
    let markFirstInsertComplete: () => void = () => undefined;
    const firstInsertComplete = new Promise<void>((resolve) => {
      markFirstInsertComplete = resolve;
    });
    let allowFirstCommit: () => void = () => undefined;
    const firstMayCommit = new Promise<void>((resolve) => {
      allowFirstCommit = resolve;
    });

    const firstTransaction = db.transaction(async (transaction) => {
      await transaction
        .insert(schema.event)
        .values({ type: "test.first", data: {} });
      markFirstInsertComplete();
      await firstMayCommit;
    });
    await firstInsertComplete;

    const secondTransaction = concurrentDb.transaction(async (transaction) => {
      await transaction
        .insert(schema.event)
        .values({ type: "test.second", data: {} });
    });

    try {
      await waitForDatabaseLock();
      await expect(repository.listEvents()).resolves.toEqual([]);
      await expect(
        repository.readAnalyticsExportBatch({ afterSequence: 0, limit: 100 }),
      ).resolves.toMatchObject({
        events: [],
        scopes: [],
        sourceUpperWatermark: 0,
      });
    } finally {
      allowFirstCommit();
      await Promise.all([firstTransaction, secondTransaction]);
      await closeDb(concurrentDb);
    }

    const storedEvents = await repository.listEvents();
    expect(storedEvents.map(({ type }) => type)).toEqual([
      "test.first",
      "test.second",
    ]);
    await expect(
      repository.readAnalyticsExportBatch({ afterSequence: 0, limit: 100 }),
    ).resolves.toMatchObject({
      events: storedEvents,
      sourceUpperWatermark: storedEvents.at(-1)?.sequence,
    });
    await expect(
      repository.listEvents({ afterSequence: storedEvents[0]?.sequence }),
    ).resolves.toEqual([storedEvents[1]]);
  });

  it("reads bounded analytics ranges with inherited scope from one snapshot", async () => {
    await repository.putKnowledgeScope({
      id: "initiative",
      kind: "initiative",
      title: "Initiative",
      canonicalUrl: "https://example.test/initiatives/initiative",
      markdownUrl: "https://example.test/initiatives/initiative.md",
    });
    await repository.putKnowledgeScope({
      id: "project",
      kind: "project",
      title: "Project",
      canonicalUrl: "https://example.test/projects/project",
      markdownUrl: "https://example.test/projects/project.md",
    });
    await repository.addKnowledgeScopeRelationship({
      parentKnowledgeScopeId: "initiative",
      childKnowledgeScopeId: "project",
    });
    await repository.createWorkItem({
      id: "root",
      title: "Root",
      priorityRank: 1024,
      schedulingInitiativeId: "initiative",
      schedulingProjectId: "project",
    });
    await repository.createWorkItem({
      id: "child",
      title: "Child",
      parentId: "root",
    });

    const batch = await repository.readAnalyticsExportBatch({
      afterSequence: 0,
      limit: 2,
    });

    expect(batch.events).toHaveLength(2);
    expect(batch.sourceUpperWatermark).toBeGreaterThan(
      batch.events.at(-1)?.sequence ?? 0,
    );
    expect(batch.capturedAt).toMatch(/Z$/);
    expect(batch.scopes).toEqual([
      {
        workItemId: "child",
        initiativeId: "initiative",
        projectId: "project",
      },
      {
        workItemId: "root",
        initiativeId: "initiative",
        projectId: "project",
      },
    ]);
    await expect(
      repository.readAnalyticsExportBatch({ afterSequence: -1, limit: 1 }),
    ).rejects.toThrow("checkpoint");
    await expect(
      repository.readAnalyticsExportBatch({ afterSequence: 0, limit: 0 }),
    ).rejects.toThrow("batch limit");
  });

  it("uses the event sequence index for analytics range reads", async () => {
    await repository.createWorkItem({ id: "first", title: "First" });
    await repository.createWorkItem({ id: "second", title: "Second" });

    const planRows = await db.transaction(async (transaction) => {
      await transaction.execute(sql`set local enable_seqscan = off`);
      return transaction.execute<Record<string, unknown>>(sql`
        explain (costs off)
        select *
        from ${schema.event}
        where ${schema.event.sequence} > 0
          and ${schema.event.sequence} <= 100
        order by ${schema.event.sequence}
        limit 100
      `);
    });
    const plan = JSON.stringify(planRows);
    expect(plan).toContain("events_pkey");
    expect(plan).toContain("sequence");
  });

  it("records lease, attention, and lifecycle changes", async () => {
    await repository.createWorkItem({ id: "work", title: "Work" });
    const firstLease = await repository.claimWorkItem({
      leaseId: recordId(910),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!firstLease) throw new Error("Expected the first claim to succeed.");
    await repository.renewLease({
      leaseId: firstLease.id,
      epoch: firstLease.epoch,
      leaseDurationSeconds: 600,
    });
    await repository.createAttentionRequest({
      id: recordId(911),
      workItemId: "work",
      leaseId: firstLease.id,
      epoch: firstLease.epoch,
      kind: "context",
      question: "Where is the brief?",
      blocking: false,
    });
    await repository.createAttentionRequest({
      id: recordId(912),
      workItemId: "work",
      leaseId: firstLease.id,
      epoch: firstLease.epoch,
      kind: "decision",
      question: "Ship this change?",
      blocking: true,
    });
    await repository.resolveAttentionRequest({
      id: recordId(913),
      attentionRequestId: recordId(912),
      resolution: "Ship it.",
    });
    const secondLease = await repository.claimWorkItem({
      leaseId: recordId(914),
      workerId: "worker-b",
      leaseDurationSeconds: 300,
      workItemId: "work",
    });
    if (!secondLease) throw new Error("Expected the second claim to succeed.");
    await repository.terminateClaimedWorkItem({
      leaseId: secondLease.id,
      epoch: secondLease.epoch,
      workItemId: "work",
      outcome: "released",
      ...completionEvidence,
    });

    const events = await repository.listEvents({ workItemId: "work" });
    expect(events.map(({ type }) => type)).toEqual([
      "work_item.created",
      "lease.claimed",
      "lease.renewed",
      "attention.requested",
      "attention.requested",
      "lease.ended",
      "attention.resolved",
      "lease.claimed",
      "lease.ended",
      "work_item.lifecycle_changed",
    ]);
    expect(events.at(-1)?.data).toEqual({
      from: "open",
      to: "released",
      ...completionEvidence,
    });
    expect(
      await repository.listEvents({
        workItemId: "work",
        type: "work_item.lifecycle_changed",
        lifecycle: "released",
        limit: 1,
      }),
    ).toEqual([events.at(-1)]);
    expect(
      await repository.listLeases({
        workItemId: "work",
        afterEpoch: firstLease.epoch,
        limit: 1,
      }),
    ).toEqual([expect.objectContaining({ id: secondLease.id, epoch: 2 })]);
  });

  it("records decomposition graph and lease changes in the same transaction", async () => {
    await repository.createWorkItem({ id: "parent", title: "Parent" });
    const parentLease = await repository.claimWorkItem({
      leaseId: recordId(920),
      workerId: "worker-a",
      leaseDurationSeconds: 300,
      workItemId: "parent",
    });
    if (!parentLease) throw new Error("Expected the parent claim to succeed.");
    await repository.decomposeClaimedWorkItem({
      leaseId: parentLease.id,
      epoch: parentLease.epoch,
      workItemId: "parent",
      children: [
        { id: "first", title: "First", rank: 1 },
        { id: "second", title: "Second", rank: 2 },
      ],
      dependencies: [dependency("second", "first")],
      claim: {
        workItemId: "first",
        leaseId: recordId(921),
        leaseDurationSeconds: 300,
      },
    });

    expect((await repository.listEvents()).map(({ type }) => type)).toEqual([
      "work_item.created",
      "lease.claimed",
      "work_item.created",
      "work_item.created",
      "dependency.added",
      "work_item.decomposed",
      "lease.ended",
      "lease.claimed",
    ]);
    expect(
      await repository.listDependencies({
        workItemId: "first",
        limit: 1,
      }),
    ).toEqual([dependency("second", "first")]);
  });

  it("rejects updates, deletes, and truncation at the database boundary", async () => {
    await repository.createWorkItem({ id: "work", title: "Work" });
    const [storedEvent] = await repository.listEvents();
    if (!storedEvent) throw new Error("Expected a creation event.");

    expect(
      (
        await rejectedDatabaseError(
          db
            .update(schema.event)
            .set({ type: "work_item.reparented" })
            .where(eq(schema.event.sequence, storedEvent.sequence)),
        )
      )?.code,
    ).toBe("55000");
    expect(
      (
        await rejectedDatabaseError(
          db
            .delete(schema.event)
            .where(eq(schema.event.sequence, storedEvent.sequence)),
        )
      )?.code,
    ).toBe("55000");
    expect(
      (
        await rejectedDatabaseError(
          db.execute(sql`truncate table ${schema.event}`),
        )
      )?.code,
    ).toBe("55000");
    await expect(repository.listEvents()).resolves.toEqual([storedEvent]);
  });
});

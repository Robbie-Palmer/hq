import { readFileSync } from "node:fs";
import { URL } from "node:url";

/** Account-scoped incident queries, using a dedicated diagnostic token. */
export interface DiagnosticConfig {
  includeObserver?: boolean;
  accountId: string;
  analyticsBucketName: string;
  hyperdriveId: string;
  token: string;
}

type Event = {
  source: string | Record<string, unknown>;
  timestamp?: number;
  $workers?: { requestId?: string };
};
type RouteUsage = {
  method: string;
  route: string;
  requests: number;
  cacheHits: number;
  cacheMisses: number;
  cacheRefreshes: number;
  databaseQueries: number;
  databaseResultRows: number;
  databaseResultBytesEstimated: number;
  responseBytes: number;
  durationMs: number;
  firstObservedAt?: number;
  lastObservedAt?: number;
};
type Pool = {
  avg: {
    currentPoolSize: number;
    availablePoolSlots: number;
    waitingClients: number;
  };
  max: { currentPoolSize: number; maxPoolSize: number; waitingClients: number };
  dimensions: { coloCode: string };
};
type R2Operation = {
  sum: { requests: number };
  dimensions: { actionStatus: string; actionType: string };
};
type R2Storage = {
  max: {
    metadataSize: number;
    objectCount: number;
    payloadSize: number;
    uploadCount: number;
  };
  dimensions: { datetime: string };
};

export const poolQuery = readFileSync(
  new URL("../queries/hyperdrive-pools.graphql", import.meta.url),
  "utf8",
);

function analyticsSource(event: Event): Record<string, unknown> {
  const source =
    typeof event.source === "string"
      ? (JSON.parse(event.source) as Record<string, unknown>)
      : event.source;
  const status = source.status;
  const outcome = source.outcome;
  if (
    status !== "exported" &&
    status !== "no_events" &&
    status !== "resumed" &&
    outcome !== "error"
  ) {
    throw new Error("Unexpected Work Graph analytics event");
  }
  const numericKeys = [
    "durationMilliseconds",
    "databaseReads",
    "databaseResultRows",
    "databaseResultBytesEstimated",
  ] as const;
  if (
    numericKeys.some(
      (key) =>
        typeof source[key] !== "number" ||
        !Number.isFinite(source[key]) ||
        source[key] < 0,
    )
  ) {
    throw new Error("Unexpected Work Graph analytics event");
  }
  return source;
}

function projectAnalyticsRun(event: Event): Record<string, unknown> {
  const source = analyticsSource(event);
  const outcome = source.outcome;
  const projected: Record<string, unknown> = {
    timestamp: event.timestamp,
    outcome: outcome === "error" ? "error" : "success",
    durationMilliseconds: source.durationMilliseconds,
    databaseReads: source.databaseReads,
    databaseResultRows: source.databaseResultRows,
    databaseResultBytesEstimated: source.databaseResultBytesEstimated,
    workerVersion: source.workerVersion,
  };
  if (outcome === "error") {
    projected.reason = source.reason;
    return projected;
  }
  for (const key of [
    "status",
    "batches",
    "eventRows",
    "scopeRows",
    "bytes",
    "throughSequence",
    "sourceUpperWatermark",
    "checkpointLag",
  ]) {
    if (source[key] !== undefined) projected[key] = source[key];
  }
  return projected;
}

function countCacheRead(current: RouteUsage, status: unknown) {
  if (status === "hit") current.cacheHits++;
  if (status === "miss") current.cacheMisses++;
  if (status === "refresh") current.cacheRefreshes++;
}

function observerSource(event: Event): Record<string, unknown> | undefined {
  try {
    const source = typeof event.source === "string" ? JSON.parse(event.source) : event.source;
    return source && typeof source === "object" ? source : undefined;
  } catch {
    return undefined;
  }
}

function observerSummary(events: Event[]) {
  let queueDatabaseQueries: number | null = null;
  const counts = { processed: 0, unmatched: 0, ignored: 0, failed: 0, reconciliations: 0 };
  for (const event of events) {
    const source = observerSource(event);
    if (!source) continue;
    if (source.operation === "github-reconciliation") counts.reconciliations++;
    if (source.operation === "github-batch" && typeof source.databaseQueries === "number" &&
        Number.isSafeInteger(source.databaseQueries) && source.databaseQueries >= 0) {
      queueDatabaseQueries = (queueDatabaseQueries ?? 0) + source.databaseQueries;
    }
    const key = source.disposition;
    if (key === "processed" || key === "unmatched" || key === "ignored" || key === "failed") {
      counts[key]++;
    }
  }
  return { ...counts, queueDatabaseQueries };
}

export async function diagnose(
  config: DiagnosticConfig,
  start: Date,
  end: Date,
  send: typeof fetch = fetch,
) {
  if (
    !config.token ||
    !config.analyticsBucketName ||
    ![config.accountId, config.hyperdriveId].every((id) =>
      /^[0-9a-f]{32}$/.test(id),
    )
  ) {
    throw new Error(
      "Dedicated token and valid account and Hyperdrive IDs are required",
    );
  }
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    start >= end ||
    end.getTime() - start.getTime() > 7 * 86400000
  ) {
    throw new Error("Use a positive window of at most seven days");
  }
  async function post(path: string, body: unknown) {
    let response: Response;
    try {
      response = await send(`https://api.cloudflare.com/client/v4${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new Error("Cloudflare diagnostic query could not connect");
    }
    if (!response.ok)
      throw new Error(
        `Cloudflare diagnostic query returned HTTP ${response.status}`,
      );
    const result = (await response.json()) as Record<string, unknown>;
    if (
      result.success === false ||
      (Array.isArray(result.errors) && result.errors.length > 0)
    ) {
      throw new Error(
        "Cloudflare rejected the diagnostic query; check permissions and schema",
      );
    }
    return result;
  }
  async function logs(
    queryId: string,
    filters: Array<Record<string, unknown>>,
    service = "work-graph-api",
  ): Promise<Event[]> {
    const result = await post(
      `/accounts/${config.accountId}/workers/observability/telemetry/query`,
      {
        queryId,
        timeframe: { from: start.getTime(), to: end.getTime() },
        view: "events",
        limit: 2000,
        parameters: {
          filterCombination: "and",
          filters: [
            {
              key: "$metadata.service",
              value: service,
              type: "string",
              operation: "eq",
            },
            ...filters,
          ],
        },
      },
    );
    const events = (result.result as { events: { events: Event[] } }).events
      .events;
    if (!Array.isArray(events))
      throw new Error("Unexpected Cloudflare events response");
    return events;
  }
  const statusFilters = (statusKey: string) => [
    { key: statusKey, value: 500, type: "number", operation: "gte" },
    { key: statusKey, value: 600, type: "number", operation: "lt" },
  ];
  const invocations = await logs(
    "work-graph-production-invocation-errors",
    statusFilters("$workers.event.response.status"),
  );
  const records = await logs(
    "work-graph-production-application-errors",
    statusFilters("status"),
  );
  const usageEvents = await logs("work-graph-production-route-usage", [
    {
      key: "event",
      value: "request_usage",
      type: "string",
      operation: "eq",
    },
  ]);
  const analyticsEvents = await logs("work-graph-production-analytics-runs", [
    {
      key: "route",
      value: "worker.scheduled.analytics",
      type: "string",
      operation: "eq",
    },
  ]);
  const observerEvents = config.includeObserver
    ? await logs("work-graph-observer-activity", [], "work-graph-github-observer")
    : [];
  const metrics = await post("/graphql", {
    query: poolQuery,
    variables: {
      accountTag: config.accountId,
      configId: config.hyperdriveId,
      bucketName: config.analyticsBucketName,
      start: start.toISOString(),
      end: end.toISOString(),
    },
  });
  const accounts = (
    metrics.data as {
      viewer: {
        accounts: {
          hyperdrivePoolSizesAdaptiveGroups: Pool[];
          hyperdriveQueriesAdaptiveGroups: { count: number }[];
          r2OperationsAdaptiveGroups: R2Operation[];
          r2StorageAdaptiveGroups: R2Storage[];
        }[];
      };
    }
  ).viewer.accounts;
  if (accounts.length !== 1 || !accounts[0])
    throw new Error("Expected one account in the Hyperdrive metrics response");
  const pools = accounts[0].hyperdrivePoolSizesAdaptiveGroups;
  const queryRows = accounts[0].hyperdriveQueriesAdaptiveGroups;
  const r2Operations = accounts[0].r2OperationsAdaptiveGroups;
  const r2Storage = accounts[0].r2StorageAdaptiveGroups;
  const validCount = (value: number) => Number.isFinite(value) && value >= 0;
  if (
    !Array.isArray(pools) ||
    !Array.isArray(queryRows) ||
    !Array.isArray(r2Operations) ||
    !Array.isArray(r2Storage) ||
    pools.some(
      (row) =>
        ![
          row.max.waitingClients,
          row.max.currentPoolSize,
          row.max.maxPoolSize,
          row.avg.waitingClients,
        ].every(validCount),
    ) ||
    queryRows.some((row) => !validCount(row.count)) ||
    r2Operations.some(
      (row) =>
        !validCount(row.sum.requests) ||
        typeof row.dimensions.actionType !== "string" ||
        typeof row.dimensions.actionStatus !== "string",
    ) ||
    r2Storage.some(
      (row) =>
        ![
          row.max.metadataSize,
          row.max.objectCount,
          row.max.payloadSize,
          row.max.uploadCount,
        ].every(validCount) || typeof row.dimensions.datetime !== "string",
    )
  ) {
    throw new Error("Unexpected Hyperdrive metrics response");
  }
  const queryErrors = queryRows.reduce((sum, row) => sum + row.count, 0);
  const analyticsRuns = analyticsEvents.map(projectAnalyticsRun);
  const successfulAnalyticsRuns = analyticsRuns.filter(
    ({ outcome }) => outcome === "success",
  );
  const latestAnalyticsTimestamp = Math.max(
    ...successfulAnalyticsRuns
      .map(({ timestamp }) => timestamp)
      .filter((timestamp): timestamp is number => typeof timestamp === "number"),
    0,
  );
  const analyticsFreshnessMilliseconds =
    latestAnalyticsTimestamp === 0 ? null : end.getTime() - latestAnalyticsTimestamp;
  const analyticsLimitBreached = successfulAnalyticsRuns.some((run) => {
    const batches = typeof run.batches === "number" ? run.batches : 1;
    return batches < 1 || batches > 10 ||
      (typeof run.durationMilliseconds === "number" &&
        run.durationMilliseconds > batches * 30_000) ||
      (typeof run.databaseReads === "number" && run.databaseReads > batches * 10) ||
      (typeof run.databaseResultBytesEstimated === "number" &&
        run.databaseResultBytesEstimated > batches * 2 * 1024 * 1024) ||
      (typeof run.eventRows === "number" && run.eventRows > batches * 1_000) ||
      (typeof run.bytes === "number" && run.bytes > batches * 1024 * 1024) ||
      (typeof run.checkpointLag === "number" && run.checkpointLag > 2_000);
  });
  // Project fixed application fields. Native URLs, headers, stacks, SQL, and
  // historical raw exception messages must not reach terminal or CI output.
  const errors = records.map((event) => {
    const source =
      typeof event.source === "string"
        ? JSON.parse(event.source)
        : event.source;
    const record: Record<string, unknown> = {};
    for (const key of [
      "requestId",
      "route",
      "outcome",
      "status",
      "workerVersion",
      "exceptionClass",
    ]) {
      if (Object.hasOwn(source, key)) record[key] = source[key];
    }
    record.timestamp = event.timestamp;
    record.invocationId = event.$workers?.requestId;
    return record;
  });
  const databaseMinutes = new Set<number>();
  const usageByRoute = [
    ...usageEvents.reduce((routes, event) => {
      const source =
        typeof event.source === "string"
          ? (JSON.parse(event.source) as Record<string, unknown>)
          : event.source;
      const method = source.method;
      const route = source.route;
      const metricKeys = [
        "databaseQueryCount",
        "databaseResultRowCount",
        "databaseResultBytesEstimated",
        "responseBytes",
        "durationMs",
      ] as const;
      if (
        typeof method !== "string" ||
        typeof route !== "string" ||
        metricKeys.some(
          (key) =>
            typeof source[key] !== "number" ||
            !Number.isFinite(source[key]) ||
            source[key] < 0,
        )
      ) {
        throw new Error("Unexpected Work Graph usage event");
      }
      const key = `${method} ${route}`;
      if (typeof event.timestamp === "number" && Number(source.databaseQueryCount) > 0) {
        databaseMinutes.add(Math.floor(event.timestamp / 60000));
      }
      const current = routes.get(key) ?? {
        method,
        route,
        requests: 0,
        cacheHits: 0,
        cacheMisses: 0,
        cacheRefreshes: 0,
        databaseQueries: 0,
        databaseResultRows: 0,
        databaseResultBytesEstimated: 0,
        responseBytes: 0,
        durationMs: 0,
      };
      current.requests += 1;
      countCacheRead(current, source.cacheStatus);
      current.databaseQueries += source.databaseQueryCount as number;
      current.databaseResultRows += source.databaseResultRowCount as number;
      current.databaseResultBytesEstimated +=
        source.databaseResultBytesEstimated as number;
      current.responseBytes += source.responseBytes as number;
      current.durationMs += source.durationMs as number;
      if (typeof event.timestamp === "number") {
        current.firstObservedAt = Math.min(
          current.firstObservedAt ?? event.timestamp,
          event.timestamp,
        );
        current.lastObservedAt = Math.max(
          current.lastObservedAt ?? event.timestamp,
          event.timestamp,
        );
      }
      routes.set(key, current);
      return routes;
    }, new Map<string, RouteUsage>()).values(),
  ].sort(
    (left, right) =>
      right.databaseResultBytesEstimated -
        left.databaseResultBytesEstimated ||
      right.databaseQueries - left.databaseQueries ||
      `${left.method} ${left.route}`.localeCompare(
        `${right.method} ${right.route}`,
      ),
  );
  return {
    from: start.toISOString(),
    to: end.toISOString(),
    http5xxInvocations: invocations.length,
    truncated:
      invocations.length === 2000 ||
      records.length === 2000 ||
      usageEvents.length === 2000 ||
      observerEvents.length === 2000 ||
      analyticsEvents.length === 2000,
    errors,
    ...(config.includeObserver ? { observer: observerSummary(observerEvents) } : {}),
    apiMinutesWithQueries: databaseMinutes.size,
    usageByRoute,
    analyticsRuns,
    failedPublications: analyticsRuns.filter(({ outcome }) => outcome === "error").length,
    analyticsFreshnessMilliseconds,
    analyticsLimitBreached,
    hyperdrivePools: pools,
    hyperdriveQueryErrors: queryErrors,
    r2Operations,
    r2Storage: r2Storage[0] ?? null,
    unhealthy:
      invocations.length > 0 ||
      records.length > 0 ||
      analyticsRuns.some(({ outcome }) => outcome === "error") ||
      analyticsLimitBreached ||
      (analyticsFreshnessMilliseconds !== null &&
        analyticsFreshnessMilliseconds > 7 * 60 * 60 * 1_000) ||
      queryErrors > 0 ||
      pools.some(
        (row) =>
          row.avg.waitingClients >= 1 &&
          row.max.currentPoolSize >= row.max.maxPoolSize,
      ),
  };
}

/** Keep server-provided text on one JSON line in terminal and workflow logs. */
export function formatDiagnosticOutput(result: unknown): string {
  return JSON.stringify(result)
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

import { createHash } from "node:crypto";
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  type CompletionCandidateEvaluation,
  type CompletionCandidateReason,
  type CompletionPolicyRevision,
  type CriticalPathProjection,
  type CurrentDeliveryEvidence,
  createKnowledgeScope,
  createWorkGraph,
  type DeliveryActionRequest,
  type DeliveryEvidenceKind,
  type DeliveryEvidenceObservation,
  type DeliveryRecoveryDelivery,
  type DeliveryRecoveryRecord,
  type ExternalDelivery,
  evaluateCompletionCandidate as evaluateDomainCompletionCandidate,
  type GeneratedDeliveryMetadataRevision,
  getWorkItemSchedulingOwner,
  type KnowledgeScope,
  type KnowledgeScopeInput,
  type KnowledgeScopeRelationship,
  MAX_CRITICAL_PATH_BLOCKING_PATHS,
  MAX_CRITICAL_PATH_NODES,
  type NewWorkItemInput,
  normalizeAndValidateContextRecords,
  normalizeArchitectureDecisionUrl,
  normalizeCompletionPolicyRevision,
  normalizeDeliveryActionRequest,
  normalizeDeliveryRecoveryDelivery,
  normalizeEvidenceObservation,
  normalizeExternalDelivery,
  normalizeGeneratedDeliveryMetadata,
  normalizeKnowledgeScopeArchiveReason,
  normalizeRepositoryCompletionPolicyDefaultRevision,
  normalizeWorkItemSelectionScope,
  orderWorkItemsByPriority,
  type PullRequestSnapshot,
  projectCriticalPath as projectDomainCriticalPath,
  projectWorkItemPriorities,
  projectWorkItemPriorityFromCandidates,
  projectWorkItemStage,
  projectWorkItemStageFromFacts,
  type RepositoryCompletionPolicyDefaultRevision,
  type ResolvedDeliveryTargetSnapshot,
  type ResolvedWorkItemContext,
  resolveDeliveryTargets,
  resolveWorkItemContext as resolveDomainWorkItemContext,
  type TerminalWorkItemState,
  validateKnowledgeScopeRelationships,
  validatePostReleaseNote,
  type WorkGraph,
  WorkGraphError,
  type WorkItem,
  type WorkItemArchitectureDecision,
  type WorkItemArchitectureDecisionIdentity,
  type WorkItemContext,
  type WorkItemDependency,
  type WorkItemPriorityCandidate,
  type WorkItemPriorityProjection,
  type WorkItemPullRequest,
  type WorkItemReference,
  type WorkItemSelectionScope,
  type WorkStage,
} from "work-graph-domain";
import type { Db, DbTransaction } from "./connection";
import { correlateWaitingDeliveries } from "./github-correlation";
import { claimableWorkItemWhere } from "./queries/claimable-work-item";
import {
  type GraphCycleRow,
  graphCycleQuery,
} from "./queries/graph-cycle";
import {
  analyticsScopesQuery,
  claimCandidatesQuery,
  type WorkItemPageRow,
  workItemPageQuery,
} from "./queries/work-item-page";
import {
  attentionRequest,
  attentionResolution,
  completionCandidateEvaluation,
  completionPolicyRevision,
  currentDeliveryEvidence,
  deliveryActionRequest,
  deliveryActionResult,
  deliveryEvidenceObservation,
  deliveryMetadataRevision,
  deliveryRecovery,
  deliveryRecoveryDelivery,
  event,
  externalDelivery,
  graphMutationLock,
  idempotencyKey,
  knowledgeScope,
  knowledgeScopeRelationship,
  lease,
  note,
  pullRequest,
  repositoryCurrentDeliveryMetadataRevision,
  repositoryCompletionPolicyDefaultRevision,
  workItem,
  workItemArchitectureDecision,
  workItemCompletionCandidate,
  workItemCompletionPolicy,
  workItemContext,
  workItemDeliveryTargetOverride,
  workItemDependency,
  workItemHierarchy,
  workItemPriorityContext,
  workItemPullRequest,
  workItemPullRequestCurrentDeliveryResolution,
  workItemPullRequestDeliveryResolution,
  workItemReference,
} from "./schema";

const GRAPH_MUTATION_LOCK_ID = "global";
const EVENT_SEQUENCE_LOCK_ID = "event-sequence";
const PRIORITY_RANK_GAP = 1_024;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type ActionableDeliveryObservation =
  typeof deliveryEvidenceObservation.$inferSelect & {
    kind: "pull_request" | "deployment";
    state: "success" | "failure" | "cancelled";
  };
const isActionableDeliveryObservation = (
  observation: typeof deliveryEvidenceObservation.$inferSelect,
): observation is ActionableDeliveryObservation =>
  observation.kind !== "ci" && observation.state !== "pending";

interface DeliveryTargetResolutionOutcome {
  readonly targets: readonly ResolvedDeliveryTargetSnapshot[];
  readonly subjects: readonly string[];
  readonly changedPaths: readonly string[];
  readonly failureCode: string | null;
}

const selectCurrentDeliveryMetadataRevision = async (
  transaction: DbTransaction,
  repository: string,
): Promise<typeof deliveryMetadataRevision.$inferSelect | undefined> => {
  const [metadata] = await transaction
    .select({
      repository: deliveryMetadataRevision.repository,
      sourceRevision: deliveryMetadataRevision.sourceRevision,
      targets: deliveryMetadataRevision.targets,
      createdAt: deliveryMetadataRevision.createdAt,
    })
    .from(repositoryCurrentDeliveryMetadataRevision)
    .innerJoin(
      deliveryMetadataRevision,
      and(
        eq(
          deliveryMetadataRevision.repository,
          repositoryCurrentDeliveryMetadataRevision.repository,
        ),
        eq(
          deliveryMetadataRevision.sourceRevision,
          repositoryCurrentDeliveryMetadataRevision.sourceRevision,
        ),
      ),
    )
    .where(eq(repositoryCurrentDeliveryMetadataRevision.repository, repository))
    .limit(1);
  return metadata;
};

const resolveDeliveryTargetOutcome = (input: {
  readonly metadata: typeof deliveryMetadataRevision.$inferSelect | undefined;
  readonly snapshot: PullRequestSnapshot;
  readonly repository: string;
  readonly schedulingProjectId: string | null;
  readonly overrideTargetIds: readonly string[];
}): DeliveryTargetResolutionOutcome => {
  const changedPaths = input.snapshot.changedPaths ?? [];
  try {
    if (!input.metadata) {
      throw new WorkGraphError(
        "delivery_metadata_missing",
        `No generated delivery metadata is available for ${input.repository}.`,
      );
    }
    if (
      input.snapshot.deliveryMetadataSourceRevision !== undefined &&
      input.snapshot.deliveryMetadataSourceRevision !==
        input.metadata.sourceRevision
    ) {
      throw new WorkGraphError(
        "delivery_metadata_stale",
        `Pull request metadata revision ${input.snapshot.deliveryMetadataSourceRevision} is not the current catalog revision ${input.metadata.sourceRevision}.`,
      );
    }
    const resolution = resolveDeliveryTargets({
      metadata: {
        repository: input.metadata.repository,
        sourceRevision: input.metadata.sourceRevision,
        targets: input.metadata.targets,
      },
      repository: input.repository,
      ticketProjectId: input.schedulingProjectId,
      changedPaths,
      overrideTargetIds: input.overrideTargetIds,
    });
    return { ...resolution, failureCode: null };
  } catch (error) {
    if (!(error instanceof WorkGraphError)) throw error;
    return { targets: [], subjects: [], changedPaths, failureCode: error.code };
  }
};

const deterministicUuid = (namespace: string, ...parts: readonly string[]): string => {
  const hash = createHash("sha256").update(namespace);
  for (const part of parts) hash.update("\0").update(part);
  const bytes = hash.digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const pullRequestLinkEvaluationId = (
  workItemId: string,
  repository: string,
  number: number,
  evaluatedAt: string,
): string => {
  return deterministicUuid(
    "pull-request-link-completion-candidate",
    workItemId,
    repository,
    number.toString(),
    evaluatedAt,
  );
};
const parentKnowledgeScope = alias(
  knowledgeScope,
  "relationship_parent_knowledge_scope",
);
const selectionLineageWorkItem = alias(workItem, "selection_lineage_work_item");
const childKnowledgeScope = alias(
  knowledgeScope,
  "relationship_child_knowledge_scope",
);

export const WORK_GRAPH_EVENT_TYPES = [
  "attention.requested",
  "attention.resolved",
  "dependency.added",
  "dependency.removed",
  "delivery_action.requested",
  "delivery_action.result_recorded",
  "delivery_recovery.recorded",
  "delivery_recovery.delivery_reserved",
  "context.removed",
  "context.put",
  "knowledge_scope.put",
  "knowledge_scope.archived",
  "knowledge_scope.restored",
  "knowledge_scope_relationship.added",
  "knowledge_scope_relationship.removed",
  "reference.put",
  "pull_request.delivery_targets_resolved",
  "pull_request.linked",
  "pull_request.refreshed",
  "lease.claimed",
  "lease.ended",
  "lease.renewed",
  "note.created",
  "work_item.created",
  "work_item.decomposed",
  "work_item.expedited",
  "work_item.priority_moved",
  "work_item.lifecycle_changed",
  "work_item.reparented",
  "work_item.scheduling_scope_changed",
  "work_item.unexpedited",
  "knowledge_scope.priority_moved",
] as const;

export type WorkGraphEventType = (typeof WORK_GRAPH_EVENT_TYPES)[number];

export type StoredLease = typeof lease.$inferSelect;
export interface TerminateClaimedWorkItemResult {
  readonly lease: StoredLease;
  readonly unblockedWorkItemIds: readonly string[];
}
export type StoredNote = typeof note.$inferSelect;
export type StoredEvent = typeof event.$inferSelect;
export type StoredAttentionRequest = typeof attentionRequest.$inferSelect;
export type StoredAttentionResolution =
  typeof attentionResolution.$inferSelect;
export type StoredCompletionCandidateEvaluation = CompletionCandidateEvaluation & {
  readonly id: string;
};
export type StoredDeliveryActionRequest = typeof deliveryActionRequest.$inferSelect;
export type StoredDeliveryRecoveryDelivery = DeliveryRecoveryDelivery;
export type StoredWorkItemDeliveryEvidence = DeliveryEvidenceObservation & {
  readonly current: boolean;
  readonly projectedAt: string | null;
};

export interface AssignCompletionPolicyInput {
  readonly workItemId: string;
  readonly policyId: string;
  readonly policyRevision: number;
  readonly assignedAt: string;
}

export interface EvaluateCompletionCandidateInput {
  readonly id: string;
  readonly workItemId: string;
  readonly evaluatedAt: string;
}

export type AutomaticReleaseOutcome =
  | "released"
  | "automatic_release_disabled"
  | "completion_requirements_not_met"
  | "active_lease"
  | "already_terminal";

export interface CompletionPolicyEvaluationResult {
  readonly evaluation: StoredCompletionCandidateEvaluation;
  readonly automaticReleaseOutcome: AutomaticReleaseOutcome;
}

export interface ListCurrentDeliveryEvidenceInput {
  readonly repository?: string;
  readonly commitSha?: string;
  readonly kind?: DeliveryEvidenceKind;
}

export interface ListWorkItemDeliveryEvidenceInput {
  readonly workItemId: string;
  readonly currentOnly?: boolean;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface ListDeliveryRecoveriesInput {
  readonly initiatingSessionId?: string;
  readonly workItemId?: string;
  readonly unresolvedOnly?: boolean;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface ReserveDeliveryRecoveryResult {
  readonly delivery: StoredDeliveryRecoveryDelivery;
  readonly created: boolean;
}

export interface GitHubReconciliationTarget {
  readonly repository: string;
  readonly number: number;
}

export interface ListKnowledgeScopesInput {
  readonly kind?: KnowledgeScope["kind"];
  readonly includeArchived?: boolean;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface KnowledgeScopeRelationshipCursor {
  readonly parentKnowledgeScopeId: string;
  readonly childKnowledgeScopeId: string;
}

export interface ListKnowledgeScopeRelationshipsInput {
  readonly includeArchived?: boolean;
  readonly cursor?: KnowledgeScopeRelationshipCursor;
  readonly limit?: number;
}

export interface ArchiveKnowledgeScopeInput {
  readonly reason: string;
}

export interface ClaimWorkItemInput extends WorkItemSelectionScope {
  readonly leaseId: string;
  readonly workerId: string;
  readonly leaseDurationSeconds: number;
  readonly workItemId?: string;
}

export type ListWorkItemsInput = WorkItemSelectionScope;

export interface ListWorkItemPageInput extends WorkItemSelectionScope {
  readonly workItemIds?: readonly string[];
  readonly cursor?: string;
  readonly limit: number;
  readonly stage?: WorkStage;
}

export interface ProjectCriticalPathInput
  extends Omit<WorkItemSelectionScope, "parentId"> {
  readonly rootWorkItemId?: string;
}

export interface WorkItemSchedulingScopeInput {
  readonly schedulingInitiativeId: string | null;
  readonly schedulingProjectId: string | null;
}

export interface RenewLeaseInput {
  readonly leaseId: string;
  readonly epoch: number;
  readonly leaseDurationSeconds: number;
}

export interface CompletionEvidence {
  readonly mergeEvidence: string;
  readonly deploymentEvidence: string;
}

interface ClaimedWorkItemTermination {
  readonly leaseId: string;
  readonly epoch: number;
  readonly workItemId: string;
}

export type TerminateClaimedWorkItemInput = ClaimedWorkItemTermination &
  (
    | ({ readonly outcome: "released" } & CompletionEvidence)
    | { readonly outcome: "cancelled" }
  );

export interface DecompositionChildInput
  extends Omit<
    NewWorkItemInput,
    | "parentId"
    | "priorityRank"
    | "schedulingInitiativeId"
    | "schedulingProjectId"
    | "expedited"
    | "expediteReason"
  > {
  readonly rank: number;
}

export interface DecompositionChildClaimInput {
  readonly workItemId: string;
  readonly leaseId: string;
  readonly leaseDurationSeconds: number;
}

export interface DecomposeClaimedWorkItemInput {
  readonly leaseId: string;
  readonly epoch: number;
  readonly workItemId: string;
  readonly children: readonly DecompositionChildInput[];
  readonly dependencies?: readonly WorkItemDependency[];
  readonly claim?: DecompositionChildClaimInput;
}

export interface RankedWorkItem {
  readonly workItem: WorkItem;
  readonly rank: number;
}

export interface DecomposeClaimedWorkItemResult {
  readonly children: readonly RankedWorkItem[];
  readonly dependencies: readonly WorkItemDependency[];
  readonly endedLease: StoredLease;
  readonly claimedLease: StoredLease | null;
}

interface ValidatedDecomposition {
  readonly children: readonly RankedWorkItem[];
  readonly dependencies: readonly WorkItemDependency[];
  readonly fingerprint: string;
}

interface DecompositionValidationState {
  readonly childIds: Set<string>;
  readonly childRanks: Set<number>;
  readonly parentWorkItemId: string;
}

export interface CreateNoteInput {
  readonly id: string;
  readonly workItemId: string;
  readonly leaseId: string;
  readonly epoch: number;
  readonly content: string;
}

export interface CreatePostReleaseNoteInput {
  readonly id: string;
  readonly workItemId: string;
  readonly author: string;
  readonly content: string;
}

export interface CreateAttentionRequestInput {
  readonly id: string;
  readonly workItemId: string;
  readonly leaseId: string;
  readonly epoch: number;
  readonly kind: string;
  readonly question: string;
  readonly note?: string;
  readonly blocking: boolean;
}

export interface CreateAttentionRequestResult {
  readonly attentionRequest: StoredAttentionRequest;
  readonly endedLease: StoredLease | null;
}

export interface PutDeliveryTargetOverrideInput {
  readonly workItemId: string;
  readonly targetIds: readonly string[];
  readonly updatedAt: string;
}

export interface StoredDeliveryTargetResolution {
  readonly id: string;
  readonly workItemId: string;
  readonly repository: string;
  readonly number: number;
  readonly headSha: string;
  readonly metadataSourceRevision: string;
  readonly changedPaths: readonly string[];
  readonly targets: readonly ResolvedDeliveryTargetSnapshot[];
  readonly subjects: readonly string[];
  readonly overrideTargetIds: readonly string[];
  readonly failureCode: string | null;
  readonly resolvedAt: string;
}

export interface ResolveAttentionRequestInput {
  readonly id: string;
  readonly attentionRequestId: string;
  readonly resolution: string;
}

export interface ResolveAttentionRequestResult {
  readonly resolution: StoredAttentionResolution;
  readonly workItemId: string;
}

export interface AttentionRequestReadModel extends StoredAttentionRequest {
  readonly resolution: StoredAttentionResolution | null;
}

export interface ListAttentionRequestsInput {
  readonly workItemId?: string;
  readonly state?: "unresolved" | "resolved";
  readonly blocking?: boolean;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface ListWorkItemNotesInput {
  readonly workItemId: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface ListEventsInput {
  readonly workItemId?: string;
  readonly type?: WorkGraphEventType;
  readonly lifecycle?: TerminalWorkItemState;
  readonly afterSequence?: number;
  readonly limit?: number;
}

export interface AnalyticsExportScope {
  readonly initiativeId: string | null;
  readonly projectId: string | null;
  readonly workItemId: string;
}

export interface AnalyticsExportBatch {
  readonly capturedAt: string;
  readonly events: readonly StoredEvent[];
  readonly scopes: readonly AnalyticsExportScope[];
  readonly sourceUpperWatermark: number;
}

export interface WorkItemDependencyCursor {
  readonly dependentWorkItemId: string;
  readonly blockerWorkItemId: string;
}

export interface ListWorkItemDependenciesInput {
  readonly workItemId: string;
  readonly cursor?: WorkItemDependencyCursor;
  readonly limit?: number;
}

export interface ListWorkItemLeasesInput {
  readonly workItemId: string;
  readonly afterEpoch?: number;
  readonly limit?: number;
}

interface AppendEventInput {
  readonly type: WorkGraphEventType;
  readonly workItemId?: string;
  readonly data: Record<string, unknown>;
  readonly occurredAt?: Date;
}

export interface WorkItemReadModel extends WorkItem {
  readonly stage: WorkStage;
  readonly currentLease: StoredLease | null;
  readonly priority: WorkItemPriorityProjection;
}

const storedLeaseFromPageRow = (row: WorkItemPageRow): StoredLease | null => {
  if (row.currentLeaseId === null) return null;
  if (
    row.currentLeaseWorkerId === null ||
    row.currentLeaseEpoch === null ||
    row.currentLeaseAcquiredAt === null ||
    row.currentLeaseExpiresAt === null
  ) {
    throw new Error(`Current lease projection for ${row.id} is incomplete.`);
  }
  return {
    id: row.currentLeaseId,
    workItemId: row.id,
    workerId: row.currentLeaseWorkerId,
    epoch: row.currentLeaseEpoch,
    acquiredAt: new Date(row.currentLeaseAcquiredAt),
    expiresAt: new Date(row.currentLeaseExpiresAt),
    endedAt:
      row.currentLeaseEndedAt === null
        ? null
        : new Date(row.currentLeaseEndedAt),
    outcome: row.currentLeaseOutcome as StoredLease["outcome"],
  };
};

interface PriorityLineageRow extends Record<string, unknown> {
  readonly candidateId: string;
  readonly depth: number;
  readonly expediteReason: string | null;
  readonly expedited: boolean;
  readonly id: string;
  readonly lifecycle: WorkItem["lifecycle"];
  readonly parentId: string | null;
  readonly priorityRank: number | null;
  readonly rank: number | null;
  readonly schedulingInitiativeId: string | null;
  readonly schedulingProjectId: string | null;
  readonly title: string;
}

interface TicketRankRow extends Record<string, unknown> {
  readonly ticketRank: number;
  readonly workItemId: string;
}

interface PriorityScopeRow {
  readonly id: string;
  readonly kind: KnowledgeScope["kind"];
  readonly rank: number | null;
}

interface ReadinessFactsRow extends Record<string, unknown> {
  readonly currentTime: string;
  readonly hasUnfinishedDirectChildren: boolean;
  readonly hasUnresolvedBlockingAttention: boolean;
  readonly hasUnsatisfiedDependencies: boolean;
}

export interface PriorityMoveInput {
  readonly higherThanId?: string;
  readonly lowerThanId?: string;
}

export interface IdempotentMutationOptions {
  readonly idempotencyKey?: string;
}

type DatabaseError = Error & {
  code?: string;
  constraint_name?: string;
};

const getDatabaseError = (error: unknown): DatabaseError | undefined => {
  if (!(error instanceof Error)) return undefined;
  if ("code" in error && typeof error.code === "string") {
    return error as DatabaseError;
  }
  if ("cause" in error) {
    return getDatabaseError(error.cause);
  }
  return undefined;
};

const requireIdentifier = (
  value: string,
  code: "invalid_parent_id" | "invalid_work_item_id",
): void => {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new WorkGraphError(
      code,
      code === "invalid_parent_id"
        ? "A parent work item ID cannot be empty."
        : "A work item ID cannot be empty.",
    );
  }
};

const requireKnowledgeScopeId = (value: string): void => {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new WorkGraphError(
      "invalid_knowledge_scope_id",
      "A knowledge scope ID cannot be empty.",
    );
  }
};

const compareStoredRanks = (
  left: { readonly id: string; readonly rank: number | null },
  right: { readonly id: string; readonly rank: number | null },
): number => {
  if (left.rank === null) {
    return right.rank === null ? left.id.localeCompare(right.id) : 1;
  }
  if (right.rank === null) return -1;
  return left.rank - right.rank || left.id.localeCompare(right.id);
};

const medianRank = (count: number): number => Math.floor(count / 2) + 1;

const priorityScopeRank = (
  scopes: readonly PriorityScopeRow[],
  kind: KnowledgeScope["kind"],
  id: string | null,
): number => {
  const matching = scopes
    .filter((scope) => scope.kind === kind)
    .sort(compareStoredRanks);
  const index =
    id === null ? -1 : matching.findIndex((scope) => scope.id === id);
  return index === -1 ? medianRank(matching.length) : index + 1;
};

const priorityCandidatesFromRows = (
  rows: readonly PriorityLineageRow[],
  scopes: readonly PriorityScopeRow[],
  ticketRanks: ReadonlyMap<string, number>,
): readonly WorkItemPriorityCandidate[] => {
  const rowsByCandidate = new Map<string, PriorityLineageRow[]>();
  for (const row of rows) {
    const lineage = rowsByCandidate.get(row.candidateId) ?? [];
    lineage.push(row);
    rowsByCandidate.set(row.candidateId, lineage);
  }

  return [...rowsByCandidate].map(([candidateId, unorderedLineage]) => {
    const lineage = [...unorderedLineage].sort(
      (left, right) => left.depth - right.depth,
    );
    const target = lineage[0];
    if (!target) {
      throw new Error(`Priority candidate ${candidateId} has no work item.`);
    }
    const owner =
      lineage.find(({ priorityRank }) => priorityRank !== null) ?? target;
    const ticketRank = ticketRanks.get(owner.id);
    if (ticketRank === undefined) {
      throw new Error(`Priority owner ${owner.id} has no ticket rank.`);
    }
    return {
      workItemId: candidateId,
      initiativeRank: priorityScopeRank(
        scopes,
        "initiative",
        owner.schedulingInitiativeId,
      ),
      projectRank: priorityScopeRank(
        scopes,
        "project",
        owner.schedulingProjectId,
      ),
      ticketRank,
      expedited: lineage.some(({ expedited }) => expedited),
      path: lineage
        .toReversed()
        .map(({ id, rank }) => ({ id, rank })),
    };
  });
};

const priorityOwnerIdsFromRows = (
  rows: readonly PriorityLineageRow[],
): readonly string[] => {
  const rowsByCandidate = new Map<string, PriorityLineageRow[]>();
  for (const row of rows) {
    const lineage = rowsByCandidate.get(row.candidateId) ?? [];
    lineage.push(row);
    rowsByCandidate.set(row.candidateId, lineage);
  }
  return [
    ...new Set(
      [...rowsByCandidate.values()].map((lineage) => {
        const ordered = [...lineage].sort(
          (left, right) => left.depth - right.depth,
        );
        const target = ordered[0];
        if (!target) throw new Error("Priority candidate has no work item.");
        return (
          ordered.find(({ priorityRank }) => priorityRank !== null) ?? target
        ).id;
      }),
    ),
  ];
};

const knowledgeScopeNotFound = (id: string) =>
  new WorkGraphError(
    "knowledge_scope_not_found",
    `Knowledge scope ${id} does not exist.`,
  );

const selectionScopeIds = (
  scope: WorkItemSelectionScope,
): readonly {
  readonly id: string;
  readonly kind: KnowledgeScope["kind"];
}[] => {
  const normalizedScope = normalizeWorkItemSelectionScope(scope);
  return [
    ...(normalizedScope.includeInitiativeIds ?? []).map((id) => ({
      id,
      kind: "initiative" as const,
    })),
    ...(normalizedScope.excludeInitiativeIds ?? []).map((id) => ({
      id,
      kind: "initiative" as const,
    })),
    ...(normalizedScope.includeProjectIds ?? []).map((id) => ({
      id,
      kind: "project" as const,
    })),
    ...(normalizedScope.excludeProjectIds ?? []).map((id) => ({
      id,
      kind: "project" as const,
    })),
  ];
};

const hasSelectionFilters = (scope: WorkItemSelectionScope): boolean => {
  const normalizedScope = normalizeWorkItemSelectionScope(scope);
  return (
    normalizedScope.parentId !== undefined ||
    normalizedScope.includeInitiativeIds !== undefined ||
    normalizedScope.excludeInitiativeIds !== undefined ||
    normalizedScope.includeParentTitles !== undefined ||
    normalizedScope.excludeParentTitles !== undefined ||
    normalizedScope.includeProjectIds !== undefined ||
    normalizedScope.excludeProjectIds !== undefined
  );
};

const selectionList = (values: readonly string[]): SQL =>
  sql.join(values.map((value) => sql`${value}`), sql`, `);

const caseInsensitiveSelectionList = (values: readonly string[]): SQL =>
  sql.join(values.map((value) => sql`lower(${value})`), sql`, `);

const workItemSelectionWhere = (
  scope: WorkItemSelectionScope,
  source: "standalone" | "queue" = "standalone",
): SQL | undefined => {
  const normalizedScope = normalizeWorkItemSelectionScope(scope);
  const includeInitiativeIds = normalizedScope.includeInitiativeIds ?? [];
  const includeParentTitles = normalizedScope.includeParentTitles ?? [];
  const includeProjectIds = normalizedScope.includeProjectIds ?? [];
  const ownerPredicates: SQL[] = [];
  if (includeInitiativeIds.length > 0) {
    ownerPredicates.push(
      sql`scheduling_initiative_id in (${selectionList(includeInitiativeIds)})`,
    );
  }
  if (includeProjectIds.length > 0) {
    ownerPredicates.push(
      sql`scheduling_project_id in (${selectionList(includeProjectIds)})`,
    );
  }
  const excludeInitiativeIds = normalizedScope.excludeInitiativeIds ?? [];
  if (excludeInitiativeIds.length > 0) {
    ownerPredicates.push(
      sql`(scheduling_initiative_id is null or scheduling_initiative_id not in (${selectionList(excludeInitiativeIds)}))`,
    );
  }
  const excludeProjectIds = normalizedScope.excludeProjectIds ?? [];
  if (excludeProjectIds.length > 0) {
    ownerPredicates.push(
      sql`(scheduling_project_id is null or scheduling_project_id not in (${selectionList(excludeProjectIds)}))`,
    );
  }

  let ownerWhere: SQL | undefined;
  if (ownerPredicates.length > 0) {
    ownerWhere =
      source === "queue"
        // The page already chose the nearest ranked ancestor for every item.
        ? sql`${workItem.id} in (
            select descendant_id from scheduling_owners
            where ${sql.join(ownerPredicates, sql` and `)}
          )`
        : sql`exists (
          with recursive selection_lineage(work_item_id, depth) as (
            select ${workItem.id}, 0
            union all
            select ${workItemHierarchy.parentWorkItemId}, selection_lineage.depth + 1
            from ${workItemHierarchy}
            inner join selection_lineage
              on ${workItemHierarchy.childWorkItemId} = selection_lineage.work_item_id
          ), selection_owner as (
            select
              ${workItemPriorityContext.schedulingInitiativeId} as scheduling_initiative_id,
              ${workItemPriorityContext.schedulingProjectId} as scheduling_project_id
            from selection_lineage
            left join ${workItemPriorityContext}
              on ${workItemPriorityContext.workItemId} = selection_lineage.work_item_id
            order by (${workItemPriorityContext.rank} is not null) desc, selection_lineage.depth
            limit 1
          )
          select 1 from selection_owner
          where ${sql.join(ownerPredicates, sql` and `)}
        )`;
  }

  const lineageTitleWhere = (
    titles: readonly string[],
    exclude: boolean,
  ): SQL | undefined => {
    if (titles.length === 0) return undefined;
    if (source === "queue") {
      const matches = sql`${workItem.id} in (
        select descendant_id from lineage
        inner join work_items ancestor on ancestor.id = lineage.ancestor_id
        where lower(ancestor.title) in (${caseInsensitiveSelectionList(titles)})
      )`;
      return exclude ? sql`not (${matches})` : matches;
    }
    const lineageExists = sql`exists (
      with recursive selection_lineage(work_item_id) as (
        select ${workItem.id}
        union all
        select ${workItemHierarchy.parentWorkItemId}
        from ${workItemHierarchy}
        inner join selection_lineage
          on ${workItemHierarchy.childWorkItemId} = selection_lineage.work_item_id
      )
      select 1
      from selection_lineage
      inner join ${workItem} as selection_lineage_work_item
        on ${selectionLineageWorkItem.id} = selection_lineage.work_item_id
      where lower(${selectionLineageWorkItem.title}) in (${caseInsensitiveSelectionList(titles)})
    )`;
    return exclude ? sql`not ${lineageExists}` : lineageExists;
  };

  return and(
    scope.parentId === undefined
      ? undefined
      : sql`exists (
          select 1 from ${workItemHierarchy}
          where ${workItemHierarchy.childWorkItemId} = ${workItem.id}
            and ${workItemHierarchy.parentWorkItemId} = ${scope.parentId}
        )`,
    ownerWhere,
    lineageTitleWhere(includeParentTitles, false),
    lineageTitleWhere(normalizedScope.excludeParentTitles ?? [], true),
  );
};

const toKnowledgeScope = (
  stored: typeof knowledgeScope.$inferSelect,
): KnowledgeScope => ({
  id: stored.id,
  kind: stored.kind,
  title: stored.title,
  canonicalUrl: stored.canonicalUrl,
  markdownUrl: stored.markdownUrl,
  sourceRevision: stored.sourceRevision,
  lifecycle: stored.lifecycle,
  archiveReason: stored.archiveReason,
  rank: stored.rank,
});

const requireLeaseId = (leaseId: string): void => {
  if (typeof leaseId !== "string" || !UUID_PATTERN.test(leaseId)) {
    throw new WorkGraphError(
      "invalid_lease_id",
      "A lease ID must be a UUID.",
    );
  }
};

const requireIdempotencyKey = (key: string): void => {
  if (typeof key !== "string" || !UUID_PATTERN.test(key)) {
    throw new WorkGraphError(
      "invalid_idempotency_key",
      "An idempotency key must be a UUID.",
    );
  }
};

const requireUuid = (
  value: string,
  code:
    | "invalid_attention_request_id"
    | "invalid_attention_resolution_id"
    | "invalid_delivery_action"
    | "invalid_evidence_observation"
    | "invalid_note_id",
  message: string,
): void => {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new WorkGraphError(code, message);
  }
};

const requireText = (
  value: string,
  code:
    | "invalid_attention_kind"
    | "invalid_attention_question"
    | "invalid_attention_resolution"
    | "invalid_delivery_action"
    | "invalid_note_content",
  message: string,
): void => {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new WorkGraphError(code, message);
  }
};

const requireCompletionEvidence = (evidence: CompletionEvidence): void => {
  for (const [name, value] of [
    ["Merge", evidence.mergeEvidence],
    ["Deployment", evidence.deploymentEvidence],
  ] as const) {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new WorkGraphError(
        "invalid_completion_evidence",
        `${name} evidence cannot be empty when releasing completed work.`,
      );
    }
  }
};

const evidenceObservationFingerprint = (
  observation: DeliveryEvidenceObservation,
): string =>
  JSON.stringify([
    observation.deliveryProvider,
    observation.deliveryExternalId,
    observation.provider,
    observation.externalId,
    observation.repository,
    observation.commitSha,
    observation.kind,
    observation.state,
    observation.name,
    observation.environment,
    observation.sourceUrl,
    observation.providerObservedAt,
    observation.ingestedAt,
    observation.correlationKind,
    observation.pullRequestRepository,
    observation.pullRequestNumber,
  ]);

const completionCandidateFingerprint = (
  evaluation: CompletionCandidateEvaluation,
): string =>
  JSON.stringify([
    evaluation.workItemId,
    evaluation.policyId,
    evaluation.policyRevision,
    evaluation.candidate,
    evaluation.reasons,
    evaluation.evidenceObservationIds,
    evaluation.evaluatedAt,
  ]);

const requireWorkerId = (workerId: string): void => {
  if (typeof workerId !== "string" || workerId.trim().length === 0) {
    throw new WorkGraphError(
      "invalid_worker_id",
      "A worker ID cannot be empty.",
    );
  }
};

const requireLeaseDuration = (leaseDurationSeconds: number): void => {
  if (
    !Number.isSafeInteger(leaseDurationSeconds) ||
    leaseDurationSeconds <= 0
  ) {
    throw new WorkGraphError(
      "invalid_lease_duration",
      "A lease duration must be a positive whole number of seconds.",
    );
  }
};

const requireLeaseEpoch = (epoch: number): void => {
  if (!Number.isSafeInteger(epoch) || epoch <= 0) {
    throw new WorkGraphError(
      "invalid_lease_epoch",
      "A lease epoch must be a positive whole number.",
    );
  }
};

const leaseNotCurrent = (leaseId: string, epoch: number): WorkGraphError =>
  new WorkGraphError(
    "lease_not_current",
    `Lease ${leaseId} at epoch ${epoch} is not current and active.`,
  );

const readDatabaseClock = async (
  transaction: DbTransaction,
): Promise<Date> => {
  const [clock] = await transaction.execute<{ currentTime: string }>(sql`
    select clock_timestamp() as "currentTime"
  `);
  if (!clock) {
    throw new Error("Reading the database clock returned no row.");
  }
  return new Date(clock.currentTime);
};

const calculateLeaseExpiry = (
  acquiredAt: Date,
  leaseDurationSeconds: number,
): Date => {
  const expiresAt = new Date(
    acquiredAt.getTime() + leaseDurationSeconds * 1_000,
  );
  if (Number.isNaN(expiresAt.getTime())) {
    throw new WorkGraphError(
      "invalid_lease_duration",
      "The lease duration exceeds the supported timestamp range.",
    );
  }
  return expiresAt;
};

const validateDecompositionChild = (
  child: DecompositionChildInput,
  state: DecompositionValidationState,
): RankedWorkItem => {
  const normalized = createWorkGraph({
    workItems: [
      {
        id: child.id,
        title: child.title,
      },
    ],
  }).workItems[0]!;
  if (
    !Number.isSafeInteger(child.rank) ||
    child.rank <= 0 ||
    child.rank > 2_147_483_647
  ) {
    throw new WorkGraphError(
      "invalid_child_rank",
      `Child work item ${child.id} must have a positive whole-number rank.`,
    );
  }
  if (state.childIds.has(child.id)) {
    throw new WorkGraphError(
      "duplicate_work_item",
      `Work item ${child.id} already exists.`,
    );
  }
  if (state.childRanks.has(child.rank)) {
    throw new WorkGraphError(
      "invalid_child_rank",
      `Child rank ${child.rank} is used more than once beneath work item ${state.parentWorkItemId}.`,
    );
  }
  state.childIds.add(child.id);
  state.childRanks.add(child.rank);
  return {
    workItem: {
      ...normalized,
      parentId: state.parentWorkItemId,
      rank: child.rank,
    },
    rank: child.rank,
  };
};

const validateDecompositionClaim = (
  claim: DecompositionChildClaimInput | undefined,
  childIds: ReadonlySet<string>,
): void => {
  if (claim === undefined) return;
  requireIdentifier(claim.workItemId, "invalid_work_item_id");
  requireLeaseId(claim.leaseId);
  requireLeaseDuration(claim.leaseDurationSeconds);
  if (!childIds.has(claim.workItemId)) {
    throw new WorkGraphError(
      "invalid_decomposition",
      `Claimed work item ${claim.workItemId} must be one of the new children.`,
    );
  }
};

const validateDecomposition = (
  input: DecomposeClaimedWorkItemInput,
  options: IdempotentMutationOptions,
): ValidatedDecomposition => {
  requireLeaseId(input.leaseId);
  requireLeaseEpoch(input.epoch);
  requireIdentifier(input.workItemId, "invalid_work_item_id");
  if (input.children.length === 0) {
    throw new WorkGraphError(
      "invalid_decomposition",
      `Work item ${input.workItemId} cannot be decomposed without children.`,
    );
  }
  if (options.idempotencyKey !== undefined) {
    requireIdempotencyKey(options.idempotencyKey);
  }

  const state: DecompositionValidationState = {
    childIds: new Set<string>(),
    childRanks: new Set<number>(),
    parentWorkItemId: input.workItemId,
  };
  const children = input.children
    .map((child) => validateDecompositionChild(child, state))
    .sort((left, right) => left.rank - right.rank);

  const dependencies = [...(input.dependencies ?? [])];
  for (const dependency of dependencies) {
    requireIdentifier(
      dependency.dependentWorkItemId,
      "invalid_work_item_id",
    );
    requireIdentifier(dependency.blockerWorkItemId, "invalid_work_item_id");
  }
  validateDecompositionClaim(input.claim, state.childIds);

  return {
    children,
    dependencies,
    fingerprint: JSON.stringify([
      input.leaseId,
      input.epoch,
      input.workItemId,
      children.map(({ workItem: child, rank }) => [
        child.id,
        child.title,
        rank,
      ]),
      dependencies.map((dependency) => [
        dependency.dependentWorkItemId,
        dependency.blockerWorkItemId,
      ]),
      input.claim
        ? [
            input.claim.workItemId,
            input.claim.leaseId,
            input.claim.leaseDurationSeconds,
          ]
        : null,
    ]),
  };
};

const throwDecompositionDatabaseError = (
  error: unknown,
  input: DecomposeClaimedWorkItemInput,
): never => {
  if (error instanceof WorkGraphError) throw error;

  const databaseError = getDatabaseError(error);
  switch (`${databaseError?.code}:${databaseError?.constraint_name}`) {
    case "23505:leases_pkey":
      throw new WorkGraphError(
        "duplicate_lease_id",
        `Lease ${input.claim?.leaseId ?? input.leaseId} already exists.`,
      );
    case "23505:work_item_hierarchy_parent_rank_uidx":
      throw new WorkGraphError(
        "invalid_child_rank",
        `A child rank is already in use beneath work item ${input.workItemId}.`,
      );
    case "23505:work_item_dependencies_pk":
      throw new WorkGraphError(
        "dependency_already_exists",
        "A decomposition dependency already exists.",
      );
    case "23514:work_item_dependencies_not_self_check":
      throw new WorkGraphError(
        "self_dependency",
        "A work item cannot depend on itself.",
      );
  }
  if (databaseError?.code === "23505") {
    throw new WorkGraphError(
      "duplicate_work_item",
      "A decomposition child already exists.",
    );
  }
  throw error;
};

const workItemNotFound = (workItemId: string): WorkGraphError =>
  new WorkGraphError(
    "work_item_not_found",
    `Work item ${workItemId} does not exist.`,
  );

const translateForeignKeyError = (
  error: unknown,
  workItemId: string,
): never => {
  if (getDatabaseError(error)?.code === "23503") {
    throw workItemNotFound(workItemId);
  }
  throw error;
};

export class WorkGraphRepository {
  constructor(private readonly connection: Db | DbTransaction | (() => Db)) {}

  private get db(): Db | DbTransaction {
    return typeof this.connection === "function" ? this.connection() : this.connection;
  }

  async listKnowledgeScopes(
    input: ListKnowledgeScopesInput = {},
  ): Promise<readonly KnowledgeScope[]> {
    const query = this.db
      .select()
      .from(knowledgeScope)
      .where(
        and(
          input.kind === undefined
            ? undefined
            : eq(knowledgeScope.kind, input.kind),
          input.includeArchived === true
            ? undefined
            : eq(knowledgeScope.lifecycle, "active"),
          input.cursor === undefined
            ? undefined
            : gt(knowledgeScope.id, input.cursor),
        ),
      )
      .orderBy(knowledgeScope.id);
    const rows =
      input.limit === undefined ? await query : await query.limit(input.limit);
    return rows.map(toKnowledgeScope);
  }

  async getKnowledgeScope(id: string): Promise<KnowledgeScope> {
    requireKnowledgeScopeId(id);
    const [stored] = await this.db
      .select()
      .from(knowledgeScope)
      .where(eq(knowledgeScope.id, id))
      .limit(1);
    if (!stored) throw knowledgeScopeNotFound(id);
    return toKnowledgeScope(stored);
  }

  async putKnowledgeScope(
    input: KnowledgeScopeInput,
    options: IdempotentMutationOptions = {},
  ): Promise<KnowledgeScope> {
    const normalized = createKnowledgeScope(input);
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    return this.db.transaction((transaction) =>
      this.putKnowledgeScopeInTransaction(
        transaction,
        normalized,
        options.idempotencyKey,
      ),
    );
  }

  private async replayKnowledgeScopePut(
    transaction: DbTransaction,
    normalized: KnowledgeScope,
    idempotencyKeyValue: string | undefined,
  ): Promise<KnowledgeScope | null> {
    if (idempotencyKeyValue === undefined) return null;
    const replayed = await this.beginIdempotentMutation(
      transaction,
      idempotencyKeyValue,
      "put-knowledge-scope",
      JSON.stringify(normalized),
    );
    return replayed
      ? this.requireStoredKnowledgeScope(transaction, normalized.id)
      : null;
  }

  private async putKnowledgeScopeInTransaction(
    transaction: DbTransaction,
    normalized: KnowledgeScope,
    idempotencyKeyValue: string | undefined,
  ): Promise<KnowledgeScope> {
    await this.lockEventSequence(transaction);
    const replayed = await this.replayKnowledgeScopePut(
      transaction,
      normalized,
      idempotencyKeyValue,
    );
    if (replayed) return replayed;

    await this.lockGraphMutation(transaction);
    const [existing] = await transaction
      .select({
        kind: knowledgeScope.kind,
        lifecycle: knowledgeScope.lifecycle,
        archiveReason: knowledgeScope.archiveReason,
        rank: knowledgeScope.rank,
      })
      .from(knowledgeScope)
      .where(eq(knowledgeScope.id, normalized.id))
      .limit(1);
    if (existing && existing.kind !== normalized.kind) {
      throw new WorkGraphError(
        "invalid_knowledge_scope_kind",
        `Knowledge scope ${normalized.id} cannot change kind after creation.`,
      );
    }

    const [stored] = await transaction
      .insert(knowledgeScope)
      .values({
        ...normalized,
        lifecycle: existing?.lifecycle ?? "active",
        archiveReason: existing?.archiveReason ?? null,
        rank: existing?.rank ?? null,
      })
      .onConflictDoUpdate({
        target: knowledgeScope.id,
        set: {
          kind: normalized.kind,
          title: normalized.title,
          canonicalUrl: normalized.canonicalUrl,
          markdownUrl: normalized.markdownUrl,
          sourceRevision: normalized.sourceRevision,
          lifecycle: existing?.lifecycle ?? "active",
          archiveReason: existing?.archiveReason ?? null,
          rank: existing?.rank ?? null,
        },
      })
      .returning();
    if (!stored) throw new Error("Knowledge scope upsert returned no row.");
    if (!existing) {
      await this.placeKnowledgeScopeAtMedian(
        transaction,
        normalized.id,
        normalized.kind,
      );
    }
    const result = await this.requireStoredKnowledgeScope(
      transaction,
      normalized.id,
    );
    await this.appendEvent(transaction, {
      type: "knowledge_scope.put",
      data: {
        id: normalized.id,
        kind: normalized.kind,
        title: normalized.title,
        canonicalUrl: normalized.canonicalUrl,
        markdownUrl: normalized.markdownUrl,
        sourceRevision: normalized.sourceRevision,
        lifecycle: result.lifecycle,
        rank: result.rank,
      },
    });
    return result;
  }

  async archiveKnowledgeScope(
    id: string,
    input: ArchiveKnowledgeScopeInput,
    options: IdempotentMutationOptions = {},
  ): Promise<KnowledgeScope> {
    requireKnowledgeScopeId(id);
    const reason = normalizeKnowledgeScopeArchiveReason(input.reason);
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "archive-knowledge-scope",
          JSON.stringify([id, reason]),
        );
        if (replayed) return this.requireStoredKnowledgeScope(transaction, id);
      }

      await this.lockGraphMutation(transaction);
      const target = await this.requireStoredKnowledgeScope(transaction, id);
      if (target.lifecycle !== "active") {
        throw new WorkGraphError(
          "invalid_knowledge_scope_lifecycle",
          `Knowledge scope ${id} is already archived.`,
        );
      }
      const [openWork] = await transaction
        .select({ id: workItem.id })
        .from(workItemPriorityContext)
        .innerJoin(
          workItem,
          eq(workItem.id, workItemPriorityContext.workItemId),
        )
        .where(
          and(
            eq(workItem.lifecycle, "open"),
            or(
              eq(workItemPriorityContext.schedulingInitiativeId, id),
              eq(workItemPriorityContext.schedulingProjectId, id),
            ),
          ),
        )
        .limit(1);
      if (openWork) {
        throw new WorkGraphError(
          "knowledge_scope_has_open_work",
          `Knowledge scope ${id} still schedules open work item ${openWork.id}.`,
        );
      }

      await transaction
        .update(knowledgeScope)
        .set({ lifecycle: "archived", archiveReason: reason, rank: null })
        .where(eq(knowledgeScope.id, id));
      const remaining = await transaction
        .select({ id: knowledgeScope.id, rank: knowledgeScope.rank })
        .from(knowledgeScope)
        .where(
          and(
            eq(knowledgeScope.kind, target.kind),
            eq(knowledgeScope.lifecycle, "active"),
          ),
        );
      remaining.sort(compareStoredRanks);
      await this.writeKnowledgeScopeRanks(
        transaction,
        remaining.map(({ id: remainingId }) => remainingId),
      );
      await this.appendEvent(transaction, {
        type: "knowledge_scope.archived",
        data: { id, kind: target.kind, reason },
      });
      return this.requireStoredKnowledgeScope(transaction, id);
    });
  }

  async restoreKnowledgeScope(
    id: string,
    options: IdempotentMutationOptions = {},
  ): Promise<KnowledgeScope> {
    requireKnowledgeScopeId(id);
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "restore-knowledge-scope",
          id,
        );
        if (replayed) return this.requireStoredKnowledgeScope(transaction, id);
      }

      await this.lockGraphMutation(transaction);
      const target = await this.requireStoredKnowledgeScope(transaction, id);
      if (target.lifecycle !== "archived") {
        throw new WorkGraphError(
          "invalid_knowledge_scope_lifecycle",
          `Knowledge scope ${id} is already active.`,
        );
      }
      await transaction
        .update(knowledgeScope)
        .set({ lifecycle: "active", archiveReason: null })
        .where(eq(knowledgeScope.id, id));
      await this.placeKnowledgeScopeAtMedian(transaction, id, target.kind);
      const restored = await this.requireStoredKnowledgeScope(transaction, id);
      await this.appendEvent(transaction, {
        type: "knowledge_scope.restored",
        data: { id, kind: target.kind, rank: restored.rank },
      });
      return restored;
    });
  }

  async moveKnowledgeScopePriority(
    id: string,
    input: PriorityMoveInput,
    options: IdempotentMutationOptions = {},
  ): Promise<KnowledgeScope> {
    requireKnowledgeScopeId(id);
    if (input.higherThanId !== undefined) {
      requireKnowledgeScopeId(input.higherThanId);
    }
    if (input.lowerThanId !== undefined) {
      requireKnowledgeScopeId(input.lowerThanId);
    }
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "move-knowledge-scope-priority",
          JSON.stringify([id, input.higherThanId, input.lowerThanId]),
        );
        if (replayed) return this.requireStoredKnowledgeScope(transaction, id);
      }

      await this.lockGraphMutation(transaction);
      const target = await this.requireStoredKnowledgeScope(transaction, id);
      if (target.lifecycle !== "active") {
        throw new WorkGraphError(
          "invalid_knowledge_scope_lifecycle",
          `Archived knowledge scope ${id} cannot be ranked.`,
        );
      }
      const rows = await transaction
        .select({ id: knowledgeScope.id, rank: knowledgeScope.rank })
        .from(knowledgeScope)
        .where(
          and(
            eq(knowledgeScope.kind, target.kind),
            eq(knowledgeScope.lifecycle, "active"),
          ),
        );
      rows.sort(compareStoredRanks);
      const orderedIds = rows
        .map(({ id: candidateId }) => candidateId)
        .filter((candidateId) => candidateId !== id);
      const index = this.insertionIndex(orderedIds, input);
      orderedIds.splice(index, 0, id);
      await this.writeKnowledgeScopeRanks(transaction, orderedIds);
      const moved = await this.requireStoredKnowledgeScope(transaction, id);
      await this.appendEvent(transaction, {
        type: "knowledge_scope.priority_moved",
        data: {
          id,
          higherThanId: input.higherThanId ?? null,
          lowerThanId: input.lowerThanId ?? null,
          rank: moved.rank,
        },
      });
      return moved;
    });
  }

  async listKnowledgeScopeRelationships(
    input: ListKnowledgeScopeRelationshipsInput = {},
  ): Promise<
    readonly KnowledgeScopeRelationship[]
  > {
    const query = this.db
      .select({
        parentKnowledgeScopeId:
          knowledgeScopeRelationship.parentKnowledgeScopeId,
        childKnowledgeScopeId:
          knowledgeScopeRelationship.childKnowledgeScopeId,
      })
      .from(knowledgeScopeRelationship)
      .innerJoin(
        parentKnowledgeScope,
        eq(
          parentKnowledgeScope.id,
          knowledgeScopeRelationship.parentKnowledgeScopeId,
        ),
      )
      .innerJoin(
        childKnowledgeScope,
        eq(
          childKnowledgeScope.id,
          knowledgeScopeRelationship.childKnowledgeScopeId,
        ),
      )
      .where(
        and(
          input.includeArchived === true
            ? undefined
            : and(
                eq(parentKnowledgeScope.lifecycle, "active"),
                eq(childKnowledgeScope.lifecycle, "active"),
              ),
          input.cursor === undefined
            ? undefined
            : or(
                gt(
                  knowledgeScopeRelationship.parentKnowledgeScopeId,
                  input.cursor.parentKnowledgeScopeId,
                ),
                and(
                  eq(
                    knowledgeScopeRelationship.parentKnowledgeScopeId,
                    input.cursor.parentKnowledgeScopeId,
                  ),
                  gt(
                    knowledgeScopeRelationship.childKnowledgeScopeId,
                    input.cursor.childKnowledgeScopeId,
                  ),
                ),
              ),
        ),
      )
      .orderBy(
        knowledgeScopeRelationship.parentKnowledgeScopeId,
        knowledgeScopeRelationship.childKnowledgeScopeId,
      );
    return input.limit === undefined ? query : query.limit(input.limit);
  }

  async addKnowledgeScopeRelationship(
    relationship: KnowledgeScopeRelationship,
    options: IdempotentMutationOptions = {},
  ): Promise<void> {
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    await this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "add-knowledge-scope-relationship",
          JSON.stringify(relationship),
        );
        if (replayed) return;
      }

      await this.lockGraphMutation(transaction);
      await this.requireActiveKnowledgeScope(
        transaction,
        relationship.parentKnowledgeScopeId,
      );
      await this.requireActiveKnowledgeScope(
        transaction,
        relationship.childKnowledgeScopeId,
      );
      const graph = await this.loadKnowledgeScopeGraph(transaction);
      validateKnowledgeScopeRelationships(graph.ids, [
        ...graph.relationships,
        relationship,
      ]);
      await transaction.insert(knowledgeScopeRelationship).values(relationship);
      await this.appendEvent(transaction, {
        type: "knowledge_scope_relationship.added",
        data: {
          parentKnowledgeScopeId: relationship.parentKnowledgeScopeId,
          childKnowledgeScopeId: relationship.childKnowledgeScopeId,
        },
      });
    });
  }

  async removeKnowledgeScopeRelationship(
    relationship: KnowledgeScopeRelationship,
    options: IdempotentMutationOptions = {},
  ): Promise<void> {
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    await this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "remove-knowledge-scope-relationship",
          JSON.stringify(relationship),
        );
        if (replayed) return;
      }

      await this.lockGraphMutation(transaction);
      const [scheduledWork] = await transaction
        .select({ workItemId: workItemPriorityContext.workItemId })
        .from(workItemPriorityContext)
        .where(
          and(
            eq(
              workItemPriorityContext.schedulingInitiativeId,
              relationship.parentKnowledgeScopeId,
            ),
            eq(
              workItemPriorityContext.schedulingProjectId,
              relationship.childKnowledgeScopeId,
            ),
          ),
        )
        .limit(1);
      if (scheduledWork) {
        throw new WorkGraphError(
          "invalid_scheduling_scope",
          `Knowledge scope relationship ${relationship.parentKnowledgeScopeId} -> ${relationship.childKnowledgeScopeId} schedules work item ${scheduledWork.workItemId} and cannot be removed.`,
        );
      }
      const removed = await transaction
        .delete(knowledgeScopeRelationship)
        .where(
          and(
            eq(
              knowledgeScopeRelationship.parentKnowledgeScopeId,
              relationship.parentKnowledgeScopeId,
            ),
            eq(
              knowledgeScopeRelationship.childKnowledgeScopeId,
              relationship.childKnowledgeScopeId,
            ),
          ),
        )
        .returning({
          parentKnowledgeScopeId:
            knowledgeScopeRelationship.parentKnowledgeScopeId,
        });
      if (removed.length === 0) {
        throw new WorkGraphError(
          "knowledge_scope_relationship_not_found",
          `Knowledge scope relationship ${relationship.parentKnowledgeScopeId} -> ${relationship.childKnowledgeScopeId} does not exist.`,
        );
      }
      await this.appendEvent(transaction, {
        type: "knowledge_scope_relationship.removed",
        data: {
          parentKnowledgeScopeId: relationship.parentKnowledgeScopeId,
          childKnowledgeScopeId: relationship.childKnowledgeScopeId,
        },
      });
    });
  }

  async load(): Promise<WorkGraph> {
    return this.db.transaction(
      (transaction) => this.loadGraph(transaction),
      {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      },
    );
  }

  async projectCriticalPath(
    input: ProjectCriticalPathInput = {},
  ): Promise<CriticalPathProjection> {
    for (const { id } of selectionScopeIds(input)) {
      requireKnowledgeScopeId(id);
    }
    if (input.rootWorkItemId !== undefined) {
      requireIdentifier(input.rootWorkItemId, "invalid_work_item_id");
    }
    if (
      input.rootWorkItemId !== undefined &&
      hasSelectionFilters(input)
    ) {
      throw new WorkGraphError(
        "invalid_critical_path_scope",
        "A root work item cannot be combined with scope filters.",
      );
    }

    return this.db.transaction(
      async (transaction) => {
        const graph = await this.loadSchedulingGraph(transaction);
        const scopes = await this.loadKnowledgeScopes(transaction);
        await this.requireSelectionScopes(
          transaction,
          input,
          "invalid_critical_path_scope",
        );
        if (
          input.rootWorkItemId !== undefined &&
          !graph.workItems.some(({ id }) => id === input.rootWorkItemId)
        ) {
          throw workItemNotFound(input.rootWorkItemId);
        }

        const currentLeases = await transaction
          .select()
          .from(lease)
          .where(isNull(lease.endedAt));
        const unresolvedBlockingAttention = await transaction
          .select({ workItemId: attentionRequest.workItemId })
          .from(attentionRequest)
          .leftJoin(
            attentionResolution,
            eq(
              attentionResolution.attentionRequestId,
              attentionRequest.id,
            ),
          )
          .where(
            and(
              eq(attentionRequest.blocking, true),
              isNull(attentionResolution.id),
            ),
          );
        const now = await readDatabaseClock(transaction);
        const leasesByWorkItemId = new Map(
          currentLeases.map((storedLease) => [
            storedLease.workItemId,
            storedLease,
          ]),
        );
        const workItemIdsNeedingAttention = new Set(
          unresolvedBlockingAttention.map(({ workItemId }) => workItemId),
        );
        const operationalStateByWorkItemId = Object.fromEntries(
          graph.workItems.map(({ id }) => {
            const currentLease = leasesByWorkItemId.get(id);
            return [
              id,
              {
                currentLease: currentLease
                  ? { expiresAt: currentLease.expiresAt.getTime() }
                  : null,
                hasUnresolvedBlockingAttention:
                  workItemIdsNeedingAttention.has(id),
              },
            ];
          }),
        );

        const targetWorkItemIds =
          input.rootWorkItemId === undefined
            ? (
                await transaction
                  .select({ id: workItem.id })
                  .from(workItem)
                  .leftJoin(
                    workItemHierarchy,
                    eq(workItemHierarchy.childWorkItemId, workItem.id),
                  )
                  .where(
                    and(
                      eq(workItem.lifecycle, "open"),
                      isNull(workItemHierarchy.parentWorkItemId),
                      workItemSelectionWhere(input),
                    ),
                  )
              ).map(({ id }) => id)
            : [input.rootWorkItemId];

        return projectDomainCriticalPath(graph, {
          now: now.getTime(),
          maxBlockingPaths: MAX_CRITICAL_PATH_BLOCKING_PATHS,
          maxBlockingPathLength: MAX_CRITICAL_PATH_NODES,
          knowledgeScopes: scopes,
          operationalStateByWorkItemId,
          targetWorkItemIds,
        });
      },
      {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      },
    );
  }

  async listWorkItems(
    input: ListWorkItemsInput = {},
  ): Promise<readonly WorkItemReadModel[]> {
    return this.db.transaction(
      async (transaction) => {
        for (const { id } of selectionScopeIds(input)) {
          requireKnowledgeScopeId(id);
        }
        await this.requireSelectionScopes(
          transaction,
          input,
          "invalid_scheduling_scope",
        );
        const graph = await this.loadSchedulingGraph(transaction);
        const scopes = await this.loadKnowledgeScopes(transaction);
        const currentLeases = await transaction
          .select()
          .from(lease)
          .where(isNull(lease.endedAt));
        const unresolvedBlockingAttention = await transaction
          .select({ workItemId: attentionRequest.workItemId })
          .from(attentionRequest)
          .leftJoin(
            attentionResolution,
            eq(
              attentionResolution.attentionRequestId,
              attentionRequest.id,
            ),
          )
          .where(
            and(
              eq(attentionRequest.blocking, true),
              isNull(attentionResolution.id),
            ),
          );
        const now = await readDatabaseClock(transaction);
        const leasesByWorkItemId = new Map(
          currentLeases.map((storedLease) => [
            storedLease.workItemId,
            storedLease,
          ]),
        );
        const workItemIdsNeedingAttention = new Set(
          unresolvedBlockingAttention.map(({ workItemId }) => workItemId),
        );
        const priorities = projectWorkItemPriorities(graph, scopes);
        const selectedIds = new Set(
          (
            await transaction
              .select({ id: workItem.id })
              .from(workItem)
              .where(workItemSelectionWhere(input))
          ).map(({ id }) => id),
        );

        return orderWorkItemsByPriority(graph, scopes)
          .filter((item) => selectedIds.has(item.id))
          .map((item) => {
            const currentLease = leasesByWorkItemId.get(item.id) ?? null;
            return {
              ...item,
              stage: projectWorkItemStage(graph, item.id, {
                currentLease: currentLease
                  ? { expiresAt: currentLease.expiresAt.getTime() }
                  : null,
                now: now.getTime(),
                hasUnresolvedBlockingAttention:
                  workItemIdsNeedingAttention.has(item.id),
              }),
              currentLease,
              priority: priorities.get(item.id)!,
            };
          });
      },
      {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      },
    );
  }

  async listWorkItemPage(
    input: ListWorkItemPageInput,
  ): Promise<readonly WorkItemReadModel[]> {
    if (!Number.isSafeInteger(input.limit) || input.limit <= 0) {
      throw new Error("A work-item page limit must be a positive integer.");
    }
    if (input.cursor !== undefined) {
      requireIdentifier(input.cursor, "invalid_work_item_id");
    }
    if (input.parentId !== undefined) {
      requireIdentifier(input.parentId, "invalid_parent_id");
    }
    for (const { id } of selectionScopeIds(input)) {
      requireKnowledgeScopeId(id);
    }

    return this.db.transaction(
      async (transaction) => {
        await this.requireSelectionScopes(
          transaction,
          input,
          "invalid_scheduling_scope",
        );
        // PostgreSQL overestimates the recursive graph CTE on a fresh or small
        // table and can spend more time compiling JIT code than executing the
        // bounded read. Keep the setting transaction-local for pooled clients.
        await transaction.execute(sql`set local jit = off`);
        const rows = await transaction.execute<WorkItemPageRow>(
          workItemPageQuery({
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
            limit: input.limit,
            selectionWhere: and(
              workItemSelectionWhere(input, "queue"),
              input.workItemIds && inArray(workItem.id, input.workItemIds),
            ),
            ...(input.stage === undefined ? {} : { stage: input.stage }),
          }),
        );
        return rows.map((row) => ({
          id: row.id,
          title: row.title,
          lifecycle: row.lifecycle,
          parentId: row.parentId,
          rank: row.rank,
          priorityRank: row.priorityRank,
          schedulingInitiativeId: row.schedulingInitiativeId,
          schedulingProjectId: row.schedulingProjectId,
          expedited: row.expedited,
          expediteReason: row.expediteReason,
          stage: row.stage,
          currentLease: storedLeaseFromPageRow(row),
          priority: {
            initiativeRank: row.initiativeRank,
            projectRank: row.projectRank,
            ticketRank: row.ticketRank,
            expedited: row.priorityExpedited,
            effectiveExpedited: row.effectiveExpedited,
            donatedFromWorkItemId: row.donatedFromWorkItemId,
          },
        }));
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async assertWorkItemExists(workItemId: string): Promise<void> {
    requireIdentifier(workItemId, "invalid_work_item_id");
    await this.requireWorkItemExists(this.db, workItemId);
  }

  async getWorkItem(workItemId: string): Promise<WorkItemReadModel> {
    requireIdentifier(workItemId, "invalid_work_item_id");
    return this.db.transaction(
      async (transaction) => {
        const lineageRows = await this.loadPriorityLineageRows(
          transaction,
          workItemId,
        );
        const target = lineageRows.find(
          (row) => row.candidateId === workItemId && row.depth === 0,
        );
        if (!target) throw workItemNotFound(workItemId);

        const scopes = await transaction
          .select({
            id: knowledgeScope.id,
            kind: knowledgeScope.kind,
            rank: knowledgeScope.rank,
          })
          .from(knowledgeScope);
        const ticketRanks = await this.loadTicketRanks(
          transaction,
          priorityOwnerIdsFromRows(lineageRows),
        );
        const currentLease = await this.findCurrentLease(
          transaction,
          workItemId,
        );
        const readiness = await this.loadReadinessFacts(
          transaction,
          workItemId,
          lineageRows
            .filter((row) => row.candidateId === workItemId)
            .map(({ id }) => id),
        );
        const candidates = priorityCandidatesFromRows(
          lineageRows,
          scopes,
          ticketRanks,
        );

        return {
          id: target.id,
          title: target.title,
          lifecycle: target.lifecycle,
          parentId: target.parentId,
          rank: target.rank,
          priorityRank: target.priorityRank,
          schedulingInitiativeId: target.schedulingInitiativeId,
          schedulingProjectId: target.schedulingProjectId,
          expedited: target.expedited,
          expediteReason: target.expediteReason,
          currentLease,
          stage: projectWorkItemStageFromFacts({
            lifecycle: target.lifecycle,
            currentLease: currentLease
              ? { expiresAt: currentLease.expiresAt.getTime() }
              : null,
            now: new Date(readiness.currentTime).getTime(),
            hasUnfinishedDirectChildren:
              readiness.hasUnfinishedDirectChildren,
            hasUnsatisfiedDependencies:
              readiness.hasUnsatisfiedDependencies,
            hasUnresolvedBlockingAttention:
              readiness.hasUnresolvedBlockingAttention,
          }),
          priority: projectWorkItemPriorityFromCandidates(
            workItemId,
            candidates,
          ),
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async resolveWorkItemContext(
    workItemId: string,
  ): Promise<readonly ResolvedWorkItemContext[]> {
    requireIdentifier(workItemId, "invalid_work_item_id");
    return this.db.transaction(
      async (transaction) => {
        const graph = await this.loadGraph(transaction, workItemId);
        return resolveDomainWorkItemContext(
          graph,
          workItemId,
          await this.loadKnowledgeScopes(transaction),
        );
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async putWorkItemContext(
    input: WorkItemContext,
    options: IdempotentMutationOptions = {},
  ): Promise<WorkItemContext> {
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }
    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      const item = await this.requireGraphWorkItem(transaction, input.workItemId);
      const [normalized] = normalizeAndValidateContextRecords(
        {
          contexts: [input],
          architectureDecisions: [],
          references: [],
          pullRequests: [],
          workItemPullRequests: [],
        },
        new Map([[item.id, item]]),
      ).contexts;
      if (!normalized) throw new Error("Context validation returned no record.");
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "put-work-item-context",
          JSON.stringify(normalized),
        );
        if (replayed) {
          const [stored] = await transaction
            .select({
              workItemId: workItemContext.workItemId,
              kind: workItemContext.kind,
              content: workItemContext.content,
            })
            .from(workItemContext)
            .where(
              and(
                eq(workItemContext.workItemId, normalized.workItemId),
                eq(workItemContext.kind, normalized.kind),
              ),
            )
            .limit(1);
          if (!stored) throw workItemNotFound(normalized.workItemId);
          return stored;
        }
      }
      const [stored] = await transaction
        .insert(workItemContext)
        .values(normalized)
        .onConflictDoUpdate({
          target: [workItemContext.workItemId, workItemContext.kind],
          set: { content: normalized.content },
        })
        .returning({
          workItemId: workItemContext.workItemId,
          kind: workItemContext.kind,
          content: workItemContext.content,
        });
      if (!stored) throw new Error("Context upsert returned no row.");
      await this.appendEvent(transaction, {
        type: "context.put",
        workItemId: stored.workItemId,
        data: { kind: stored.kind, content: stored.content },
      });
      return stored;
    });
  }

  async putWorkItemArchitectureDecision(
    input: WorkItemArchitectureDecision,
    options: IdempotentMutationOptions = {},
  ): Promise<WorkItemArchitectureDecision> {
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }
    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      const item = await this.requireGraphWorkItem(transaction, input.workItemId);
      const [normalized] = normalizeAndValidateContextRecords(
        {
          contexts: [],
          architectureDecisions: [input],
          references: [],
          pullRequests: [],
          workItemPullRequests: [],
        },
        new Map([[item.id, item]]),
      ).architectureDecisions;
      if (!normalized) throw new Error("ADR validation returned no record.");
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "put-work-item-architecture-decision",
          JSON.stringify(normalized),
        );
        if (replayed) {
          const [stored] = await transaction
            .select({
              workItemId: workItemArchitectureDecision.workItemId,
              title: workItemArchitectureDecision.title,
              url: workItemArchitectureDecision.url,
              role: workItemArchitectureDecision.role,
            })
            .from(workItemArchitectureDecision)
            .where(
              and(
                eq(
                  workItemArchitectureDecision.workItemId,
                  normalized.workItemId,
                ),
                eq(workItemArchitectureDecision.url, normalized.url),
              ),
            )
            .limit(1);
          if (!stored) throw workItemNotFound(normalized.workItemId);
          return stored;
        }
      }
      const [stored] = await transaction
        .insert(workItemArchitectureDecision)
        .values(normalized)
        .onConflictDoUpdate({
          target: [
            workItemArchitectureDecision.workItemId,
            workItemArchitectureDecision.url,
          ],
          set: { title: normalized.title, role: normalized.role },
        })
        .returning({
          workItemId: workItemArchitectureDecision.workItemId,
          title: workItemArchitectureDecision.title,
          url: workItemArchitectureDecision.url,
          role: workItemArchitectureDecision.role,
        });
      if (!stored) throw new Error("ADR upsert returned no row.");
      await this.appendEvent(transaction, {
        type: "context.put",
        workItemId: stored.workItemId,
        data: {
          kind: "architecture_decision",
          title: stored.title,
          url: stored.url,
          role: stored.role,
        },
      });
      return stored;
    });
  }

  async removeWorkItemArchitectureDecision(
    input: WorkItemArchitectureDecisionIdentity,
    options: IdempotentMutationOptions = {},
  ): Promise<WorkItemArchitectureDecisionIdentity> {
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }
    const normalized = {
      ...input,
      url: normalizeArchitectureDecisionUrl(input.url),
    };
    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "remove-work-item-architecture-decision",
          JSON.stringify(normalized),
        );
        if (replayed) return normalized;
      }
      await this.requireGraphWorkItem(transaction, normalized.workItemId);
      const [removed] = await transaction
        .delete(workItemArchitectureDecision)
        .where(
          and(
            eq(
              workItemArchitectureDecision.workItemId,
              normalized.workItemId,
            ),
            eq(workItemArchitectureDecision.url, normalized.url),
          ),
        )
        .returning({
          workItemId: workItemArchitectureDecision.workItemId,
          url: workItemArchitectureDecision.url,
        });
      if (!removed) {
        throw new WorkGraphError(
          "architecture_decision_not_found",
          `Work item ${normalized.workItemId} does not link architecture decision ${normalized.url}.`,
        );
      }
      await this.appendEvent(transaction, {
        type: "context.removed",
        workItemId: removed.workItemId,
        data: { kind: "architecture_decision", url: removed.url },
      });
      return removed;
    });
  }

  async putWorkItemReference(
    input: WorkItemReference,
    options: IdempotentMutationOptions = {},
  ): Promise<WorkItemReference> {
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }
    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      const item = await this.requireGraphWorkItem(transaction, input.workItemId);
      const [normalized] = normalizeAndValidateContextRecords(
        {
          contexts: [],
          architectureDecisions: [],
          references: [input],
          pullRequests: [],
          workItemPullRequests: [],
        },
        new Map([[item.id, item]]),
      ).references;
      if (!normalized) throw new Error("Reference validation returned no record.");
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "put-work-item-reference",
          JSON.stringify(normalized),
        );
        if (replayed) {
          const [stored] = await transaction
            .select({
              workItemId: workItemReference.workItemId,
              title: workItemReference.title,
              url: workItemReference.url,
            })
            .from(workItemReference)
            .where(
              and(
                eq(workItemReference.workItemId, normalized.workItemId),
                eq(workItemReference.url, normalized.url),
              ),
            )
            .limit(1);
          if (!stored) throw workItemNotFound(normalized.workItemId);
          return stored;
        }
      }
      const [stored] = await transaction
        .insert(workItemReference)
        .values(normalized)
        .onConflictDoUpdate({
          target: [workItemReference.workItemId, workItemReference.url],
          set: { title: normalized.title },
        })
        .returning({
          workItemId: workItemReference.workItemId,
          title: workItemReference.title,
          url: workItemReference.url,
        });
      if (!stored) throw new Error("Reference upsert returned no row.");
      await this.appendEvent(transaction, {
        type: "reference.put",
        workItemId: stored.workItemId,
        data: { title: stored.title, url: stored.url },
      });
      return stored;
    });
  }

  async refreshPullRequest(
    input: PullRequestSnapshot,
    options: IdempotentMutationOptions = {},
  ): Promise<PullRequestSnapshot> {
    const [normalized] = createWorkGraph({
      pullRequests: [input],
    }).pullRequests;
    if (!normalized) {
      throw new Error("Pull request validation returned no snapshot.");
    }
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    return this.db.transaction((transaction) =>
      this.refreshPullRequestInTransaction(transaction, normalized, options),
    );
  }

  private async refreshPullRequestInTransaction(
    transaction: DbTransaction,
    normalized: PullRequestSnapshot,
    options: IdempotentMutationOptions,
  ): Promise<PullRequestSnapshot> {
    await this.lockEventSequence(transaction);
    if (options.idempotencyKey !== undefined) {
      const replayed = await this.beginIdempotentMutation(
        transaction,
        options.idempotencyKey,
        "refresh-pull-request",
        JSON.stringify(normalized),
      );
      if (replayed) {
        return this.requireStoredPullRequest(
          transaction,
          normalized.repository,
          normalized.number,
        );
      }
    }
    const refreshed = await this.upsertPullRequestSnapshot(
      transaction,
      normalized,
    );
    if (refreshed) {
      await this.recordPullRequestRefresh(transaction, normalized);
    }
    return this.requireStoredPullRequest(
      transaction,
      normalized.repository,
      normalized.number,
    );
  }

  private async upsertPullRequestSnapshot(
    transaction: DbTransaction,
    normalized: PullRequestSnapshot,
  ): Promise<boolean> {
    const refreshed = await transaction
      .insert(pullRequest)
      .values({
        ...normalized,
        changedPaths:
          normalized.changedPaths === undefined
            ? null
            : [...normalized.changedPaths],
        observedAt: new Date(normalized.observedAt),
      })
      .onConflictDoUpdate({
        target: [pullRequest.repository, pullRequest.number],
        set: {
          url: normalized.url,
          headSha: normalized.headSha,
          acceptedHeadSha: normalized.acceptedHeadSha,
          mergeCommitSha: normalized.mergeCommitSha,
          state: normalized.state,
          draft: normalized.draft,
          mergeability: normalized.mergeability,
          reviewDecision: normalized.reviewDecision,
          checkSummary: normalized.checkSummary,
          ...(normalized.changedPaths === undefined
            ? {}
            : { changedPaths: [...normalized.changedPaths] }),
          ...(normalized.deliveryMetadataSourceRevision === undefined
            ? {}
            : {
                deliveryMetadataSourceRevision:
                  normalized.deliveryMetadataSourceRevision,
              }),
          observedAt: new Date(normalized.observedAt),
        },
        setWhere: lte(pullRequest.observedAt, new Date(normalized.observedAt)),
      })
      .returning({ repository: pullRequest.repository });
    return refreshed.length > 0;
  }

  private async recordPullRequestRefresh(
    transaction: DbTransaction,
    normalized: PullRequestSnapshot,
  ): Promise<void> {
    await this.appendEvent(transaction, {
      type: "pull_request.refreshed",
      data: { ...normalized },
    });
    if (normalized.changedPaths === undefined) return;
    const resolutionAt = await readDatabaseClock(transaction);
    const links = await transaction
      .select({ workItemId: workItemPullRequest.workItemId })
      .from(workItemPullRequest)
      .where(
        and(
          eq(workItemPullRequest.repository, normalized.repository),
          eq(workItemPullRequest.number, normalized.number),
          eq(workItemPullRequest.role, "implementation"),
        ),
      );
    for (const link of links) {
      await this.reconcileDeliveryTargetsInTransaction(
        transaction,
        link.workItemId,
        normalized.repository,
        normalized.number,
        resolutionAt.toISOString(),
      );
    }
  }

  async putWorkItemPullRequest(
    input: WorkItemPullRequest,
    options: IdempotentMutationOptions = {},
  ): Promise<WorkItemPullRequest> {
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }
    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      const item = await this.requireGraphWorkItem(transaction, input.workItemId);
      const snapshot = await this.requireStoredPullRequest(
        transaction,
        input.repository.toLowerCase(),
        input.number,
      );
      const [normalized] = normalizeAndValidateContextRecords(
        {
          contexts: [],
          architectureDecisions: [],
          references: [],
          pullRequests: [snapshot],
          workItemPullRequests: [input],
        },
        new Map([[item.id, item]]),
      ).workItemPullRequests;
      if (!normalized) {
        throw new Error("Pull request link validation returned no record.");
      }
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "put-work-item-pull-request",
          JSON.stringify(normalized),
        );
        if (replayed) return normalized;
      }

      const linkedAt = new Date();
      const [linked] = await transaction
        .insert(workItemPullRequest)
        .values({ ...normalized, updatedAt: linkedAt })
        .onConflictDoUpdate({
          target: [
            workItemPullRequest.workItemId,
            workItemPullRequest.repository,
            workItemPullRequest.number,
          ],
          set: { role: normalized.role, updatedAt: linkedAt },
        })
        .returning({ updatedAt: workItemPullRequest.updatedAt });
      if (!linked) throw new Error("Pull request link upsert returned no row.");
      await this.appendEvent(transaction, {
        type: "pull_request.linked",
        workItemId: normalized.workItemId,
        data: {
          repository: normalized.repository,
          number: normalized.number,
          role: normalized.role,
        },
      });
      if (normalized.role === "implementation") {
        if (snapshot.changedPaths !== undefined) {
          await this.reconcileDeliveryTargetsInTransaction(
            transaction,
            normalized.workItemId,
            normalized.repository,
            normalized.number,
            linked.updatedAt.toISOString(),
          );
        }
        const scopedRepository = new WorkGraphRepository(transaction);
        await correlateWaitingDeliveries(transaction, snapshot, (observation) =>
          scopedRepository.recordEvidenceObservation(observation, { projectCurrent: false }),
        );
        const evaluatedAt = linked.updatedAt.toISOString();
        await this.evaluateCompletionCandidateAndReleaseInTransaction(
          transaction,
          {
            id: pullRequestLinkEvaluationId(
              normalized.workItemId,
              normalized.repository,
              normalized.number,
              evaluatedAt,
            ),
            workItemId: normalized.workItemId,
            evaluatedAt,
          },
        );
      }
      return normalized;
    });
  }

  async putDeliveryMetadataRevision(
    input: GeneratedDeliveryMetadataRevision,
    createdAt = new Date().toISOString(),
    options: { readonly reconcileLinkedPullRequests?: boolean } = {},
  ): Promise<GeneratedDeliveryMetadataRevision> {
    const normalized = normalizeGeneratedDeliveryMetadata(input);
    const timestamp = new Date(createdAt);
    if (!Number.isFinite(timestamp.getTime())) {
      throw new WorkGraphError(
        "invalid_delivery_metadata",
        "A delivery metadata revision needs an ISO creation timestamp.",
      );
    }
    const selection = await this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      await transaction
        .insert(deliveryMetadataRevision)
        .values({ ...normalized, createdAt: timestamp })
        .onConflictDoNothing();
      const [stored] = await transaction
        .select()
        .from(deliveryMetadataRevision)
        .where(
          and(
            eq(deliveryMetadataRevision.repository, normalized.repository),
            eq(
              deliveryMetadataRevision.sourceRevision,
              normalized.sourceRevision,
            ),
          ),
        )
        .limit(1);
      if (!stored) throw new Error("Delivery metadata upsert returned no row.");
      const replayed = normalizeGeneratedDeliveryMetadata({
        repository: stored.repository,
        sourceRevision: stored.sourceRevision,
        targets: stored.targets,
      });
      if (JSON.stringify(replayed) !== JSON.stringify(normalized)) {
        throw new WorkGraphError(
          "invalid_delivery_metadata",
          `Delivery metadata revision ${normalized.sourceRevision} is immutable.`,
        );
      }
      await transaction
        .insert(repositoryCurrentDeliveryMetadataRevision)
        .values({
          repository: normalized.repository,
          sourceRevision: normalized.sourceRevision,
          selectedAt: timestamp,
        })
        .onConflictDoUpdate({
          target: repositoryCurrentDeliveryMetadataRevision.repository,
          set: {
            sourceRevision: normalized.sourceRevision,
            selectedAt: timestamp,
          },
          setWhere: lte(
            repositoryCurrentDeliveryMetadataRevision.selectedAt,
            timestamp,
          ),
        });
      const [current] = await transaction
        .select({
          sourceRevision:
            repositoryCurrentDeliveryMetadataRevision.sourceRevision,
        })
        .from(repositoryCurrentDeliveryMetadataRevision)
        .where(
          eq(
            repositoryCurrentDeliveryMetadataRevision.repository,
            normalized.repository,
          ),
        )
        .limit(1);
      return {
        replayed,
        selected: current?.sourceRevision === normalized.sourceRevision,
      };
    });
    if (
      !selection.selected ||
      options.reconcileLinkedPullRequests === false
    ) {
      return selection.replayed;
    }

    // A catalog change can affect every open implementation PR. Commit each
    // projection independently so one global refresh does not hold a single
    // Hyperdrive transaction across the entire repository backlog.
    const links = await this.db
      .select({
        workItemId: workItemPullRequest.workItemId,
        number: workItemPullRequest.number,
      })
      .from(workItemPullRequest)
      .innerJoin(
        pullRequest,
        and(
          eq(pullRequest.repository, workItemPullRequest.repository),
          eq(pullRequest.number, workItemPullRequest.number),
        ),
      )
      .innerJoin(workItem, eq(workItem.id, workItemPullRequest.workItemId))
      .leftJoin(
        workItemPullRequestCurrentDeliveryResolution,
        and(
          eq(
            workItemPullRequestCurrentDeliveryResolution.workItemId,
            workItemPullRequest.workItemId,
          ),
          eq(
            workItemPullRequestCurrentDeliveryResolution.repository,
            workItemPullRequest.repository,
          ),
          eq(
            workItemPullRequestCurrentDeliveryResolution.number,
            workItemPullRequest.number,
          ),
        ),
      )
      .leftJoin(
        workItemPullRequestDeliveryResolution,
        eq(
          workItemPullRequestDeliveryResolution.id,
          workItemPullRequestCurrentDeliveryResolution.resolutionId,
        ),
      )
      .where(
        and(
          eq(workItemPullRequest.repository, normalized.repository),
          eq(workItemPullRequest.role, "implementation"),
          eq(workItem.lifecycle, "open"),
          isNotNull(pullRequest.changedPaths),
          or(
            isNull(workItemPullRequestCurrentDeliveryResolution.resolutionId),
            isNull(workItemPullRequestDeliveryResolution.id),
            ne(
              workItemPullRequestDeliveryResolution.metadataSourceRevision,
              normalized.sourceRevision,
            ),
          ),
        ),
      );
    const resolutionAt = await this.db.transaction(readDatabaseClock);
    for (const link of links) {
      await this.reconcileDeliveryTargetsForPullRequest(
        link.workItemId,
        normalized.repository,
        link.number,
        resolutionAt.toISOString(),
      );
    }
    return selection.replayed;
  }

  async putDeliveryTargetOverride(
    input: PutDeliveryTargetOverrideInput,
  ): Promise<void> {
    requireIdentifier(input.workItemId, "invalid_work_item_id");
    const targetIds = [...new Set(input.targetIds.map((id) => id.trim()))]
      .filter((id) => id.length > 0)
      .toSorted((left, right) => left.localeCompare(right));
    if (targetIds.length === 0 || targetIds.length !== input.targetIds.length) {
      throw new WorkGraphError(
        "delivery_override_outside_policy",
        "A delivery-target override needs unique target IDs.",
      );
    }
    const updatedAt = new Date(input.updatedAt);
    if (!Number.isFinite(updatedAt.getTime())) {
      throw new WorkGraphError(
        "delivery_override_outside_policy",
        "A delivery-target override needs an ISO timestamp.",
      );
    }
    await this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      await this.requireWorkItemExists(transaction, input.workItemId);
      const previousResolutions = await transaction
        .select({
          targets: workItemPullRequestDeliveryResolution.targets,
          failureCode: workItemPullRequestDeliveryResolution.failureCode,
        })
        .from(workItemPullRequestDeliveryResolution)
        .where(
          eq(workItemPullRequestDeliveryResolution.workItemId, input.workItemId),
        );
      const allowedTargetIds = new Set(
        previousResolutions
          .filter(({ failureCode }) => failureCode === null)
          .flatMap(({ targets }) => targets.map(({ id }) => id)),
      );
      if (
        allowedTargetIds.size > 0 &&
        targetIds.some((targetId) => !allowedTargetIds.has(targetId))
      ) {
        throw new WorkGraphError(
          "delivery_override_outside_policy",
          "A delivery-target override may only narrow targets selected by project owner policy.",
        );
      }
      await transaction
        .insert(workItemDeliveryTargetOverride)
        .values({ workItemId: input.workItemId, targetIds, updatedAt })
        .onConflictDoUpdate({
          target: workItemDeliveryTargetOverride.workItemId,
          set: { targetIds, updatedAt },
        });
      const links = await transaction
        .select({
          repository: workItemPullRequest.repository,
          number: workItemPullRequest.number,
        })
        .from(workItemPullRequest)
        .innerJoin(
          pullRequest,
          and(
            eq(pullRequest.repository, workItemPullRequest.repository),
            eq(pullRequest.number, workItemPullRequest.number),
          ),
        )
        .where(
          and(
            eq(workItemPullRequest.workItemId, input.workItemId),
            eq(workItemPullRequest.role, "implementation"),
            isNotNull(pullRequest.changedPaths),
          ),
        );
      const resolutionAt = await readDatabaseClock(transaction);
      for (const link of links) {
        await this.reconcileDeliveryTargetsInTransaction(
          transaction,
          input.workItemId,
          link.repository,
          link.number,
          resolutionAt.toISOString(),
        );
      }
    });
  }

  async reconcileDeliveryTargetsForPullRequest(
    workItemId: string,
    repository: string,
    number: number,
    resolvedAt = new Date().toISOString(),
  ): Promise<StoredDeliveryTargetResolution> {
    requireIdentifier(workItemId, "invalid_work_item_id");
    return this.db.transaction((transaction) =>
      this.reconcileDeliveryTargetsInTransaction(
        transaction,
        workItemId,
        repository.toLowerCase(),
        number,
        resolvedAt,
      ),
    );
  }

  private async reconcileDeliveryTargetsInTransaction(
    transaction: DbTransaction,
    workItemId: string,
    repository: string,
    number: number,
    resolvedAt: string,
  ): Promise<StoredDeliveryTargetResolution> {
    const timestamp = new Date(resolvedAt);
    if (!Number.isFinite(timestamp.getTime())) {
      throw new WorkGraphError(
        "invalid_delivery_metadata",
        "A delivery-target resolution needs an ISO timestamp.",
      );
    }
    const snapshot = await this.requireStoredPullRequest(
      transaction,
      repository,
      number,
    );
    const graph = createWorkGraph({
      workItems: await this.loadLineage(transaction, workItemId),
    });
    const item = graph.workItems.find(({ id }) => id === workItemId);
    if (!item) throw workItemNotFound(workItemId);
    const owner = getWorkItemSchedulingOwner(graph, item);
    const metadata = await selectCurrentDeliveryMetadataRevision(
      transaction,
      repository,
    );
    const [override] = await transaction
      .select({ targetIds: workItemDeliveryTargetOverride.targetIds })
      .from(workItemDeliveryTargetOverride)
      .where(eq(workItemDeliveryTargetOverride.workItemId, workItemId))
      .limit(1);
    const metadataSourceRevision = metadata?.sourceRevision ?? "unavailable";
    const overrideTargetIds = override?.targetIds ?? [];
    const resolutionId = deterministicUuid(
      "work-item-pull-request-delivery-resolution",
      workItemId,
      repository,
      number.toString(),
      snapshot.headSha,
      metadataSourceRevision,
      snapshot.deliveryMetadataSourceRevision ?? "",
      JSON.stringify(overrideTargetIds),
    );
    const { targets, subjects, changedPaths, failureCode } =
      resolveDeliveryTargetOutcome({
        metadata,
        snapshot,
        repository,
        schedulingProjectId: owner.schedulingProjectId,
        overrideTargetIds,
      });

    await transaction
      .insert(workItemPullRequestDeliveryResolution)
      .values({
        id: resolutionId,
        workItemId,
        repository,
        number,
        headSha: snapshot.headSha,
        metadataSourceRevision,
        changedPaths: [...changedPaths],
        targets,
        subjects: [...subjects],
        overrideTargetIds: [...overrideTargetIds],
        failureCode,
        resolvedAt: timestamp,
      })
      .onConflictDoNothing();
    const [stored] = await transaction
      .select()
      .from(workItemPullRequestDeliveryResolution)
      .where(eq(workItemPullRequestDeliveryResolution.id, resolutionId))
      .limit(1);
    if (!stored) throw new Error("Delivery-target resolution replay is missing.");
    const [selectedCurrent] = await transaction
      .insert(workItemPullRequestCurrentDeliveryResolution)
      .values({
        workItemId,
        repository,
        number,
        resolutionId,
        selectedAt: timestamp,
      })
      .onConflictDoUpdate({
        target: [
          workItemPullRequestCurrentDeliveryResolution.workItemId,
          workItemPullRequestCurrentDeliveryResolution.repository,
          workItemPullRequestCurrentDeliveryResolution.number,
        ],
        set: { resolutionId, selectedAt: timestamp },
        setWhere: lte(
          workItemPullRequestCurrentDeliveryResolution.selectedAt,
          timestamp,
        ),
      })
      .returning({
        resolutionId:
          workItemPullRequestCurrentDeliveryResolution.resolutionId,
      });
    if (selectedCurrent && stored.failureCode !== null) {
      await this.recordDeliveryResolutionAttention(transaction, {
        workItemId,
        repository,
        number,
        resolutionId,
        failureCode: stored.failureCode,
        observedMetadataSourceRevision:
          snapshot.deliveryMetadataSourceRevision ?? "unavailable",
        metadataSourceRevision: stored.metadataSourceRevision,
        timestamp,
      });
    } else if (selectedCurrent) {
      await this.resolveDeliveryResolutionAttention(transaction, {
        workItemId,
        repository,
        number,
        resolutionId,
        timestamp,
      });
    }
    await this.appendEvent(transaction, {
      type: "pull_request.delivery_targets_resolved",
      workItemId,
      occurredAt: timestamp,
      data: {
        resolutionId,
        repository,
        number,
        headSha: stored.headSha,
        metadataSourceRevision: stored.metadataSourceRevision,
        targetIds: stored.targets.map(({ id }) => id),
        subjects: stored.subjects,
        failureCode: stored.failureCode,
      },
    });
    return {
      ...stored,
      resolvedAt: stored.resolvedAt.toISOString(),
    };
  }

  private async recordDeliveryResolutionAttention(
    transaction: DbTransaction,
    input: {
      readonly workItemId: string;
      readonly repository: string;
      readonly number: number;
      readonly resolutionId: string;
      readonly failureCode: string;
      readonly observedMetadataSourceRevision: string;
      readonly metadataSourceRevision: string;
      readonly timestamp: Date;
    },
  ): Promise<void> {
    const attentionId = deterministicUuid(
      "delivery-resolution-attention",
      input.resolutionId,
    );
    const [createdAttention] = await transaction
      .insert(attentionRequest)
      .values({
        id: attentionId,
        workItemId: input.workItemId,
        requestingLeaseId: null,
        deliveryRecoveryId: null,
        deliveryResolutionId: input.resolutionId,
        kind: "delivery_target_resolution",
        question:
          "Generated delivery metadata could not resolve every changed path to an owner-approved target.",
        note: `Resolution failed closed with ${input.failureCode} for ${input.repository}#${input.number}; observed metadata revision ${input.observedMetadataSourceRevision}, current revision ${input.metadataSourceRevision}.`,
        blocking: true,
        createdAt: input.timestamp,
      })
      .onConflictDoNothing()
      .returning({ id: attentionRequest.id });
    if (!createdAttention) return;
    await this.appendEvent(transaction, {
      type: "attention.requested",
      workItemId: input.workItemId,
      occurredAt: input.timestamp,
      data: {
        attentionRequestId: createdAttention.id,
        deliveryResolutionId: input.resolutionId,
        kind: "delivery_target_resolution",
        blocking: true,
      },
    });
  }

  private async resolveDeliveryResolutionAttention(
    transaction: DbTransaction,
    input: {
      readonly workItemId: string;
      readonly repository: string;
      readonly number: number;
      readonly resolutionId: string;
      readonly timestamp: Date;
    },
  ): Promise<void> {
    const unresolved = await transaction
      .select({ id: attentionRequest.id })
      .from(attentionRequest)
      .innerJoin(
        workItemPullRequestDeliveryResolution,
        eq(
          workItemPullRequestDeliveryResolution.id,
          attentionRequest.deliveryResolutionId,
        ),
      )
      .leftJoin(
        attentionResolution,
        eq(attentionResolution.attentionRequestId, attentionRequest.id),
      )
      .where(
        and(
          eq(attentionRequest.workItemId, input.workItemId),
          eq(
            workItemPullRequestDeliveryResolution.repository,
            input.repository,
          ),
          eq(workItemPullRequestDeliveryResolution.number, input.number),
          isNull(attentionResolution.id),
        ),
      );
    for (const pending of unresolved) {
      const resolutionId = deterministicUuid(
        "delivery-resolution-attention-resolved",
        pending.id,
        input.resolutionId,
      );
      const [createdResolution] = await transaction
        .insert(attentionResolution)
        .values({
          id: resolutionId,
          attentionRequestId: pending.id,
          resolution: `Resolved by delivery target snapshot ${input.resolutionId}.`,
          createdAt: input.timestamp,
        })
        .onConflictDoNothing()
        .returning({ id: attentionResolution.id });
      if (!createdResolution) continue;
      await this.appendEvent(transaction, {
        type: "attention.resolved",
        workItemId: input.workItemId,
        occurredAt: input.timestamp,
        data: {
          attentionRequestId: pending.id,
          attentionResolutionId: createdResolution.id,
          deliveryResolutionId: input.resolutionId,
        },
      });
    }
  }

  // Receipts are immutable. A conflicting insert waits for the winner, so a
  // subsequent read sees the original digest without a separate BEGIN/COMMIT.
  async insertExternalDeliveries(inputs: readonly ExternalDelivery[]) {
    if (!inputs.length) return [];
    const rows = inputs.map((input) => {
      const item = normalizeExternalDelivery(input);
      return {
        ...item,
        receivedAt: new Date(item.receivedAt),
        ingestedAt: new Date(item.ingestedAt),
      };
    });
    return this.db.insert(externalDelivery).values(rows).onConflictDoNothing()
      .returning({ externalId: externalDelivery.externalId, payloadDigest: externalDelivery.payloadDigest });
  }

  async recordExternalDelivery(input: ExternalDelivery): Promise<ExternalDelivery> {
    const normalized = normalizeExternalDelivery(input);
    if ((await this.insertExternalDeliveries([normalized])).length) return normalized;
    const [stored] = await this.db
      .select()
      .from(externalDelivery)
      .where(
        and(
          eq(externalDelivery.provider, normalized.provider),
          eq(externalDelivery.externalId, normalized.externalId),
        ),
      )
      .limit(1);
    if (!stored) throw new Error("External delivery insert returned no row.");
    if (stored.payloadDigest !== normalized.payloadDigest) {
      throw new WorkGraphError(
        "external_delivery_reused",
        `External delivery ${normalized.provider}/${normalized.externalId} was replayed with a different payload.`,
      );
    }
    return {
      ...stored,
      receivedAt: stored.receivedAt.toISOString(),
      ingestedAt: stored.ingestedAt.toISOString(),
    };
  }

  async recordEvidenceObservation(
    input: DeliveryEvidenceObservation,
    options: { readonly projectCurrent?: boolean } = {},
  ): Promise<DeliveryEvidenceObservation> {
    const normalized = normalizeEvidenceObservation(input);
    return this.db.transaction(async (transaction) => {
      if (options.projectCurrent !== false) {
        await this.lockEventSequence(transaction);
      }
      const [delivery] = await transaction
        .select({ provider: externalDelivery.provider })
        .from(externalDelivery)
        .where(
          and(
            eq(externalDelivery.provider, normalized.deliveryProvider),
            eq(externalDelivery.externalId, normalized.deliveryExternalId),
          ),
        )
        .limit(1);
      if (!delivery) {
        throw new WorkGraphError(
          "external_delivery_not_found",
          `External delivery ${normalized.deliveryProvider}/${normalized.deliveryExternalId} does not exist.`,
        );
      }

      await transaction
        .insert(deliveryEvidenceObservation)
        .values({
          ...normalized,
          providerObservedAt: new Date(normalized.providerObservedAt),
          ingestedAt: new Date(normalized.ingestedAt),
        })
        .onConflictDoNothing();
      const [stored] = await transaction
        .select()
        .from(deliveryEvidenceObservation)
        .where(
          or(
            eq(deliveryEvidenceObservation.id, normalized.id),
            and(
              eq(deliveryEvidenceObservation.provider, normalized.provider),
              eq(deliveryEvidenceObservation.kind, normalized.kind),
              eq(deliveryEvidenceObservation.externalId, normalized.externalId),
              eq(
                deliveryEvidenceObservation.providerObservedAt,
                new Date(normalized.providerObservedAt),
              ),
              eq(deliveryEvidenceObservation.state, normalized.state),
            ),
          ),
        )
        .limit(1);
      if (!stored) throw new Error("Evidence observation insert returned no row.");
      const returned: DeliveryEvidenceObservation = {
        ...stored,
        providerObservedAt: stored.providerObservedAt.toISOString(),
        ingestedAt: stored.ingestedAt.toISOString(),
      };
      if (
        evidenceObservationFingerprint(returned) !==
        evidenceObservationFingerprint(normalized)
      ) {
        throw new WorkGraphError(
          "duplicate_evidence_observation",
          `Evidence identity ${normalized.provider}/${normalized.kind}/${normalized.externalId} is already used by a different observation.`,
        );
      }

      if (options.projectCurrent === false) return returned;
      await transaction
        .insert(currentDeliveryEvidence)
        .values({
          provider: stored.provider,
          kind: stored.kind,
          externalId: stored.externalId,
          observationId: stored.id,
          providerObservedAt: stored.providerObservedAt,
          projectedAt: stored.ingestedAt,
        })
        .onConflictDoUpdate({
          target: [
            currentDeliveryEvidence.provider,
            currentDeliveryEvidence.kind,
            currentDeliveryEvidence.externalId,
          ],
          set: {
            observationId: stored.id,
            providerObservedAt: stored.providerObservedAt,
            projectedAt: stored.ingestedAt,
          },
          setWhere: or(
            lt(
              currentDeliveryEvidence.providerObservedAt,
              stored.providerObservedAt,
            ),
            and(
              eq(
                currentDeliveryEvidence.providerObservedAt,
                stored.providerObservedAt,
              ),
              lt(currentDeliveryEvidence.projectedAt, stored.ingestedAt),
            ),
          ),
        });
      return returned;
    });
  }

  async listCurrentDeliveryEvidence(
    input: ListCurrentDeliveryEvidenceInput = {},
  ): Promise<readonly CurrentDeliveryEvidence[]> {
    return this.db.transaction((transaction) =>
      this.listCurrentDeliveryEvidenceInTransaction(transaction, input),
    );
  }

  async listWorkItemDeliveryEvidence(
    input: ListWorkItemDeliveryEvidenceInput,
  ): Promise<readonly StoredWorkItemDeliveryEvidence[]> {
    requireIdentifier(input.workItemId, "invalid_work_item_id");
    await this.requireWorkItemExists(this.db, input.workItemId);
    const query = this.db
      .select({
        observation: deliveryEvidenceObservation,
        currentObservationId: currentDeliveryEvidence.observationId,
        projectedAt: currentDeliveryEvidence.projectedAt,
      })
      .from(deliveryEvidenceObservation)
      .innerJoin(
        workItemPullRequest,
        and(
          eq(
            workItemPullRequest.repository,
            deliveryEvidenceObservation.pullRequestRepository,
          ),
          eq(
            workItemPullRequest.number,
            deliveryEvidenceObservation.pullRequestNumber,
          ),
        ),
      )
      .leftJoin(
        currentDeliveryEvidence,
        eq(
          currentDeliveryEvidence.observationId,
          deliveryEvidenceObservation.id,
        ),
      )
      .where(
        and(
          eq(workItemPullRequest.workItemId, input.workItemId),
          input.currentOnly
            ? isNotNull(currentDeliveryEvidence.observationId)
            : undefined,
          input.cursor === undefined
            ? undefined
            : gt(deliveryEvidenceObservation.id, input.cursor),
        ),
      )
      .orderBy(deliveryEvidenceObservation.id);
    const rows =
      input.limit === undefined ? await query : await query.limit(input.limit);
    return rows.map(({ observation, currentObservationId, projectedAt }) => ({
      ...observation,
      providerObservedAt: observation.providerObservedAt.toISOString(),
      ingestedAt: observation.ingestedAt.toISOString(),
      current: currentObservationId !== null,
      projectedAt: projectedAt?.toISOString() ?? null,
    }));
  }

  async putDeliveryActionRequest(
    input: DeliveryActionRequest,
  ): Promise<DeliveryActionRequest> {
    const normalized = normalizeDeliveryActionRequest(input);
    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      const [created] = await transaction
        .insert(deliveryActionRequest)
        .values({
          ...normalized,
          requestedAt: new Date(normalized.requestedAt),
        })
        .onConflictDoNothing()
        .returning();
      const [stored] = await transaction
        .select()
        .from(deliveryActionRequest)
        .where(eq(deliveryActionRequest.id, normalized.id))
        .limit(1);
      if (!stored) {
        throw new WorkGraphError(
          "duplicate_delivery_action",
          `GitHub evidence ${normalized.evidenceExternalId} is already bound to another delivery action.`,
        );
      }
      if (stored.evidenceKind === "ci") {
        throw new Error(`Delivery action ${stored.id} has invalid CI evidence.`);
      }
      const result: DeliveryActionRequest = {
        ...stored,
        provider: "github",
        evidenceKind: stored.evidenceKind,
        requestedAt: stored.requestedAt.toISOString(),
      };
      if (JSON.stringify(result) !== JSON.stringify(normalized)) {
        throw new WorkGraphError(
          "duplicate_delivery_action",
          `Delivery action request ${normalized.id} is immutable.`,
        );
      }
      if (created) {
        await this.appendEvent(transaction, {
          type: "delivery_action.requested",
          workItemId: normalized.workItemId,
          occurredAt: stored.requestedAt,
          data: {
            requestId: normalized.id,
            kind: normalized.kind,
            provider: normalized.provider,
            evidenceKind: normalized.evidenceKind,
            evidenceExternalId: normalized.evidenceExternalId,
            repository: normalized.repository,
            commitSha: normalized.commitSha,
            policyId: normalized.policyId,
            policyRevision: normalized.policyRevision,
            initiatingSessionId: normalized.initiatingSessionId,
            unavailableSessionFallback:
              normalized.unavailableSessionFallback,
          },
        });
      }
      return result;
    });
  }

  async recordDeliveryActionObservation(
    evidenceObservationId: string,
  ): Promise<readonly DeliveryRecoveryRecord[]> {
    requireUuid(
      evidenceObservationId,
      "invalid_evidence_observation",
      "An evidence observation ID must be a UUID.",
    );
    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      const [observation] = await transaction
        .select()
        .from(deliveryEvidenceObservation)
        .where(eq(deliveryEvidenceObservation.id, evidenceObservationId))
        .limit(1);
      if (!observation) return [];
      if (!isActionableDeliveryObservation(observation)) return [];
      const requests = await transaction
        .select()
        .from(deliveryActionRequest)
        .where(
          and(
            eq(deliveryActionRequest.provider, observation.provider),
            eq(deliveryActionRequest.evidenceKind, observation.kind),
            eq(
              deliveryActionRequest.evidenceExternalId,
              observation.externalId,
            ),
            eq(deliveryActionRequest.repository, observation.repository),
            eq(deliveryActionRequest.commitSha, observation.commitSha),
          ),
        );
      const recoveries: DeliveryRecoveryRecord[] = [];
      for (const request of requests) {
        const recovery = await this.recordDeliveryActionRequestResult( // NOSONAR: Event sequence writes in one transaction must remain serial.
          transaction,
          observation,
          request,
        );
        if (recovery) recoveries.push(recovery);
      }
      return recoveries;
    });
  }

  private async recordDeliveryActionRequestResult(
    transaction: DbTransaction,
    observation: ActionableDeliveryObservation,
    request: typeof deliveryActionRequest.$inferSelect,
  ): Promise<DeliveryRecoveryRecord | null> {
    const resultId = deterministicUuid(
      "delivery-action-result",
      request.id,
      observation.id,
    );
    const [createdResult] = await transaction
      .insert(deliveryActionResult)
      .values({
        id: resultId,
        requestId: request.id,
        evidenceObservationId: observation.id,
        state: observation.state,
        recordedAt: observation.ingestedAt,
      })
      .onConflictDoNothing()
      .returning();
    if (!createdResult) return null;
    await this.appendEvent(transaction, {
      type: "delivery_action.result_recorded",
      workItemId: request.workItemId,
      occurredAt: observation.ingestedAt,
      data: {
        requestId: request.id,
        resultId,
        evidenceObservationId: observation.id,
        state: observation.state,
        sourceUrl: observation.sourceUrl,
      },
    });
    if (observation.state === "success") return null;

    const recoveryId = deterministicUuid(
      "delivery-recovery",
      request.id,
      resultId,
    );
    const attentionRequestId = deterministicUuid(
      "delivery-recovery-attention",
      recoveryId,
    );
    const [createdRecovery] = await transaction
      .insert(deliveryRecovery)
      .values({
        id: recoveryId,
        workItemId: request.workItemId,
        actionRequestId: request.id,
        actionResultId: resultId,
        initiatingSessionId: request.initiatingSessionId,
        unavailableSessionFallback: request.unavailableSessionFallback,
        attentionRequestId,
        createdAt: observation.ingestedAt,
      })
      .onConflictDoNothing()
      .returning();
    if (!createdRecovery) return null;
    const [createdAttention] = await transaction
      .insert(attentionRequest)
      .values({
        id: attentionRequestId,
        workItemId: request.workItemId,
        requestingLeaseId: null,
        deliveryRecoveryId: recoveryId,
        kind: "delivery_action_failure",
        question: `${request.kind} action ${request.id} ${observation.state}; recover from ${observation.sourceUrl}`,
        note: request.initiatingSessionId
          ? `Route recovery to initiating session ${request.initiatingSessionId}.`
          : `No initiating session was recorded; apply ${request.unavailableSessionFallback}.`,
        blocking: true,
        createdAt: observation.ingestedAt,
      })
      .returning();
    if (!createdAttention) {
      throw new Error("Delivery recovery attention insert returned no row.");
    }
    const evidence = {
      provider: observation.provider,
      externalId: observation.externalId,
      repository: observation.repository,
      commitSha: observation.commitSha,
      kind: observation.kind,
      state: observation.state,
      sourceUrl: observation.sourceUrl,
      observedAt: observation.providerObservedAt.toISOString(),
    } as const;
    await this.appendEvent(transaction, {
      type: "delivery_recovery.recorded",
      workItemId: request.workItemId,
      occurredAt: observation.ingestedAt,
      data: {
        recoveryId,
        requestId: request.id,
        resultId,
        attentionRequestId,
        initiatingSessionId: request.initiatingSessionId,
        unavailableSessionFallback: request.unavailableSessionFallback,
        evidence,
      },
    });
    return {
      ...createdRecovery,
      createdAt: createdRecovery.createdAt.toISOString(),
      resolvedAt: null,
      evidence,
    };
  }

  async listDeliveryRecoveries(
    input: ListDeliveryRecoveriesInput = {},
  ): Promise<readonly DeliveryRecoveryRecord[]> {
    if (input.initiatingSessionId !== undefined) {
      requireText(
        input.initiatingSessionId,
        "invalid_delivery_action",
        "An initiating session ID cannot be empty.",
      );
    }
    if (input.workItemId !== undefined) {
      requireIdentifier(input.workItemId, "invalid_work_item_id");
    }
    if (input.cursor !== undefined) {
      requireUuid(
        input.cursor,
        "invalid_delivery_action",
        "A delivery recovery cursor must be a UUID.",
      );
    }
    if (
      input.limit !== undefined &&
      (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 101)
    ) {
      throw new WorkGraphError(
        "invalid_delivery_action",
        "A delivery recovery repository limit must be between 1 and 101.",
      );
    }
    const query = this.db
      .select({ recovery: deliveryRecovery, observation: deliveryEvidenceObservation })
      .from(deliveryRecovery)
      .innerJoin(
        deliveryActionResult,
        eq(deliveryActionResult.id, deliveryRecovery.actionResultId),
      )
      .innerJoin(
        deliveryEvidenceObservation,
        eq(
          deliveryEvidenceObservation.id,
          deliveryActionResult.evidenceObservationId,
        ),
      )
      .where(
        and(
          input.initiatingSessionId === undefined
            ? undefined
            : eq(
                deliveryRecovery.initiatingSessionId,
                input.initiatingSessionId,
              ),
          input.workItemId === undefined
            ? undefined
            : eq(deliveryRecovery.workItemId, input.workItemId),
          input.unresolvedOnly === false
            ? undefined
            : isNull(deliveryRecovery.resolvedAt),
          input.cursor === undefined
            ? undefined
            : gt(deliveryRecovery.id, input.cursor),
        ),
      )
      .orderBy(deliveryRecovery.id);
    const rows =
      input.limit === undefined ? await query : await query.limit(input.limit);
    return rows.map(({ recovery, observation }) => {
      if (
        (observation.kind !== "pull_request" &&
          observation.kind !== "deployment") ||
        (observation.state !== "failure" && observation.state !== "cancelled")
      ) {
        throw new Error(`Recovery ${recovery.id} has invalid evidence.`);
      }
      return {
        ...recovery,
        createdAt: recovery.createdAt.toISOString(),
        resolvedAt: recovery.resolvedAt?.toISOString() ?? null,
        evidence: {
          provider: observation.provider,
          externalId: observation.externalId,
          repository: observation.repository,
          commitSha: observation.commitSha,
          kind: observation.kind,
          state: observation.state,
          sourceUrl: observation.sourceUrl,
          observedAt: observation.providerObservedAt.toISOString(),
        },
      };
    });
  }

  async reserveDeliveryRecovery(
    input: DeliveryRecoveryDelivery,
  ): Promise<ReserveDeliveryRecoveryResult> {
    const normalized = normalizeDeliveryRecoveryDelivery(input);
    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      const [recovery] = await transaction
        .select()
        .from(deliveryRecovery)
        .where(eq(deliveryRecovery.id, normalized.recoveryId))
        .for("update");
      if (!recovery) {
        throw new WorkGraphError(
          "delivery_recovery_not_found",
          `Delivery recovery ${normalized.recoveryId} does not exist.`,
        );
      }
      if (recovery.resolvedAt !== null) {
        throw new WorkGraphError(
          "delivery_recovery_not_found",
          `Delivery recovery ${normalized.recoveryId} is already resolved.`,
        );
      }
      this.validateDeliveryRecoveryRoute(normalized, recovery);
      const [created] = await transaction
        .insert(deliveryRecoveryDelivery)
        .values({
          ...normalized,
          reservedAt: new Date(normalized.reservedAt),
        })
        .onConflictDoNothing()
        .returning();
      const [stored] = await transaction
        .select()
        .from(deliveryRecoveryDelivery)
        .where(
          and(
            eq(deliveryRecoveryDelivery.recoveryId, normalized.recoveryId),
            eq(deliveryRecoveryDelivery.kind, normalized.kind),
          ),
        )
        .limit(1);
      if (!stored) {
        throw new Error("Delivery recovery reservation returned no row.");
      }
      const delivery = {
        ...stored,
        reservedAt: stored.reservedAt.toISOString(),
      };
      if (JSON.stringify(delivery) !== JSON.stringify(normalized)) {
        throw new WorkGraphError(
          "duplicate_delivery_recovery_delivery",
          `Recovery ${normalized.recoveryId} already reserved a different ${normalized.kind} delivery.`,
        );
      }
      if (created) {
        await this.appendEvent(transaction, {
          type: "delivery_recovery.delivery_reserved",
          workItemId: recovery.workItemId,
          occurredAt: stored.reservedAt,
          data: {
            recoveryId: recovery.id,
            deliveryId: stored.id,
            kind: stored.kind,
            targetSessionId: stored.targetSessionId,
          },
        });
      }
      return { delivery, created: created !== undefined };
    });
  }

  private validateDeliveryRecoveryRoute(
    delivery: DeliveryRecoveryDelivery,
    recovery: typeof deliveryRecovery.$inferSelect,
  ): void {
    if (
      delivery.kind === "push" &&
      delivery.targetSessionId !== recovery.initiatingSessionId
    ) {
      throw new WorkGraphError(
        "invalid_delivery_recovery_delivery",
        "Push recovery must target the recorded initiating session.",
      );
    }
    if (
      delivery.kind === "replacement_launch" &&
      recovery.unavailableSessionFallback !== "launch_replacement"
    ) {
      throw new WorkGraphError(
        "invalid_delivery_recovery_delivery",
        "Owner policy does not permit a replacement launch.",
      );
    }
  }

  async listGitHubReconciliationTargets(
    limit = 100,
  ): Promise<readonly GitHubReconciliationTarget[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new WorkGraphError(
        "invalid_scheduling_scope",
        "GitHub reconciliation target limit must be between 1 and 100.",
      );
    }
    return this.db
      .selectDistinct({
        repository: workItemPullRequest.repository,
        number: workItemPullRequest.number,
      })
      .from(workItemPullRequest)
      .innerJoin(workItem, eq(workItem.id, workItemPullRequest.workItemId))
      .where(
        and(
          eq(workItemPullRequest.role, "implementation"),
          eq(workItem.lifecycle, "open"),
        ),
      )
      .orderBy(workItemPullRequest.repository, workItemPullRequest.number)
      .limit(limit);
  }

  private async listCurrentDeliveryEvidenceInTransaction(
    transaction: DbTransaction,
    input: ListCurrentDeliveryEvidenceInput = {},
  ): Promise<readonly CurrentDeliveryEvidence[]> {
    const rows = await transaction
      .select({
        observation: deliveryEvidenceObservation,
        projectedAt: currentDeliveryEvidence.projectedAt,
      })
      .from(currentDeliveryEvidence)
      .innerJoin(
        deliveryEvidenceObservation,
        eq(
          deliveryEvidenceObservation.id,
          currentDeliveryEvidence.observationId,
        ),
      )
      .where(
        and(
          input.repository === undefined
            ? undefined
            : eq(
                deliveryEvidenceObservation.repository,
                input.repository.toLowerCase(),
              ),
          input.commitSha === undefined
            ? undefined
            : eq(
                deliveryEvidenceObservation.commitSha,
                input.commitSha.toLowerCase(),
              ),
          input.kind === undefined
            ? undefined
            : eq(deliveryEvidenceObservation.kind, input.kind),
        ),
      )
      .orderBy(
        currentDeliveryEvidence.provider,
        currentDeliveryEvidence.kind,
        currentDeliveryEvidence.externalId,
      );
    return rows.map(({ observation, projectedAt }) => ({
      ...observation,
      providerObservedAt: observation.providerObservedAt.toISOString(),
      ingestedAt: observation.ingestedAt.toISOString(),
      projectedAt: projectedAt.toISOString(),
    }));
  }

  async putCompletionPolicyRevision(
    input: CompletionPolicyRevision,
  ): Promise<CompletionPolicyRevision> {
    const normalized = normalizeCompletionPolicyRevision(input);
    return this.db.transaction(async (transaction) => {
      await transaction
        .insert(completionPolicyRevision)
        .values({
          ...normalized,
          requiredCiNames: [...normalized.requiredCiNames],
          productionEnvironments: [...normalized.productionEnvironments],
          createdAt: new Date(normalized.createdAt),
        })
        .onConflictDoNothing();
      const [stored] = await transaction
        .select()
        .from(completionPolicyRevision)
        .where(
          and(
            eq(completionPolicyRevision.policyId, normalized.policyId),
            eq(completionPolicyRevision.revision, normalized.revision),
          ),
        )
        .limit(1);
      if (!stored) throw new Error("Completion policy insert returned no row.");
      const result = { ...stored, createdAt: stored.createdAt.toISOString() };
      if (JSON.stringify(result) !== JSON.stringify(normalized)) {
        throw new WorkGraphError(
          "invalid_completion_policy",
          `Completion policy ${normalized.policyId} revision ${normalized.revision} is immutable.`,
        );
      }
      return result;
    });
  }

  async putRepositoryCompletionPolicyDefaultRevision(
    input: RepositoryCompletionPolicyDefaultRevision,
  ): Promise<RepositoryCompletionPolicyDefaultRevision> {
    const normalized =
      normalizeRepositoryCompletionPolicyDefaultRevision(input);
    return this.db.transaction(async (transaction) => {
      const [policy] = await transaction
        .select({ policyId: completionPolicyRevision.policyId })
        .from(completionPolicyRevision)
        .where(
          and(
            eq(completionPolicyRevision.policyId, normalized.policyId),
            eq(completionPolicyRevision.revision, normalized.policyRevision),
          ),
        )
        .limit(1);
      if (!policy) {
        throw new WorkGraphError(
          "invalid_completion_policy_default",
          `Completion policy ${normalized.policyId} revision ${normalized.policyRevision} does not exist.`,
        );
      }
      await transaction
        .insert(repositoryCompletionPolicyDefaultRevision)
        .values({ ...normalized, createdAt: new Date(normalized.createdAt) })
        .onConflictDoNothing();
      const [stored] = await transaction
        .select()
        .from(repositoryCompletionPolicyDefaultRevision)
        .where(
          and(
            eq(
              repositoryCompletionPolicyDefaultRevision.repository,
              normalized.repository,
            ),
            eq(
              repositoryCompletionPolicyDefaultRevision.revision,
              normalized.revision,
            ),
          ),
        )
        .limit(1);
      if (!stored) {
        throw new Error(
          "Repository completion-policy default insert returned no row.",
        );
      }
      const result = { ...stored, createdAt: stored.createdAt.toISOString() };
      if (JSON.stringify(result) !== JSON.stringify(normalized)) {
        throw new WorkGraphError(
          "invalid_completion_policy_default",
          `Repository completion-policy default ${normalized.repository} revision ${normalized.revision} is immutable.`,
        );
      }
      return result;
    });
  }

  async assignCompletionPolicy(input: AssignCompletionPolicyInput): Promise<void> {
    requireIdentifier(input.workItemId, "invalid_work_item_id");
    await this.db.transaction(async (transaction) => {
      const [item] = await transaction
        .select({ id: workItem.id })
        .from(workItem)
        .where(eq(workItem.id, input.workItemId))
        .for("update");
      if (!item) throw workItemNotFound(input.workItemId);
      const assignedAt = new Date(input.assignedAt);
      if (!Number.isFinite(assignedAt.getTime())) {
        throw new WorkGraphError(
          "invalid_completion_policy",
          "A completion policy assignment needs an ISO timestamp.",
        );
      }
      await transaction
        .insert(workItemCompletionPolicy)
        .values({ ...input, assignmentSource: "explicit", assignedAt })
        .onConflictDoUpdate({
          target: workItemCompletionPolicy.workItemId,
          set: {
            policyId: input.policyId,
            policyRevision: input.policyRevision,
            assignmentSource: "explicit",
            assignedAt,
          },
        });
    });
  }

  async evaluateCompletionCandidate(
    input: EvaluateCompletionCandidateInput,
  ): Promise<StoredCompletionCandidateEvaluation> {
    if (!UUID_PATTERN.test(input.id)) {
      throw new WorkGraphError(
        "invalid_completion_candidate",
        "A completion candidate evaluation ID must be a UUID.",
      );
    }
    return this.db.transaction((transaction) =>
      this.evaluateCompletionCandidateInTransaction(transaction, input),
    );
  }

  async evaluateCompletionCandidateIfConfigured(
    input: EvaluateCompletionCandidateInput,
  ): Promise<StoredCompletionCandidateEvaluation | null> {
    requireIdentifier(input.workItemId, "invalid_work_item_id");
    const [assignment] = await this.db
      .select({ workItemId: workItemCompletionPolicy.workItemId })
      .from(workItemCompletionPolicy)
      .where(eq(workItemCompletionPolicy.workItemId, input.workItemId))
      .limit(1);
    return assignment === undefined
      ? null
      : this.evaluateCompletionCandidate(input);
  }

  async evaluateCompletionCandidateAndReleaseIfConfigured(
    input: EvaluateCompletionCandidateInput,
  ): Promise<CompletionPolicyEvaluationResult | null> {
    if (!UUID_PATTERN.test(input.id)) {
      throw new WorkGraphError(
        "invalid_completion_candidate",
        "A completion candidate evaluation ID must be a UUID.",
      );
    }
    requireIdentifier(input.workItemId, "invalid_work_item_id");

    return this.db.transaction((transaction) =>
      this.evaluateCompletionCandidateAndReleaseInTransaction(
        transaction,
        input,
      ),
    );
  }

  private async evaluateCompletionCandidateAndReleaseInTransaction(
    transaction: DbTransaction,
    input: EvaluateCompletionCandidateInput,
  ): Promise<CompletionPolicyEvaluationResult | null> {
    // Evidence projection, attention, graph mutations, worker claims, policy
    // assignment, and lifecycle changes all meet at these locks.
    await this.lockEventSequence(transaction);
    await this.lockGraphSnapshot(transaction);
    const [lockedItem] = await transaction
      .select({ lifecycle: workItem.lifecycle })
      .from(workItem)
      .where(eq(workItem.id, input.workItemId))
      .for("update");
    if (!lockedItem) throw workItemNotFound(input.workItemId);

    if (lockedItem.lifecycle !== "open") {
      return this.replayTerminalCompletionEvaluation(transaction, input.id);
    }

    await this.assignRepositoryCompletionPolicyDefault(
      transaction,
      input.workItemId,
      input.evaluatedAt,
    );

    const policy = await this.automaticReleasePolicy(
      transaction,
      input.workItemId,
    );
    if (!policy) return null;

    const evaluation = await this.evaluateCompletionCandidateInTransaction(
      transaction,
      input,
    );
    if (!policy.automaticRelease) {
      return {
        evaluation,
        automaticReleaseOutcome: "automatic_release_disabled",
      };
    }
    if (!evaluation.candidate) {
      return {
        evaluation,
        automaticReleaseOutcome: "completion_requirements_not_met",
      };
    }
    return this.releaseAutomaticCompletionCandidate(
      transaction,
      input.workItemId,
      evaluation,
    );
  }

  private async assignRepositoryCompletionPolicyDefault(
    transaction: DbTransaction,
    workItemId: string,
    assignedAt: string,
  ): Promise<void> {
    const [existing] = await transaction
      .select({ assignmentSource: workItemCompletionPolicy.assignmentSource })
      .from(workItemCompletionPolicy)
      .where(eq(workItemCompletionPolicy.workItemId, workItemId))
      .limit(1);
    if (existing?.assignmentSource === "explicit") return;

    const repositories = await transaction
      .selectDistinct({ repository: workItemPullRequest.repository })
      .from(workItemPullRequest)
      .where(
        and(
          eq(workItemPullRequest.workItemId, workItemId),
          eq(workItemPullRequest.role, "implementation"),
        ),
      )
      .orderBy(workItemPullRequest.repository);
    if (repositories.length === 0) {
      await this.removeRepositoryCompletionPolicyDefault(
        transaction,
        workItemId,
        existing?.assignmentSource,
      );
      return;
    }

    const defaults = await Promise.all(
      repositories.map(async ({ repository }) => {
        const [current] = await transaction
          .select()
          .from(repositoryCompletionPolicyDefaultRevision)
          .where(
            eq(
              repositoryCompletionPolicyDefaultRevision.repository,
              repository,
            ),
          )
          .orderBy(desc(repositoryCompletionPolicyDefaultRevision.revision))
          .limit(1);
        return current;
      }),
    );
    const [selected] = defaults;
    if (
      !selected?.enabled ||
      defaults.some(
        (candidate) =>
          !candidate?.enabled ||
          candidate.policyId !== selected.policyId ||
          candidate.policyRevision !== selected.policyRevision,
      )
    ) {
      await this.removeRepositoryCompletionPolicyDefault(
        transaction,
        workItemId,
        existing?.assignmentSource,
      );
      return;
    }

    const assignedAtDate = new Date(assignedAt);
    if (!Number.isFinite(assignedAtDate.getTime())) {
      throw new WorkGraphError(
        "invalid_completion_policy_default",
        "A repository completion-policy default assignment needs an ISO timestamp.",
      );
    }
    await transaction
      .insert(workItemCompletionPolicy)
      .values({
        workItemId,
        policyId: selected.policyId,
        policyRevision: selected.policyRevision,
        assignmentSource: "repository_default",
        assignedAt: assignedAtDate,
      })
      .onConflictDoUpdate({
        target: workItemCompletionPolicy.workItemId,
        set: {
          policyId: selected.policyId,
          policyRevision: selected.policyRevision,
          assignmentSource: "repository_default",
          assignedAt: assignedAtDate,
        },
      });
  }

  private async removeRepositoryCompletionPolicyDefault(
    transaction: DbTransaction,
    workItemId: string,
    assignmentSource: "explicit" | "repository_default" | undefined,
  ): Promise<void> {
    if (assignmentSource !== "repository_default") return;
    await transaction
      .delete(workItemCompletionCandidate)
      .where(eq(workItemCompletionCandidate.workItemId, workItemId));
    await transaction
      .delete(workItemCompletionPolicy)
      .where(eq(workItemCompletionPolicy.workItemId, workItemId));
  }

  private async automaticReleasePolicy(
    transaction: DbTransaction,
    workItemId: string,
  ): Promise<{ readonly automaticRelease: boolean } | null> {
    const [policy] = await transaction
      .select({ automaticRelease: completionPolicyRevision.automaticRelease })
      .from(workItemCompletionPolicy)
      .innerJoin(
        completionPolicyRevision,
        and(
          eq(
            completionPolicyRevision.policyId,
            workItemCompletionPolicy.policyId,
          ),
          eq(
            completionPolicyRevision.revision,
            workItemCompletionPolicy.policyRevision,
          ),
        ),
      )
      .where(eq(workItemCompletionPolicy.workItemId, workItemId))
      .limit(1);
    return policy ?? null;
  }

  private async replayTerminalCompletionEvaluation(
    transaction: DbTransaction,
    evaluationId: string,
  ): Promise<CompletionPolicyEvaluationResult | null> {
    const [existing] = await transaction
      .select({ id: completionCandidateEvaluation.id })
      .from(completionCandidateEvaluation)
      .where(eq(completionCandidateEvaluation.id, evaluationId))
      .limit(1);
    if (!existing) return null;
    return {
      evaluation: await this.requireCompletionCandidateEvaluation(
        transaction,
        evaluationId,
      ),
      automaticReleaseOutcome: "already_terminal",
    };
  }

  private async releaseAutomaticCompletionCandidate(
    transaction: DbTransaction,
    workItemId: string,
    evaluation: StoredCompletionCandidateEvaluation,
  ): Promise<CompletionPolicyEvaluationResult> {
    const releasedAt = await readDatabaseClock(transaction);
    await this.expireLeasesForAutomaticRelease(
      transaction,
      workItemId,
      releasedAt,
    );
    const [currentLease] = await transaction
      .select({ id: lease.id })
      .from(lease)
      .where(and(eq(lease.workItemId, workItemId), isNull(lease.endedAt)))
      .limit(1);
    if (currentLease) {
      return { evaluation, automaticReleaseOutcome: "active_lease" };
    }

    const evidence = await this.automaticReleaseEvidence(
      transaction,
      evaluation.evidenceObservationIds,
    );
    const updated = await transaction
      .update(workItem)
      .set({ lifecycle: "released" })
      .where(
        and(eq(workItem.id, workItemId), eq(workItem.lifecycle, "open")),
      )
      .returning({ id: workItem.id });
    if (updated.length !== 1) {
      throw new WorkGraphError(
        "work_item_already_terminal",
        `Work item ${workItemId} is already terminal.`,
      );
    }
    await this.appendEvent(transaction, {
      type: "work_item.lifecycle_changed",
      workItemId,
      occurredAt: releasedAt,
      data: {
        from: "open",
        to: "released",
        actor: "completion-policy",
        policyId: evaluation.policyId,
        policyRevision: evaluation.policyRevision,
        completionCandidateEvaluationId: evaluation.id,
        evidenceObservationIds: [...evaluation.evidenceObservationIds],
        mergeEvidenceUrls: evidence
          .filter(({ kind }) => kind === "pull_request")
          .map(({ sourceUrl }) => sourceUrl),
        deploymentEvidenceUrls: evidence
          .filter(({ kind }) => kind === "deployment")
          .map(({ sourceUrl }) => sourceUrl),
      },
    });
    return { evaluation, automaticReleaseOutcome: "released" };
  }

  private async expireLeasesForAutomaticRelease(
    transaction: DbTransaction,
    workItemId: string,
    releasedAt: Date,
  ): Promise<void> {
    const expiredLeases = await transaction
      .update(lease)
      .set({ endedAt: releasedAt, outcome: "expired" })
      .where(
        and(
          eq(lease.workItemId, workItemId),
          isNull(lease.endedAt),
          lte(lease.expiresAt, releasedAt),
        ),
      )
      .returning();
    for (const expiredLease of expiredLeases) {
      await this.appendEvent(transaction, {
        type: "lease.ended",
        workItemId,
        occurredAt: releasedAt,
        data: {
          leaseId: expiredLease.id,
          epoch: expiredLease.epoch,
          workerId: expiredLease.workerId,
          outcome: expiredLease.outcome,
        },
      });
    }
  }

  private async automaticReleaseEvidence(
    transaction: DbTransaction,
    evidenceObservationIds: readonly string[],
  ): Promise<
    readonly {
      readonly id: string;
      readonly kind: DeliveryEvidenceKind;
      readonly sourceUrl: string;
    }[]
  > {
    if (evidenceObservationIds.length === 0) return [];
    return transaction
      .select({
        id: deliveryEvidenceObservation.id,
        kind: deliveryEvidenceObservation.kind,
        sourceUrl: deliveryEvidenceObservation.sourceUrl,
      })
      .from(deliveryEvidenceObservation)
      .where(inArray(deliveryEvidenceObservation.id, evidenceObservationIds))
      .orderBy(deliveryEvidenceObservation.id);
  }

  private async evaluateCompletionCandidateInTransaction(
    transaction: DbTransaction,
    input: EvaluateCompletionCandidateInput,
  ): Promise<StoredCompletionCandidateEvaluation> {
    const { workItemId } = input;
    const lineage = await this.loadLineage(transaction, workItemId);
    const [assignedPolicy] = await transaction
      .select({ policy: completionPolicyRevision })
      .from(workItemCompletionPolicy)
      .innerJoin(
        completionPolicyRevision,
        and(
          eq(
            completionPolicyRevision.policyId,
            workItemCompletionPolicy.policyId,
          ),
          eq(
            completionPolicyRevision.revision,
            workItemCompletionPolicy.policyRevision,
          ),
        ),
      )
      .where(eq(workItemCompletionPolicy.workItemId, workItemId))
      .limit(1);
    if (!assignedPolicy) {
      throw new WorkGraphError(
        "invalid_completion_policy",
        `Work item ${workItemId} has no completion policy.`,
      );
    }
    const implementationPullRequests = (
      await transaction
        .select({ pullRequest })
        .from(workItemPullRequest)
        .innerJoin(
          pullRequest,
          and(
            eq(pullRequest.repository, workItemPullRequest.repository),
            eq(pullRequest.number, workItemPullRequest.number),
          ),
        )
        .where(
          and(
            eq(workItemPullRequest.workItemId, workItemId),
            eq(workItemPullRequest.role, "implementation"),
          ),
        )
    ).map(({ pullRequest: stored }) => {
      const {
        changedPaths,
        deliveryMetadataSourceRevision,
        ...snapshot
      } = stored;
      return {
        ...snapshot,
        observedAt: stored.observedAt.toISOString(),
        ...(changedPaths === null ? {} : { changedPaths }),
        ...(deliveryMetadataSourceRevision === null
          ? {}
          : { deliveryMetadataSourceRevision }),
      };
    });
    const implementationCommits = implementationPullRequests.flatMap(
      ({ repository, headSha, acceptedHeadSha, mergeCommitSha }) =>
        [...new Set([headSha, acceptedHeadSha, mergeCommitSha])]
          .filter((commitSha): commitSha is string => commitSha !== null)
          .map((commitSha) => ({ repository, commitSha })),
    );
    const evidenceById = new Map<string, CurrentDeliveryEvidence>();
    for (const matchingEvidence of await Promise.all(
      implementationCommits.map((filter) =>
        this.listCurrentDeliveryEvidenceInTransaction(transaction, filter),
      ),
    )) {
      for (const item of matchingEvidence) evidenceById.set(item.id, item);
    }
    const evidence = [...evidenceById.values()];
    const deliveryTargetRequirements = [] as {
      repository: string;
      number: number;
      headSha: string;
      targets: readonly ResolvedDeliveryTargetSnapshot[];
    }[];
    const resolvedPullRequests = new Set<string>();
    const resolutions = await transaction
      .select({ resolution: workItemPullRequestDeliveryResolution })
      .from(workItemPullRequestCurrentDeliveryResolution)
      .innerJoin(
        workItemPullRequestDeliveryResolution,
        eq(
          workItemPullRequestDeliveryResolution.id,
          workItemPullRequestCurrentDeliveryResolution.resolutionId,
        ),
      )
      .innerJoin(
        repositoryCurrentDeliveryMetadataRevision,
        and(
          eq(
            repositoryCurrentDeliveryMetadataRevision.repository,
            workItemPullRequestDeliveryResolution.repository,
          ),
          eq(
            repositoryCurrentDeliveryMetadataRevision.sourceRevision,
            workItemPullRequestDeliveryResolution.metadataSourceRevision,
          ),
        ),
      )
      .where(
        eq(workItemPullRequestCurrentDeliveryResolution.workItemId, workItemId),
      );
    for (const { resolution } of resolutions) {
      const identity = `${resolution.repository}\0${resolution.number}`;
      if (resolvedPullRequests.has(identity)) continue;
      resolvedPullRequests.add(identity);
      const linkedPullRequest = implementationPullRequests.find(
        (candidate) =>
          candidate.repository === resolution.repository &&
          candidate.number === resolution.number,
      );
      if (
        linkedPullRequest !== undefined &&
        resolution.failureCode === null &&
        resolution.headSha === linkedPullRequest.headSha
      ) {
        deliveryTargetRequirements.push({
          repository: resolution.repository,
          number: resolution.number,
          headSha: resolution.headSha,
          targets: resolution.targets,
        });
      }
    }
    const readiness = await this.loadReadinessFacts(
      transaction,
      workItemId,
      lineage.map(({ id }) => id),
    );
    const evaluated = evaluateDomainCompletionCandidate({
      workItemId,
      policy: {
        ...assignedPolicy.policy,
        createdAt: assignedPolicy.policy.createdAt.toISOString(),
      },
      implementationPullRequests,
      evidence,
      deliveryTargetRequirements,
      hasUnfinishedChildren: readiness.hasUnfinishedDirectChildren,
      hasUnsatisfiedDependencies: readiness.hasUnsatisfiedDependencies,
      hasUnresolvedBlockingAttention: readiness.hasUnresolvedBlockingAttention,
      evaluatedAt: input.evaluatedAt,
    });
    await transaction
      .insert(completionCandidateEvaluation)
      .values({
        id: input.id,
        ...evaluated,
        reasons: evaluated.reasons,
        evidenceObservationIds: [...evaluated.evidenceObservationIds],
        evaluatedAt: new Date(evaluated.evaluatedAt),
      })
      .onConflictDoNothing();
    const stored = await this.requireCompletionCandidateEvaluation(
      transaction,
      input.id,
    );
    if (
      completionCandidateFingerprint(stored) !==
      completionCandidateFingerprint(evaluated)
    ) {
      throw new WorkGraphError(
        "duplicate_completion_candidate",
        `Completion candidate evaluation ${input.id} is already used.`,
      );
    }
    await transaction
      .insert(workItemCompletionCandidate)
      .values({
        workItemId,
        evaluationId: input.id,
        projectedAt: new Date(evaluated.evaluatedAt),
      })
      .onConflictDoUpdate({
        target: workItemCompletionCandidate.workItemId,
        set: {
          evaluationId: input.id,
          projectedAt: new Date(evaluated.evaluatedAt),
        },
        setWhere: lte(
          workItemCompletionCandidate.projectedAt,
          new Date(evaluated.evaluatedAt),
        ),
      });
    return stored;
  }

  async getCompletionCandidate(
    workItemId: string,
  ): Promise<StoredCompletionCandidateEvaluation | null> {
    requireIdentifier(workItemId, "invalid_work_item_id");
    return this.db.transaction(async (transaction) => {
      await this.requireWorkItemExists(transaction, workItemId);
      const [projection] = await transaction
        .select({ id: workItemCompletionCandidate.evaluationId })
        .from(workItemCompletionCandidate)
        .where(eq(workItemCompletionCandidate.workItemId, workItemId))
        .limit(1);
      if (!projection) return null;
      return this.requireCompletionCandidateEvaluation(
        transaction,
        projection.id,
      );
    });
  }

  async createWorkItem(
    input: NewWorkItemInput,
    options: IdempotentMutationOptions = {},
  ): Promise<WorkItem> {
    const [normalized] = createWorkGraph({
      workItems: [{ ...input, parentId: null }],
    }).workItems;
    if (!normalized) {
      throw new Error("Work item validation returned no work item.");
    }

    const parentId = input.parentId ?? null;
    if (parentId !== null) {
      requireIdentifier(parentId, "invalid_parent_id");
    }
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    try {
      return await this.db.transaction((transaction) =>
        this.createWorkItemInTransaction(
          transaction,
          normalized,
          parentId,
          options.idempotencyKey,
        ),
      );
    } catch (error) {
      const databaseError = getDatabaseError(error);
      if (databaseError?.code === "23505") {
        throw new WorkGraphError(
          "duplicate_work_item",
          `Work item ${normalized.id} already exists.`,
        );
      }
      if (
        databaseError?.code === "23514" &&
        databaseError.constraint_name === "work_item_hierarchy_not_self_check"
      ) {
        throw new WorkGraphError(
          "graph_cycle",
          "The change creates a waits-for cycle.",
        );
      }
      return translateForeignKeyError(error, parentId ?? normalized.id);
    }
  }

  private async replayCreatedWorkItem(
    transaction: DbTransaction,
    normalized: WorkItem,
    parentId: string | null,
    idempotencyKeyValue: string | undefined,
  ): Promise<WorkItem | null> {
    if (idempotencyKeyValue === undefined) return null;
    const replayed = await this.beginIdempotentMutation(
      transaction,
      idempotencyKeyValue,
      "create-work-item",
      JSON.stringify([
        normalized.id,
        normalized.title,
        parentId,
        normalized.schedulingInitiativeId,
        normalized.schedulingProjectId,
        normalized.expedited,
        normalized.expediteReason,
      ]),
    );
    if (!replayed) return null;
    return this.requireGraphWorkItem(transaction, normalized.id);
  }

  private requireValidChildSchedulingScope(
    normalized: WorkItem,
    parentId: string | null,
  ): void {
    if (
      parentId !== null &&
      (normalized.schedulingInitiativeId !== null ||
        normalized.schedulingProjectId !== null)
    ) {
      throw new WorkGraphError(
        "invalid_scheduling_scope",
        "Only a priority-owning ticket can set scheduling scopes; children inherit them.",
      );
    }
  }

  private async insertWorkItemPlacement(
    transaction: DbTransaction,
    normalized: WorkItem,
    parentId: string | null,
    scheduling: { initiativeId: string | null; projectId: string | null },
  ): Promise<void> {
    if (parentId !== null) {
      await transaction.insert(workItemHierarchy).values({
        childWorkItemId: normalized.id,
        parentWorkItemId: parentId,
      });
      await this.rejectCycle(transaction);
      return;
    }
    await transaction.insert(workItemPriorityContext).values({
      workItemId: normalized.id,
      schedulingInitiativeId: scheduling.initiativeId,
      schedulingProjectId: scheduling.projectId,
      rank: null,
    });
    await this.placeWorkItemAtMedian(
      transaction,
      normalized.id,
      scheduling.projectId,
    );
  }

  private async createdWorkItemPriorityRank(
    transaction: DbTransaction,
    workItemId: string,
    parentId: string | null,
  ): Promise<number | null> {
    if (parentId !== null) return null;
    return (await this.requireStoredPriorityContext(transaction, workItemId))
      .rank;
  }

  private async createWorkItemInTransaction(
    transaction: DbTransaction,
    normalized: WorkItem,
    parentId: string | null,
    idempotencyKeyValue: string | undefined,
  ): Promise<WorkItem> {
    await this.lockEventSequence(transaction);
    const replayed = await this.replayCreatedWorkItem(
      transaction,
      normalized,
      parentId,
      idempotencyKeyValue,
    );
    if (replayed) return replayed;

    await this.lockGraphMutation(transaction);
    this.requireValidChildSchedulingScope(normalized, parentId);
    const scheduling =
      parentId === null
        ? await this.validateSchedulingScopes(transaction, normalized)
        : { initiativeId: null, projectId: null };
    await transaction.insert(workItem).values({
      id: normalized.id,
      title: normalized.title,
      expedited: normalized.expedited,
      expediteReason: normalized.expediteReason,
    });
    await this.insertWorkItemPlacement(
      transaction,
      normalized,
      parentId,
      scheduling,
    );
    await this.appendEvent(transaction, {
      type: "work_item.created",
      workItemId: normalized.id,
      data: {
        title: normalized.title,
        parentId,
        rank: null,
        priorityRank: await this.createdWorkItemPriorityRank(
          transaction,
          normalized.id,
          parentId,
        ),
        schedulingInitiativeId: scheduling.initiativeId,
        schedulingProjectId: scheduling.projectId,
      },
    });
    return this.requireGraphWorkItem(transaction, normalized.id);
  }

  async moveWorkItemPriority(
    workItemId: string,
    input: PriorityMoveInput,
    options: IdempotentMutationOptions = {},
  ): Promise<WorkItem> {
    requireIdentifier(workItemId, "invalid_work_item_id");
    if (input.higherThanId !== undefined) {
      requireIdentifier(input.higherThanId, "invalid_work_item_id");
    }
    if (input.lowerThanId !== undefined) {
      requireIdentifier(input.lowerThanId, "invalid_work_item_id");
    }
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "move-work-item-priority",
          JSON.stringify([workItemId, input.higherThanId, input.lowerThanId]),
        );
        if (replayed) {
          return this.requireGraphWorkItem(transaction, workItemId);
        }
      }

      await this.lockGraphMutation(transaction);
      const context = await this.requireStoredPriorityContext(
        transaction,
        workItemId,
      );
      const orderedIds = (
        await this.listPriorityOwnerIds(
          transaction,
          context.schedulingProjectId,
        )
      ).filter((id) => id !== workItemId);
      const index = this.insertionIndex(orderedIds, input);
      orderedIds.splice(index, 0, workItemId);
      await this.writeWorkItemPriorityRanks(transaction, orderedIds);
      const moved = await this.requireStoredPriorityContext(
        transaction,
        workItemId,
      );
      await this.appendEvent(transaction, {
        type: "work_item.priority_moved",
        workItemId,
        data: {
          higherThanId: input.higherThanId ?? null,
          lowerThanId: input.lowerThanId ?? null,
          priorityRank: moved.rank,
          schedulingProjectId: moved.schedulingProjectId,
        },
      });
      return this.requireGraphWorkItem(transaction, workItemId);
    });
  }

  async setWorkItemSchedulingScope(
    workItemId: string,
    input: WorkItemSchedulingScopeInput,
    options: IdempotentMutationOptions = {},
  ): Promise<WorkItem> {
    requireIdentifier(workItemId, "invalid_work_item_id");
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "set-work-item-scheduling-scope",
          JSON.stringify([workItemId, input]),
        );
        if (replayed) {
          return this.requireGraphWorkItem(transaction, workItemId);
        }
      }

      await this.lockGraphMutation(transaction);
      const current = await this.requireStoredPriorityContext(
        transaction,
        workItemId,
      );
      const scheduling = await this.validateSchedulingScopes(transaction, {
        schedulingInitiativeId: input.schedulingInitiativeId,
        schedulingProjectId: input.schedulingProjectId,
      });
      if (
        current.schedulingInitiativeId === scheduling.initiativeId &&
        current.schedulingProjectId === scheduling.projectId
      ) {
        return this.requireGraphWorkItem(transaction, workItemId);
      }
      const previousProjectId = current.schedulingProjectId;
      await transaction
        .update(workItemPriorityContext)
        .set({
          schedulingInitiativeId: scheduling.initiativeId,
          schedulingProjectId: scheduling.projectId,
          ...(previousProjectId === scheduling.projectId
            ? {}
            : { rank: null }),
        })
        .where(eq(workItemPriorityContext.workItemId, workItemId));
      if (previousProjectId !== scheduling.projectId) {
        await this.placeWorkItemAtMedian(
          transaction,
          workItemId,
          scheduling.projectId,
        );
      }
      const updated = await this.requireStoredPriorityContext(
        transaction,
        workItemId,
      );
      await this.appendEvent(transaction, {
        type: "work_item.scheduling_scope_changed",
        workItemId,
        data: {
          previousSchedulingInitiativeId: current.schedulingInitiativeId,
          previousSchedulingProjectId: previousProjectId,
          schedulingInitiativeId: updated.schedulingInitiativeId,
          schedulingProjectId: updated.schedulingProjectId,
          priorityRank: updated.rank,
        },
      });
      return this.requireGraphWorkItem(transaction, workItemId);
    });
  }

  async expediteWorkItem(
    workItemId: string,
    reason: string,
    options: IdempotentMutationOptions = {},
  ): Promise<WorkItem> {
    requireIdentifier(workItemId, "invalid_work_item_id");
    if (reason.trim().length === 0) {
      throw new WorkGraphError(
        "invalid_expedite_reason",
        "An expedite reason cannot be empty.",
      );
    }
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "expedite-work-item",
          JSON.stringify([workItemId, reason]),
        );
        if (replayed) return this.requireGraphWorkItem(transaction, workItemId);
      }
      await this.lockGraphMutation(transaction);
      await this.requireStoredPriorityContext(transaction, workItemId);
      await this.requireOpenWorkItem(transaction, workItemId);
      await transaction
        .update(workItem)
        .set({ expedited: true, expediteReason: reason })
        .where(eq(workItem.id, workItemId));
      await this.appendEvent(transaction, {
        type: "work_item.expedited",
        workItemId,
        data: { reason },
      });
      return this.requireGraphWorkItem(transaction, workItemId);
    });
  }

  async unexpediteWorkItem(
    workItemId: string,
    options: IdempotentMutationOptions = {},
  ): Promise<WorkItem> {
    requireIdentifier(workItemId, "invalid_work_item_id");
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "unexpedite-work-item",
          workItemId,
        );
        if (replayed) return this.requireGraphWorkItem(transaction, workItemId);
      }
      await this.lockGraphMutation(transaction);
      await this.requireStoredPriorityContext(transaction, workItemId);
      await this.requireOpenWorkItem(transaction, workItemId);
      await transaction
        .update(workItem)
        .set({ expedited: false, expediteReason: null })
        .where(eq(workItem.id, workItemId));
      await this.appendEvent(transaction, {
        type: "work_item.unexpedited",
        workItemId,
        data: {},
      });
      return this.requireGraphWorkItem(transaction, workItemId);
    });
  }

  async createNote(
    input: CreateNoteInput,
    options: IdempotentMutationOptions = {},
  ): Promise<StoredNote> {
    requireUuid(input.id, "invalid_note_id", "A note ID must be a UUID.");
    requireIdentifier(input.workItemId, "invalid_work_item_id");
    requireLeaseId(input.leaseId);
    requireLeaseEpoch(input.epoch);
    requireText(
      input.content,
      "invalid_note_content",
      "A note cannot be empty.",
    );
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    try {
      return await this.db.transaction(async (transaction) => {
        await this.lockEventSequence(transaction);
        if (options.idempotencyKey !== undefined) {
          const replayed = await this.beginIdempotentMutation(
            transaction,
            options.idempotencyKey,
            "create-note",
            JSON.stringify([
              input.id,
              input.workItemId,
              input.leaseId,
              input.epoch,
              input.content,
            ]),
          );
          if (replayed) {
            return this.requireStoredNote(transaction, input.id);
          }
        }

        const { storedLease } = await this.lockWorkItemAndRequireLease(
          transaction,
          input,
        );
        const [created] = await transaction
          .insert(note)
          .values({
            id: input.id,
            workItemId: input.workItemId,
            leaseId: input.leaseId,
            author: storedLease.workerId,
            content: input.content,
          })
          .returning();
        if (!created) throw new Error("Note creation returned no note.");
        await this.appendEvent(transaction, {
          type: "note.created",
          workItemId: input.workItemId,
          data: {
            noteId: input.id,
            leaseId: input.leaseId,
            author: storedLease.workerId,
            kind: "work",
          },
        });
        return created;
      });
    } catch (error) {
      if (getDatabaseError(error)?.code === "23505") {
        throw new WorkGraphError(
          "duplicate_note",
          `Note ${input.id} already exists.`,
        );
      }
      throw error;
    }
  }

  async createPostReleaseNote(
    input: CreatePostReleaseNoteInput,
    options: IdempotentMutationOptions = {},
  ): Promise<StoredNote> {
    requireUuid(input.id, "invalid_note_id", "A note ID must be a UUID.");
    requireIdentifier(input.workItemId, "invalid_work_item_id");
    requireText(
      input.content,
      "invalid_note_content",
      "A note cannot be empty.",
    );
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    try {
      return await this.db.transaction(async (transaction) => {
        await this.lockEventSequence(transaction);
        if (options.idempotencyKey !== undefined) {
          const replayed = await this.beginIdempotentMutation(
            transaction,
            options.idempotencyKey,
            "create-post-release-note",
            JSON.stringify([
              input.id,
              input.workItemId,
              input.author,
              input.content,
            ]),
          );
          if (replayed) {
            return this.requireStoredNote(transaction, input.id);
          }
        }

        const [lockedWorkItem] = await transaction
          .select({ lifecycle: workItem.lifecycle })
          .from(workItem)
          .where(eq(workItem.id, input.workItemId))
          .for("update");
        if (!lockedWorkItem) throw workItemNotFound(input.workItemId);
        validatePostReleaseNote({
          workItemId: input.workItemId,
          lifecycle: lockedWorkItem.lifecycle,
          author: input.author,
        });

        const [created] = await transaction
          .insert(note)
          .values({
            id: input.id,
            workItemId: input.workItemId,
            leaseId: null,
            author: input.author,
            content: input.content,
          })
          .returning();
        if (!created) throw new Error("Note creation returned no note.");
        await this.appendEvent(transaction, {
          type: "note.created",
          workItemId: input.workItemId,
          data: {
            noteId: input.id,
            leaseId: null,
            author: input.author,
            kind: "post_release",
          },
        });
        return created;
      });
    } catch (error) {
      if (getDatabaseError(error)?.code === "23505") {
        throw new WorkGraphError(
          "duplicate_note",
          `Note ${input.id} already exists.`,
        );
      }
      throw error;
    }
  }

  async listNotes(
    input: ListWorkItemNotesInput | string,
  ): Promise<readonly StoredNote[]> {
    const parameters =
      typeof input === "string" ? { workItemId: input } : input;
    requireIdentifier(parameters.workItemId, "invalid_work_item_id");
    const query = this.db
      .select()
      .from(note)
      .where(
        and(
          eq(note.workItemId, parameters.workItemId),
          parameters.cursor === undefined
            ? undefined
            : gt(note.id, parameters.cursor),
        ),
      )
      .orderBy(note.id);
    return parameters.limit === undefined
      ? query
      : query.limit(parameters.limit);
  }

  async listEvents(
    input: ListEventsInput = {},
  ): Promise<readonly StoredEvent[]> {
    if (input.workItemId !== undefined) {
      requireIdentifier(input.workItemId, "invalid_work_item_id");
    }
    const query = this.db
      .select()
      .from(event)
      .where(
        and(
          input.workItemId === undefined
            ? undefined
            : eq(event.workItemId, input.workItemId),
          input.type === undefined ? undefined : eq(event.type, input.type),
          input.lifecycle === undefined
            ? undefined
            : sql`${event.data} ->> 'to' = ${input.lifecycle}`,
          input.afterSequence === undefined
            ? undefined
            : gt(event.sequence, input.afterSequence),
        ),
      )
      .orderBy(event.sequence);
    return input.limit === undefined ? query : query.limit(input.limit);
  }

  async readAnalyticsExportBatch(input: {
    readonly afterSequence: number;
    readonly limit: number;
  }): Promise<AnalyticsExportBatch> {
    if (!Number.isSafeInteger(input.afterSequence) || input.afterSequence < 0) {
      throw new Error("The analytics checkpoint must be a nonnegative integer.");
    }
    if (!Number.isSafeInteger(input.limit) || input.limit <= 0) {
      throw new Error("The analytics batch limit must be a positive integer.");
    }

    return this.db.transaction(
      async (transaction) => {
        const [watermark] = await transaction
          .select({
            sequence: sql<number>`coalesce(max(${event.sequence}), 0)::integer`,
          })
          .from(event);
        const sourceUpperWatermark = watermark?.sequence ?? 0;
        const events =
          sourceUpperWatermark <= input.afterSequence
            ? []
            : await transaction
                .select()
                .from(event)
                .where(
                  and(
                    gt(event.sequence, input.afterSequence),
                    lte(event.sequence, sourceUpperWatermark),
                  ),
                )
                .orderBy(event.sequence)
                .limit(input.limit);

        const scopes = [] as AnalyticsExportScope[];
        if (events.length > 0) {
          const rows = await transaction.execute<AnalyticsExportScope & Record<string, unknown>>(
            analyticsScopesQuery,
          );
          scopes.push(...rows.sort((left, right) => {
            if (left.workItemId < right.workItemId) return -1;
            if (left.workItemId > right.workItemId) return 1;
            return 0;
          }));
        }
        const capturedAt = await readDatabaseClock(transaction);

        return {
          capturedAt: capturedAt.toISOString(),
          events,
          scopes,
          sourceUpperWatermark,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async listAttentionRequests(
    input: ListAttentionRequestsInput = {},
  ): Promise<
    readonly AttentionRequestReadModel[]
  > {
    if (input.workItemId !== undefined) {
      requireIdentifier(input.workItemId, "invalid_work_item_id");
    }
    let stateCondition: SQL | undefined;
    if (input.state === "resolved") {
      stateCondition = isNotNull(attentionResolution.id);
    } else if (input.state === "unresolved") {
      stateCondition = isNull(attentionResolution.id);
    }
    const query = this.db
      .select({
        attentionRequest,
        resolution: attentionResolution,
      })
      .from(attentionRequest)
      .leftJoin(
        attentionResolution,
        eq(attentionResolution.attentionRequestId, attentionRequest.id),
      )
      .where(
        and(
          input.workItemId === undefined
            ? undefined
            : eq(attentionRequest.workItemId, input.workItemId),
          stateCondition,
          input.blocking === undefined
            ? undefined
            : eq(attentionRequest.blocking, input.blocking),
          input.cursor === undefined
            ? undefined
            : gt(attentionRequest.id, input.cursor),
        ),
      )
      .orderBy(attentionRequest.id);
    const rows =
      input.limit === undefined ? await query : await query.limit(input.limit);
    return rows.map((row) => ({
      ...row.attentionRequest,
      resolution: row.resolution,
    }));
  }

  async listDependencies(
    input: ListWorkItemDependenciesInput,
  ): Promise<readonly WorkItemDependency[]> {
    requireIdentifier(input.workItemId, "invalid_work_item_id");
    const query = this.db
      .select({
        dependentWorkItemId: workItemDependency.dependentWorkItemId,
        blockerWorkItemId: workItemDependency.blockerWorkItemId,
      })
      .from(workItemDependency)
      .where(
        and(
          or(
            eq(workItemDependency.dependentWorkItemId, input.workItemId),
            eq(workItemDependency.blockerWorkItemId, input.workItemId),
          ),
          input.cursor === undefined
            ? undefined
            : or(
                gt(
                  workItemDependency.dependentWorkItemId,
                  input.cursor.dependentWorkItemId,
                ),
                and(
                  eq(
                    workItemDependency.dependentWorkItemId,
                    input.cursor.dependentWorkItemId,
                  ),
                  gt(
                    workItemDependency.blockerWorkItemId,
                    input.cursor.blockerWorkItemId,
                  ),
                ),
              ),
        ),
      )
      .orderBy(
        workItemDependency.dependentWorkItemId,
        workItemDependency.blockerWorkItemId,
      );
    return input.limit === undefined ? query : query.limit(input.limit);
  }

  async createAttentionRequest(
    input: CreateAttentionRequestInput,
    options: IdempotentMutationOptions = {},
  ): Promise<CreateAttentionRequestResult> {
    requireUuid(
      input.id,
      "invalid_attention_request_id",
      "An attention request ID must be a UUID.",
    );
    requireIdentifier(input.workItemId, "invalid_work_item_id");
    requireLeaseId(input.leaseId);
    requireLeaseEpoch(input.epoch);
    requireText(
      input.kind,
      "invalid_attention_kind",
      "An attention kind cannot be empty.",
    );
    requireText(
      input.question,
      "invalid_attention_question",
      "An attention question cannot be empty.",
    );
    if (input.note !== undefined) {
      requireText(
        input.note,
        "invalid_note_content",
        "An attention note cannot be empty.",
      );
    }
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    try {
      return await this.db.transaction((transaction) =>
        this.createAttentionRequestInTransaction(
          transaction,
          input,
          options.idempotencyKey,
        ),
      );
    } catch (error) {
      if (getDatabaseError(error)?.code === "23505") {
        throw new WorkGraphError(
          "duplicate_attention_request",
          `Attention request ${input.id} already exists.`,
        );
      }
      throw error;
    }
  }

  private async replayAttentionRequest(
    transaction: DbTransaction,
    input: CreateAttentionRequestInput,
    idempotencyKeyValue: string | undefined,
  ): Promise<CreateAttentionRequestResult | null> {
    if (idempotencyKeyValue === undefined) return null;
    const replayed = await this.beginIdempotentMutation(
      transaction,
      idempotencyKeyValue,
      "create-attention-request",
      JSON.stringify([
        input.id,
        input.workItemId,
        input.leaseId,
        input.epoch,
        input.kind,
        input.question,
        input.note ?? null,
        input.blocking,
      ]),
    );
    if (!replayed) return null;
    const storedRequest = await this.requireStoredAttentionRequest(
      transaction,
      input.id,
    );
    return {
      attentionRequest: storedRequest,
      endedLease: storedRequest.blocking
        ? await this.requireStoredLease(transaction, input.leaseId)
        : null,
    };
  }

  private async endLeaseForAttentionRequest(
    transaction: DbTransaction,
    input: CreateAttentionRequestInput,
    storedLease: StoredLease,
    now: Date,
  ): Promise<StoredLease> {
    const [endedLease] = await transaction
      .update(lease)
      .set({ endedAt: now, outcome: "attention_requested" })
      .where(
        and(
          eq(lease.id, storedLease.id),
          eq(lease.epoch, input.epoch),
          isNull(lease.endedAt),
          gt(lease.expiresAt, now),
        ),
      )
      .returning();
    if (!endedLease) throw leaseNotCurrent(input.leaseId, input.epoch);
    await this.appendEvent(transaction, {
      type: "lease.ended",
      workItemId: input.workItemId,
      occurredAt: now,
      data: {
        leaseId: endedLease.id,
        epoch: endedLease.epoch,
        workerId: endedLease.workerId,
        outcome: endedLease.outcome,
      },
    });
    return endedLease;
  }

  private async createAttentionRequestInTransaction(
    transaction: DbTransaction,
    input: CreateAttentionRequestInput,
    idempotencyKeyValue: string | undefined,
  ): Promise<CreateAttentionRequestResult> {
    await this.lockEventSequence(transaction);
    const replayed = await this.replayAttentionRequest(
      transaction,
      input,
      idempotencyKeyValue,
    );
    if (replayed) return replayed;

    const { storedLease, now } = await this.lockWorkItemAndRequireLease(
      transaction,
      input,
    );
    const [created] = await transaction
      .insert(attentionRequest)
      .values({
        id: input.id,
        workItemId: input.workItemId,
        requestingLeaseId: input.leaseId,
        kind: input.kind,
        question: input.question,
        note: input.note ?? null,
        blocking: input.blocking,
      })
      .returning();
    if (!created) {
      throw new Error("Attention request creation returned no request.");
    }
    await this.appendEvent(transaction, {
      type: "attention.requested",
      workItemId: input.workItemId,
      occurredAt: now,
      data: {
        attentionRequestId: input.id,
        leaseId: input.leaseId,
        kind: input.kind,
        question: input.question,
        note: input.note ?? null,
        blocking: input.blocking,
      },
    });
    if (!input.blocking) {
      return { attentionRequest: created, endedLease: null };
    }
    const endedLease = await this.endLeaseForAttentionRequest(
      transaction,
      input,
      storedLease,
      now,
    );
    return { attentionRequest: created, endedLease };
  }

  async resolveAttentionRequest(
    input: ResolveAttentionRequestInput,
    options: IdempotentMutationOptions = {},
  ): Promise<ResolveAttentionRequestResult> {
    requireUuid(
      input.id,
      "invalid_attention_resolution_id",
      "An attention resolution ID must be a UUID.",
    );
    requireUuid(
      input.attentionRequestId,
      "invalid_attention_request_id",
      "An attention request ID must be a UUID.",
    );
    requireText(
      input.resolution,
      "invalid_attention_resolution",
      "An attention resolution cannot be empty.",
    );
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    try {
      return await this.db.transaction(async (transaction) => {
        await this.lockEventSequence(transaction);
        if (options.idempotencyKey !== undefined) {
          const replayed = await this.beginIdempotentMutation(
            transaction,
            options.idempotencyKey,
            "resolve-attention-request",
            JSON.stringify([
              input.id,
              input.attentionRequestId,
              input.resolution,
            ]),
          );
          if (replayed) {
            const resolution = await this.requireStoredAttentionResolution(
              transaction,
              input.id,
            );
            const request = await this.requireStoredAttentionRequest(
              transaction,
              input.attentionRequestId,
            );
            return { resolution, workItemId: request.workItemId };
          }
        }

        const [lockedRequest] = await transaction
          .select({
            id: attentionRequest.id,
            workItemId: attentionRequest.workItemId,
            deliveryRecoveryId: attentionRequest.deliveryRecoveryId,
          })
          .from(attentionRequest)
          .where(eq(attentionRequest.id, input.attentionRequestId))
          .for("update");
        if (!lockedRequest) {
          throw new WorkGraphError(
            "attention_request_not_found",
            `Attention request ${input.attentionRequestId} does not exist.`,
          );
        }
        const [created] = await transaction
          .insert(attentionResolution)
          .values(input)
          .returning();
        if (!created) {
          throw new Error("Attention resolution creation returned no row.");
        }
        if (lockedRequest.deliveryRecoveryId !== null) {
          await transaction
            .update(deliveryRecovery)
            .set({ resolvedAt: created.createdAt })
            .where(
              and(
                eq(deliveryRecovery.id, lockedRequest.deliveryRecoveryId),
                isNull(deliveryRecovery.resolvedAt),
              ),
            );
        }
        await this.appendEvent(transaction, {
          type: "attention.resolved",
          workItemId: lockedRequest.workItemId,
          occurredAt: created.createdAt,
          data: {
            attentionRequestId: input.attentionRequestId,
            attentionResolutionId: input.id,
            resolution: input.resolution,
          },
        });
        return { resolution: created, workItemId: lockedRequest.workItemId };
      });
    } catch (error) {
      const databaseError = getDatabaseError(error);
      if (
        databaseError?.code === "23505" &&
        databaseError.constraint_name === "attention_resolutions_pkey"
      ) {
        throw new WorkGraphError(
          "duplicate_attention_resolution",
          `Attention resolution ${input.id} already exists.`,
        );
      }
      if (databaseError?.code === "23505") {
        throw new WorkGraphError(
          "attention_request_already_resolved",
          `Attention request ${input.attentionRequestId} is already resolved.`,
        );
      }
      throw error;
    }
  }

  async claimWorkItem(input: ClaimWorkItemInput): Promise<StoredLease | null> {
    requireLeaseId(input.leaseId);
    requireWorkerId(input.workerId);
    requireLeaseDuration(input.leaseDurationSeconds);
    if (input.workItemId !== undefined) {
      requireIdentifier(input.workItemId, "invalid_work_item_id");
    }
    for (const { id } of selectionScopeIds(input)) {
      requireKnowledgeScopeId(id);
    }
    if (input.parentId !== undefined) {
      requireIdentifier(input.parentId, "invalid_parent_id");
    }
    if (input.workItemId !== undefined && hasSelectionFilters(input)) {
      throw new WorkGraphError(
        "invalid_claim_scope",
        "A specified work item cannot be combined with scope filters.",
      );
    }

    try {
      return await this.db.transaction(
        async (transaction) => {
          await this.lockEventSequence(transaction);
          await this.lockGraphSnapshot(transaction);
          await this.requireSelectionScopes(
            transaction,
            input,
            "invalid_claim_scope",
          );

          const candidateId = await this.findClaimableWorkItemId(
            transaction,
            input.workItemId,
            input,
          );
          if (candidateId === null) return null;

          const acquiredAt = await readDatabaseClock(transaction);
          const expiresAt = calculateLeaseExpiry(
            acquiredAt,
            input.leaseDurationSeconds,
          );

          const expiredLeases = await transaction
            .update(lease)
            .set({ endedAt: acquiredAt, outcome: "expired" })
            .where(
              and(
                eq(lease.workItemId, candidateId),
                isNull(lease.endedAt),
                lte(lease.expiresAt, acquiredAt),
              ),
            )
            .returning();
          for (const expiredLease of expiredLeases) {
            await this.appendEvent(transaction, {
              type: "lease.ended",
              workItemId: candidateId,
              occurredAt: acquiredAt,
              data: {
                leaseId: expiredLease.id,
                epoch: expiredLease.epoch,
                workerId: expiredLease.workerId,
                outcome: expiredLease.outcome,
              },
            });
          }

          const [epochRow] = await transaction
            .select({
              nextEpoch: sql<number>`coalesce(max(${lease.epoch}), 0) + 1`,
            })
            .from(lease)
            .where(eq(lease.workItemId, candidateId));
          if (!epochRow) {
            throw new Error("Lease epoch allocation returned no row.");
          }

          const [claimedLease] = await transaction
            .insert(lease)
            .values({
              id: input.leaseId,
              workItemId: candidateId,
              workerId: input.workerId,
              epoch: epochRow.nextEpoch,
              acquiredAt,
              expiresAt,
            })
            .returning();
          if (!claimedLease) {
            throw new Error("Lease creation returned no lease.");
          }
          await this.appendEvent(transaction, {
            type: "lease.claimed",
            workItemId: candidateId,
            occurredAt: acquiredAt,
            data: {
              leaseId: claimedLease.id,
              epoch: claimedLease.epoch,
              workerId: claimedLease.workerId,
              expiresAt: claimedLease.expiresAt.toISOString(),
            },
          });
          return claimedLease;
        },
        { isolationLevel: "read committed" },
      );
    } catch (error) {
      const databaseError = getDatabaseError(error);
      if (
        databaseError?.code === "23505" &&
        databaseError.constraint_name === "leases_pkey"
      ) {
        throw new WorkGraphError(
          "duplicate_lease_id",
          `Lease ${input.leaseId} already exists.`,
        );
      }
      throw error;
    }
  }

  async renewLease(input: RenewLeaseInput): Promise<StoredLease> {
    requireLeaseId(input.leaseId);
    requireLeaseEpoch(input.epoch);
    requireLeaseDuration(input.leaseDurationSeconds);

    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      const [storedLease] = await transaction
        .select({ workItemId: lease.workItemId })
        .from(lease)
        .where(eq(lease.id, input.leaseId))
        .limit(1);
      if (!storedLease) {
        throw leaseNotCurrent(input.leaseId, input.epoch);
      }

      await transaction
        .select({ id: workItem.id })
        .from(workItem)
        .where(eq(workItem.id, storedLease.workItemId))
        .for("update");

      const renewedAt = await readDatabaseClock(transaction);
      const expiresAt = calculateLeaseExpiry(
        renewedAt,
        input.leaseDurationSeconds,
      );

      const [renewedLease] = await transaction
        .update(lease)
        .set({ expiresAt })
        .where(
          and(
            eq(lease.id, input.leaseId),
            eq(lease.workItemId, storedLease.workItemId),
            eq(lease.epoch, input.epoch),
            isNull(lease.endedAt),
            gt(lease.expiresAt, renewedAt),
          ),
        )
        .returning();
      if (!renewedLease) {
        throw leaseNotCurrent(input.leaseId, input.epoch);
      }
      await this.appendEvent(transaction, {
        type: "lease.renewed",
        workItemId: storedLease.workItemId,
        occurredAt: renewedAt,
        data: {
          leaseId: renewedLease.id,
          epoch: renewedLease.epoch,
          workerId: renewedLease.workerId,
          expiresAt: renewedLease.expiresAt.toISOString(),
        },
      });
      return renewedLease;
    });
  }

  async decomposeClaimedWorkItem(
    input: DecomposeClaimedWorkItemInput,
    options: IdempotentMutationOptions = {},
  ): Promise<DecomposeClaimedWorkItemResult> {
    const validated = validateDecomposition(input, options);

    try {
      return await this.db.transaction(async (transaction) => {
        await this.lockEventSequence(transaction);
        return this.executeDecomposition(
          transaction,
          input,
          validated,
          options,
        );
      });
    } catch (error) {
      return throwDecompositionDatabaseError(error, input);
    }
  }

  private async executeDecomposition(
    transaction: DbTransaction,
    input: DecomposeClaimedWorkItemInput,
    validated: ValidatedDecomposition,
    options: IdempotentMutationOptions,
  ): Promise<DecomposeClaimedWorkItemResult> {
    const replayed = await this.replayDecomposition(
      transaction,
      input,
      validated,
      options.idempotencyKey,
    );
    if (replayed) return replayed;

    await this.lockGraphMutation(transaction);
    const { storedLease, now } = await this.lockWorkItemAndRequireLease(
      transaction,
      input,
    );
    await this.requireOpenWorkItem(transaction, input.workItemId);
    await this.insertDecompositionGraph(
      transaction,
      input.workItemId,
      validated,
    );
    const endedLease = await this.endDecomposedLease(
      transaction,
      input,
      storedLease,
      now,
    );
    const claimedLease = await this.claimDecompositionChild(
      transaction,
      input.claim,
      storedLease.workerId,
      now,
    );
    for (const { workItem: child, rank } of validated.children) {
      await this.appendEvent(transaction, {
        type: "work_item.created",
        workItemId: child.id,
        occurredAt: now,
        data: {
          title: child.title,
          parentId: input.workItemId,
          rank,
          priorityRank: null,
        },
      });
    }
    for (const dependency of validated.dependencies) {
      await this.appendEvent(transaction, {
        type: "dependency.added",
        workItemId: dependency.dependentWorkItemId,
        occurredAt: now,
        data: { blockerWorkItemId: dependency.blockerWorkItemId },
      });
    }
    await this.appendEvent(transaction, {
      type: "work_item.decomposed",
      workItemId: input.workItemId,
      occurredAt: now,
      data: {
        childWorkItemIds: validated.children.map(
          ({ workItem: child }) => child.id,
        ),
      },
    });
    await this.appendEvent(transaction, {
      type: "lease.ended",
      workItemId: input.workItemId,
      occurredAt: now,
      data: {
        leaseId: endedLease.id,
        epoch: endedLease.epoch,
        workerId: endedLease.workerId,
        outcome: endedLease.outcome,
      },
    });
    if (claimedLease !== null) {
      await this.appendEvent(transaction, {
        type: "lease.claimed",
        workItemId: claimedLease.workItemId,
        occurredAt: now,
        data: {
          leaseId: claimedLease.id,
          epoch: claimedLease.epoch,
          workerId: claimedLease.workerId,
          expiresAt: claimedLease.expiresAt.toISOString(),
        },
      });
    }
    return {
      children: validated.children,
      dependencies: validated.dependencies,
      endedLease,
      claimedLease,
    };
  }

  private async replayDecomposition(
    transaction: DbTransaction,
    input: DecomposeClaimedWorkItemInput,
    validated: ValidatedDecomposition,
    idempotencyKeyValue: string | undefined,
  ): Promise<DecomposeClaimedWorkItemResult | null> {
    if (idempotencyKeyValue === undefined) return null;
    const replayed = await this.beginIdempotentMutation(
      transaction,
      idempotencyKeyValue,
      "decompose-work-item",
      validated.fingerprint,
    );
    if (!replayed) return null;

    return {
      children: await this.requireStoredRankedChildren(
        transaction,
        input.workItemId,
        validated.children.map(({ workItem: child }) => child.id),
      ),
      dependencies: validated.dependencies,
      endedLease: await this.requireStoredLease(transaction, input.leaseId),
      claimedLease: input.claim
        ? await this.requireStoredLease(transaction, input.claim.leaseId)
        : null,
    };
  }

  private async requireOpenWorkItem(
    transaction: DbTransaction,
    workItemId: string,
  ): Promise<void> {
    const [stored] = await transaction
      .select({ lifecycle: workItem.lifecycle })
      .from(workItem)
      .where(eq(workItem.id, workItemId))
      .limit(1);
    if (stored?.lifecycle !== "open") {
      throw new WorkGraphError(
        "work_item_already_terminal",
        `Work item ${workItemId} is already ${stored?.lifecycle ?? "terminal"}.`,
      );
    }
  }

  private async insertDecompositionGraph(
    transaction: DbTransaction,
    parentWorkItemId: string,
    validated: ValidatedDecomposition,
  ): Promise<void> {
    await transaction.insert(workItem).values(
      validated.children.map(({ workItem: child }) => ({
        id: child.id,
        title: child.title,
        expedited: child.expedited,
        expediteReason: child.expediteReason,
      })),
    );
    await transaction.insert(workItemHierarchy).values(
      validated.children.map(({ workItem: child, rank }) => ({
        childWorkItemId: child.id,
        parentWorkItemId,
        rank,
      })),
    );
    if (validated.dependencies.length > 0) {
      const referencedWorkItemIds = new Set(
        validated.dependencies.flatMap((dependency) => [
          dependency.dependentWorkItemId,
          dependency.blockerWorkItemId,
        ]),
      );
      for (const referencedWorkItemId of referencedWorkItemIds) {
        await this.requireStoredWorkItem(transaction, referencedWorkItemId);
      }
      await transaction
        .insert(workItemDependency)
        .values([...validated.dependencies]);
    }
    await this.rejectCycle(transaction);
  }

  private async endDecomposedLease(
    transaction: DbTransaction,
    input: DecomposeClaimedWorkItemInput,
    storedLease: StoredLease,
    now: Date,
  ): Promise<StoredLease> {
    const [endedLease] = await transaction
      .update(lease)
      .set({ endedAt: now, outcome: "decomposed" })
      .where(
        and(
          eq(lease.id, storedLease.id),
          eq(lease.workItemId, input.workItemId),
          eq(lease.epoch, input.epoch),
          isNull(lease.endedAt),
          gt(lease.expiresAt, now),
        ),
      )
      .returning();
    if (!endedLease) throw leaseNotCurrent(input.leaseId, input.epoch);
    return endedLease;
  }

  private async claimDecompositionChild(
    transaction: DbTransaction,
    claim: DecompositionChildClaimInput | undefined,
    workerId: string,
    now: Date,
  ): Promise<StoredLease | null> {
    if (claim === undefined) return null;
    const [claimableChild] = await transaction
      .select({ id: workItem.id })
      .from(workItem)
      .where(claimableWorkItemWhere(claim.workItemId))
      .limit(1)
      .for("update");
    if (!claimableChild) {
      throw new WorkGraphError(
        "decomposition_child_not_claimable",
        `Child work item ${claim.workItemId} is not ready to claim.`,
      );
    }
    const expiresAt = calculateLeaseExpiry(now, claim.leaseDurationSeconds);
    const [createdLease] = await transaction
      .insert(lease)
      .values({
        id: claim.leaseId,
        workItemId: claimableChild.id,
        workerId,
        epoch: 1,
        acquiredAt: now,
        expiresAt,
      })
      .returning();
    if (!createdLease) {
      throw new Error("Child lease creation returned no lease.");
    }
    return createdLease;
  }

  async terminateClaimedWorkItem(
    input: TerminateClaimedWorkItemInput,
  ): Promise<TerminateClaimedWorkItemResult> {
    requireLeaseId(input.leaseId);
    requireLeaseEpoch(input.epoch);
    requireIdentifier(input.workItemId, "invalid_work_item_id");
    if (input.outcome === "released") {
      requireCompletionEvidence(input);
    }

    return this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      const [lockedWorkItem] = await transaction
        .select({ id: workItem.id })
        .from(workItem)
        .where(eq(workItem.id, input.workItemId))
        .for("update");
      if (!lockedWorkItem) throw workItemNotFound(input.workItemId);

      const completedAt = await readDatabaseClock(transaction);

      const [completedLease] = await transaction
        .update(lease)
        .set({ endedAt: completedAt, outcome: input.outcome })
        .where(
          and(
            eq(lease.id, input.leaseId),
            eq(lease.workItemId, input.workItemId),
            eq(lease.epoch, input.epoch),
            isNull(lease.endedAt),
            gt(lease.expiresAt, completedAt),
          ),
        )
        .returning();
      if (!completedLease) {
        throw leaseNotCurrent(input.leaseId, input.epoch);
      }
      const updated = await transaction
        .update(workItem)
        .set({ lifecycle: input.outcome })
        .where(
          and(
            eq(workItem.id, input.workItemId),
            eq(workItem.lifecycle, "open"),
          ),
        )
        .returning({ id: workItem.id });
      if (updated.length === 0) {
        const [existing] = await transaction
          .select({ lifecycle: workItem.lifecycle })
          .from(workItem)
          .where(eq(workItem.id, input.workItemId))
          .limit(1);
        throw new WorkGraphError(
          "work_item_already_terminal",
          `Work item ${input.workItemId} is already ${existing?.lifecycle ?? "terminal"}.`,
        );
      }

      await this.appendEvent(transaction, {
        type: "lease.ended",
        workItemId: input.workItemId,
        occurredAt: completedAt,
        data: {
          leaseId: completedLease.id,
          epoch: completedLease.epoch,
          workerId: completedLease.workerId,
          outcome: completedLease.outcome,
        },
      });
      await this.appendEvent(transaction, {
        type: "work_item.lifecycle_changed",
        workItemId: input.workItemId,
        occurredAt: completedAt,
        data: {
          from: "open",
          to: input.outcome,
          ...(input.outcome === "released"
            ? {
                mergeEvidence: input.mergeEvidence,
                deploymentEvidence: input.deploymentEvidence,
              }
            : {}),
        },
      });

      return {
        lease: completedLease,
        unblockedWorkItemIds:
          input.outcome === "released"
            ? await this.findNewlyReadyWorkItemIds(transaction, input.workItemId)
            : [],
      };
    });
  }

  private async findNewlyReadyWorkItemIds(
    transaction: DbTransaction,
    releasedId: string,
  ): Promise<readonly string[]> {
    // Only the direct parent and dependents (including inherited dependencies)
    // could have lost a blocker. A stale lease is recoverable but never ready.
    const ready = await transaction
      .select({ id: workItem.id })
      .from(workItem)
      .where(and(
        sql`${workItem.id} in (
          with recursive affected(id) as (
            select dependent_work_item_id from work_item_dependencies
            where blocker_work_item_id = ${releasedId}
            union
            select child_work_item_id from work_item_hierarchy
            join affected on parent_work_item_id = affected.id
          )
          select id from affected
          union
          select parent_work_item_id from work_item_hierarchy
          where child_work_item_id = ${releasedId}
        )`,
        claimableWorkItemWhere(),
        sql`not exists (
          select 1 from leases where work_item_id = ${workItem.id} and ended_at is null
        )`,
      ));
    return ready.map(({ id }) => id).sort((a, b) => a.localeCompare(b));
  }

  async listLeases(
    input: ListWorkItemLeasesInput | string,
  ): Promise<readonly StoredLease[]> {
    const parameters =
      typeof input === "string" ? { workItemId: input } : input;
    requireIdentifier(parameters.workItemId, "invalid_work_item_id");
    const query = this.db
      .select()
      .from(lease)
      .where(
        and(
          eq(lease.workItemId, parameters.workItemId),
          parameters.afterEpoch === undefined
            ? undefined
            : gt(lease.epoch, parameters.afterEpoch),
        ),
      )
      .orderBy(lease.epoch);
    return parameters.limit === undefined
      ? query
      : query.limit(parameters.limit);
  }

  async getCurrentLease(workItemId: string): Promise<StoredLease | null> {
    requireIdentifier(workItemId, "invalid_work_item_id");
    const [currentLease] = await this.db
      .select()
      .from(lease)
      .where(and(eq(lease.workItemId, workItemId), isNull(lease.endedAt)))
      .limit(1);
    return currentLease ?? null;
  }

  async reparentWorkItem(
    workItemId: string,
    parentId: string | null,
    options: IdempotentMutationOptions = {},
  ): Promise<void> {
    requireIdentifier(workItemId, "invalid_work_item_id");
    if (parentId !== null) {
      requireIdentifier(parentId, "invalid_parent_id");
    }
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    try {
      await this.db.transaction((transaction) =>
        this.reparentWorkItemInTransaction(
          transaction,
          workItemId,
          parentId,
          options.idempotencyKey,
        ),
      );
    } catch (error) {
      const databaseError = getDatabaseError(error);
      if (
        databaseError?.code === "23514" &&
        databaseError.constraint_name === "work_item_hierarchy_not_self_check"
      ) {
        throw new WorkGraphError(
          "graph_cycle",
          "The change creates a waits-for cycle.",
        );
      }
      translateForeignKeyError(error, parentId ?? workItemId);
    }
  }

  private async replayReparentWorkItem(
    transaction: DbTransaction,
    workItemId: string,
    parentId: string | null,
    idempotencyKeyValue: string | undefined,
  ): Promise<boolean> {
    if (idempotencyKeyValue === undefined) return false;
    return this.beginIdempotentMutation(
      transaction,
      idempotencyKeyValue,
      "reparent-work-item",
      JSON.stringify([workItemId, parentId]),
    );
  }

  private async moveWorkItemToRoot(
    transaction: DbTransaction,
    workItemId: string,
    currentHierarchy:
      | { parentWorkItemId: string; rank: number | null }
      | undefined,
    hasPriorityContext: boolean,
  ): Promise<void> {
    await transaction
      .delete(workItemHierarchy)
      .where(eq(workItemHierarchy.childWorkItemId, workItemId));
    if (!currentHierarchy || hasPriorityContext) return;
    await transaction.insert(workItemPriorityContext).values({
      workItemId,
      schedulingInitiativeId: null,
      schedulingProjectId: null,
      rank: null,
    });
    await this.placeWorkItemAtMedian(transaction, workItemId, null);
  }

  private async moveWorkItemUnderParent(
    transaction: DbTransaction,
    workItemId: string,
    parentId: string,
    currentHierarchy:
      | { parentWorkItemId: string; rank: number | null }
      | undefined,
    priorityContext: typeof workItemPriorityContext.$inferSelect | undefined,
  ): Promise<void> {
    const preservedRank =
      currentHierarchy?.parentWorkItemId === parentId
        ? currentHierarchy.rank
        : null;
    await transaction
      .insert(workItemHierarchy)
      .values({
        childWorkItemId: workItemId,
        parentWorkItemId: parentId,
        rank: preservedRank,
      })
      .onConflictDoUpdate({
        target: workItemHierarchy.childWorkItemId,
        set: { parentWorkItemId: parentId, rank: preservedRank },
      });
    if (currentHierarchy || !priorityContext) return;
    await transaction
      .delete(workItemPriorityContext)
      .where(eq(workItemPriorityContext.workItemId, workItemId));
    await this.writeWorkItemPriorityRanks(
      transaction,
      await this.listPriorityOwnerIds(
        transaction,
        priorityContext.schedulingProjectId,
      ),
    );
  }

  private async appendReparentedEvent(
    transaction: DbTransaction,
    workItemId: string,
    parentId: string | null,
    currentHierarchy:
      | { parentWorkItemId: string; rank: number | null }
      | undefined,
  ): Promise<void> {
    const previousParentId = currentHierarchy?.parentWorkItemId ?? null;
    if (previousParentId === parentId) return;
    await this.appendEvent(transaction, {
      type: "work_item.reparented",
      workItemId,
      data: {
        previousParentId,
        parentId,
        rank:
          currentHierarchy?.parentWorkItemId === parentId
            ? currentHierarchy.rank
            : null,
      },
    });
  }

  private async reparentWorkItemInTransaction(
    transaction: DbTransaction,
    workItemId: string,
    parentId: string | null,
    idempotencyKeyValue: string | undefined,
  ): Promise<void> {
    await this.lockEventSequence(transaction);
    const replayed = await this.replayReparentWorkItem(
      transaction,
      workItemId,
      parentId,
      idempotencyKeyValue,
    );
    if (replayed) return;

    await this.lockGraphMutation(transaction);
    await this.requireStoredWorkItem(transaction, workItemId);
    const [currentHierarchy] = await transaction
      .select({
        parentWorkItemId: workItemHierarchy.parentWorkItemId,
        rank: workItemHierarchy.rank,
      })
      .from(workItemHierarchy)
      .where(eq(workItemHierarchy.childWorkItemId, workItemId))
      .limit(1);
    const [priorityContext] = await transaction
      .select()
      .from(workItemPriorityContext)
      .where(eq(workItemPriorityContext.workItemId, workItemId))
      .limit(1);

    if (parentId === null) {
      await this.moveWorkItemToRoot(
        transaction,
        workItemId,
        currentHierarchy,
        priorityContext !== undefined,
      );
    } else {
      await this.moveWorkItemUnderParent(
        transaction,
        workItemId,
        parentId,
        currentHierarchy,
        priorityContext,
      );
    }
    await this.rejectCycle(transaction);
    await this.appendReparentedEvent(
      transaction,
      workItemId,
      parentId,
      currentHierarchy,
    );
  }

  async addDependency(
    dependency: WorkItemDependency,
    options: IdempotentMutationOptions = {},
  ): Promise<void> {
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    try {
      await this.db.transaction(async (transaction) => {
        await this.lockEventSequence(transaction);
        if (options.idempotencyKey !== undefined) {
          const replayed = await this.beginIdempotentMutation(
            transaction,
            options.idempotencyKey,
            "add-dependency",
            JSON.stringify([
              dependency.dependentWorkItemId,
              dependency.blockerWorkItemId,
            ]),
          );
          if (replayed) return;
        }

        await this.lockGraphMutation(transaction);
        await this.requireStoredWorkItem(
          transaction,
          dependency.dependentWorkItemId,
        );
        await this.requireStoredWorkItem(
          transaction,
          dependency.blockerWorkItemId,
        );
        await transaction.insert(workItemDependency).values(dependency);
        await this.rejectCycle(transaction);
        await this.appendEvent(transaction, {
          type: "dependency.added",
          workItemId: dependency.dependentWorkItemId,
          data: { blockerWorkItemId: dependency.blockerWorkItemId },
        });
      });
    } catch (error) {
      const databaseError = getDatabaseError(error);
      if (databaseError?.code === "23505") {
        throw new WorkGraphError(
          "dependency_already_exists",
          `Dependency ${dependency.dependentWorkItemId} -> ${dependency.blockerWorkItemId} already exists.`,
        );
      }
      if (
        databaseError?.code === "23514" &&
        databaseError.constraint_name ===
          "work_item_dependencies_not_self_check"
      ) {
        throw new WorkGraphError(
          "self_dependency",
          `Work item ${dependency.dependentWorkItemId} cannot depend on itself.`,
        );
      }
      translateForeignKeyError(error, dependency.dependentWorkItemId);
    }
  }

  async removeDependency(
    dependency: WorkItemDependency,
    options: IdempotentMutationOptions = {},
  ): Promise<void> {
    if (options.idempotencyKey !== undefined) {
      requireIdempotencyKey(options.idempotencyKey);
    }

    await this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      if (options.idempotencyKey !== undefined) {
        const replayed = await this.beginIdempotentMutation(
          transaction,
          options.idempotencyKey,
          "remove-dependency",
          JSON.stringify([
            dependency.dependentWorkItemId,
            dependency.blockerWorkItemId,
          ]),
        );
        if (replayed) return;
      }

      await this.lockGraphMutation(transaction);
      const removed = await transaction
        .delete(workItemDependency)
        .where(
          and(
            eq(
              workItemDependency.dependentWorkItemId,
              dependency.dependentWorkItemId,
            ),
            eq(
              workItemDependency.blockerWorkItemId,
              dependency.blockerWorkItemId,
            ),
          ),
        )
        .returning({
          dependentWorkItemId: workItemDependency.dependentWorkItemId,
        });
      if (removed.length === 0) {
        throw new WorkGraphError(
          "dependency_not_found",
          `Dependency ${dependency.dependentWorkItemId} -> ${dependency.blockerWorkItemId} does not exist.`,
        );
      }
      await this.rejectCycle(transaction);
      await this.appendEvent(transaction, {
        type: "dependency.removed",
        workItemId: dependency.dependentWorkItemId,
        data: { blockerWorkItemId: dependency.blockerWorkItemId },
      });
    });
  }

  async releaseWorkItem(
    workItemId: string,
    evidence: CompletionEvidence,
  ): Promise<void> {
    requireCompletionEvidence(evidence);
    await this.terminateWorkItem(workItemId, "released", evidence);
  }

  async cancelWorkItem(workItemId: string): Promise<void> {
    await this.terminateWorkItem(workItemId, "cancelled");
  }

  private async terminateWorkItem(
    workItemId: string,
    lifecycle: TerminalWorkItemState,
    completionEvidence?: CompletionEvidence,
  ): Promise<void> {
    requireIdentifier(workItemId, "invalid_work_item_id");

    await this.db.transaction(async (transaction) => {
      await this.lockEventSequence(transaction);
      const [existing] = await transaction
        .select({ lifecycle: workItem.lifecycle })
        .from(workItem)
        .where(eq(workItem.id, workItemId))
        .limit(1)
        .for("update");
      if (!existing) {
        throw workItemNotFound(workItemId);
      }

      const terminatedAt = await readDatabaseClock(transaction);
      const expiredLeases = await transaction
        .update(lease)
        .set({ endedAt: terminatedAt, outcome: "expired" })
        .where(
          and(
            eq(lease.workItemId, workItemId),
            isNull(lease.endedAt),
            lte(lease.expiresAt, terminatedAt),
          ),
        )
        .returning();

      // Claims serialize on the same row. Check for a lease in a fresh
      // READ COMMITTED statement after acquiring the lock.
      const [currentLease] = await transaction
        .select({ id: lease.id })
        .from(lease)
        .where(and(eq(lease.workItemId, workItemId), isNull(lease.endedAt)))
        .limit(1);
      if (currentLease) {
        throw new WorkGraphError(
          "work_item_has_current_lease",
          `Work item ${workItemId} has a current lease.`,
        );
      }
      if (existing.lifecycle !== "open") {
        throw new WorkGraphError(
          "work_item_already_terminal",
          `Work item ${workItemId} is already ${existing.lifecycle}.`,
        );
      }

      await transaction
        .update(workItem)
        .set({ lifecycle })
        .where(eq(workItem.id, workItemId));
      for (const expiredLease of expiredLeases) {
        await this.appendEvent(transaction, {
          type: "lease.ended",
          workItemId,
          occurredAt: terminatedAt,
          data: {
            leaseId: expiredLease.id,
            epoch: expiredLease.epoch,
            workerId: expiredLease.workerId,
            outcome: expiredLease.outcome,
          },
        });
      }
      await this.appendEvent(transaction, {
        type: "work_item.lifecycle_changed",
        workItemId,
        occurredAt: terminatedAt,
        data: {
          from: "open",
          to: lifecycle,
          ...(lifecycle === "released" && completionEvidence !== undefined
            ? completionEvidence
            : {}),
        },
      });
    });
  }

  private async lockGraphMutation(transaction: DbTransaction): Promise<void> {
    const locked = await transaction
      .select({ id: graphMutationLock.id })
      .from(graphMutationLock)
      .where(eq(graphMutationLock.id, GRAPH_MUTATION_LOCK_ID))
      .for("update");
    if (locked.length !== 1) {
      throw new Error("The global graph mutation lock row is missing.");
    }
  }

  private async appendEvent(
    transaction: DbTransaction,
    input: AppendEventInput,
  ): Promise<void> {
    await transaction.insert(event).values({
      type: input.type,
      workItemId: input.workItemId ?? null,
      data: input.data,
      occurredAt: input.occurredAt,
    });
  }

  private async lockWorkItemAndRequireLease(
    transaction: DbTransaction,
    input: {
      readonly workItemId: string;
      readonly leaseId: string;
      readonly epoch: number;
    },
  ): Promise<{ storedLease: StoredLease; now: Date }> {
    const [lockedWorkItem] = await transaction
      .select({ id: workItem.id })
      .from(workItem)
      .where(eq(workItem.id, input.workItemId))
      .for("update");
    if (!lockedWorkItem) throw workItemNotFound(input.workItemId);

    const now = await readDatabaseClock(transaction);
    const [storedLease] = await transaction
      .select()
      .from(lease)
      .where(
        and(
          eq(lease.id, input.leaseId),
          eq(lease.workItemId, input.workItemId),
          eq(lease.epoch, input.epoch),
          isNull(lease.endedAt),
          gt(lease.expiresAt, now),
        ),
      )
      .limit(1);
    if (!storedLease) throw leaseNotCurrent(input.leaseId, input.epoch);
    return { storedLease, now };
  }

  private async requireStoredNote(
    transaction: DbTransaction,
    noteId: string,
  ): Promise<StoredNote> {
    const [stored] = await transaction
      .select()
      .from(note)
      .where(eq(note.id, noteId))
      .limit(1);
    if (!stored) throw new Error(`Idempotent note ${noteId} is missing.`);
    return stored;
  }

  private async loadKnowledgeScopeGraph(transaction: DbTransaction): Promise<{
    ids: ReadonlySet<string>;
    relationships: readonly KnowledgeScopeRelationship[];
  }> {
    const ids = new Set(
      (
        await transaction
          .select({ id: knowledgeScope.id })
          .from(knowledgeScope)
      ).map(({ id }) => id),
    );
    const relationships = await transaction
      .select({
        parentKnowledgeScopeId:
          knowledgeScopeRelationship.parentKnowledgeScopeId,
        childKnowledgeScopeId:
          knowledgeScopeRelationship.childKnowledgeScopeId,
      })
      .from(knowledgeScopeRelationship);
    return { ids, relationships };
  }

  private async requireStoredAttentionRequest(
    transaction: DbTransaction,
    attentionRequestId: string,
  ): Promise<StoredAttentionRequest> {
    const [stored] = await transaction
      .select()
      .from(attentionRequest)
      .where(eq(attentionRequest.id, attentionRequestId))
      .limit(1);
    if (!stored) {
      throw new Error(
        `Idempotent attention request ${attentionRequestId} is missing.`,
      );
    }
    return stored;
  }

  private async requireStoredAttentionResolution(
    transaction: DbTransaction,
    attentionResolutionId: string,
  ): Promise<StoredAttentionResolution> {
    const [stored] = await transaction
      .select()
      .from(attentionResolution)
      .where(eq(attentionResolution.id, attentionResolutionId))
      .limit(1);
    if (!stored) {
      throw new Error(
        `Idempotent attention resolution ${attentionResolutionId} is missing.`,
      );
    }
    return stored;
  }

  private async requireStoredLease(
    transaction: DbTransaction,
    leaseId: string,
  ): Promise<StoredLease> {
    const [stored] = await transaction
      .select()
      .from(lease)
      .where(eq(lease.id, leaseId))
      .limit(1);
    if (!stored) throw new Error(`Idempotent lease ${leaseId} is missing.`);
    return stored;
  }

  private async requireWorkItemExists(
    database: Db | DbTransaction,
    workItemId: string,
  ): Promise<void> {
    const [stored] = await database
      .select({ id: workItem.id })
      .from(workItem)
      .where(eq(workItem.id, workItemId))
      .limit(1);
    if (!stored) throw workItemNotFound(workItemId);
  }

  private async requireStoredRankedChildren(
    transaction: DbTransaction,
    parentWorkItemId: string,
    childWorkItemIds: readonly string[],
  ): Promise<readonly RankedWorkItem[]> {
    const rows = await transaction
      .select({
        id: workItem.id,
        title: workItem.title,
        lifecycle: workItem.lifecycle,
        expedited: workItem.expedited,
        expediteReason: workItem.expediteReason,
        priorityRank: workItemPriorityContext.rank,
        schedulingInitiativeId:
          workItemPriorityContext.schedulingInitiativeId,
        schedulingProjectId: workItemPriorityContext.schedulingProjectId,
        parentId: workItemHierarchy.parentWorkItemId,
        rank: workItemHierarchy.rank,
      })
      .from(workItem)
      .innerJoin(
        workItemHierarchy,
        eq(workItemHierarchy.childWorkItemId, workItem.id),
      )
      .leftJoin(
        workItemPriorityContext,
        eq(workItemPriorityContext.workItemId, workItem.id),
      )
      .where(
        and(
          eq(workItemHierarchy.parentWorkItemId, parentWorkItemId),
          inArray(workItem.id, [...childWorkItemIds]),
        ),
      )
      .orderBy(workItemHierarchy.rank, workItem.id);
    if (
      rows.length !== childWorkItemIds.length ||
      rows.some(({ rank }) => rank === null)
    ) {
      throw new Error(
        `Idempotent decomposition for ${parentWorkItemId} is incomplete.`,
      );
    }
    return rows.map(({ rank, ...child }) => ({
      workItem: { ...child, rank: rank as number },
      rank: rank as number,
    }));
  }

  private async beginIdempotentMutation(
    transaction: DbTransaction,
    key: string,
    operation: string,
    requestFingerprint: string,
  ): Promise<boolean> {
    const inserted = await transaction
      .insert(idempotencyKey)
      .values({ id: key, operation, requestFingerprint })
      .onConflictDoNothing()
      .returning({ id: idempotencyKey.id });
    if (inserted.length === 1) return false;

    const [receipt] = await transaction
      .select({
        operation: idempotencyKey.operation,
        requestFingerprint: idempotencyKey.requestFingerprint,
      })
      .from(idempotencyKey)
      .where(eq(idempotencyKey.id, key))
      .limit(1);
    if (
      receipt?.operation === operation &&
      receipt.requestFingerprint === requestFingerprint
    ) {
      return true;
    }

    throw new WorkGraphError(
      "idempotency_key_reused",
      `Idempotency key ${key} was already used for a different mutation.`,
    );
  }

  private async loadKnowledgeScopes(
    transaction: DbTransaction,
  ): Promise<readonly KnowledgeScope[]> {
    const rows = await transaction
      .select()
      .from(knowledgeScope)
      .orderBy(knowledgeScope.kind, knowledgeScope.rank, knowledgeScope.id);
    return rows.map(toKnowledgeScope);
  }

  /**
   * Resolve only the work-item lineages that can affect one item's effective
   * priority. The reverse dependency closure stays in PostgreSQL so a point
   * read does not transfer the complete scheduling graph to the worker.
   */
  private async loadPriorityLineageRows(
    transaction: DbTransaction,
    workItemId: string,
  ): Promise<readonly PriorityLineageRow[]> {
    return transaction.execute<PriorityLineageRow>(sql`
      with recursive
        -- Walk from the requested blocker to its dependents. Their children
        -- inherit the wait, even through a closed parent. Only open tickets
        -- donate priority or propagate another dependency.
        reverse_reachable(work_item_id, inherited) as (
          select ${workItemId}::text, false
          union
          select next_item.id, true
          from reverse_reachable reachable
          join work_items source on source.id = reachable.work_item_id
          cross join lateral (
            select dependent_work_item_id as id
            from work_item_dependencies
            where blocker_work_item_id = source.id and source.lifecycle = 'open'
            union all
            select child_work_item_id
            from work_item_hierarchy
            where parent_work_item_id = source.id and reachable.inherited
          ) next_item
        ),
        candidate_lineage(candidate_id, work_item_id, depth) as (
          select reachable.work_item_id, candidate.id, 0
          from reverse_reachable reachable
          inner join work_items candidate
            on candidate.id = reachable.work_item_id
          where not reachable.inherited or candidate.lifecycle = 'open'
          union all
          select
            lineage.candidate_id,
            hierarchy.parent_work_item_id,
            lineage.depth + 1
          from candidate_lineage lineage
          inner join work_item_hierarchy hierarchy
            on hierarchy.child_work_item_id = lineage.work_item_id
        )
      select
        lineage.candidate_id as "candidateId",
        lineage.depth as "depth",
        candidate.id as "id",
        candidate.title as "title",
        candidate.lifecycle as "lifecycle",
        candidate.expedited as "expedited",
        candidate.expedite_reason as "expediteReason",
        hierarchy.parent_work_item_id as "parentId",
        hierarchy.rank as "rank",
        priority.rank as "priorityRank",
        priority.scheduling_initiative_id as "schedulingInitiativeId",
        priority.scheduling_project_id as "schedulingProjectId"
      from candidate_lineage lineage
      inner join work_items candidate on candidate.id = lineage.work_item_id
      left join work_item_hierarchy hierarchy
        on hierarchy.child_work_item_id = candidate.id
      left join work_item_priority_contexts priority
        on priority.work_item_id = candidate.id
      order by lineage.candidate_id, lineage.depth
    `);
  }

  private async loadTicketRanks(
    transaction: DbTransaction,
    ownerIds: readonly string[],
  ): Promise<ReadonlyMap<string, number>> {
    if (ownerIds.length === 0) return new Map();
    const ownerValues = sql.join(
      ownerIds.map((id) => sql`(${id})`),
      sql`, `,
    );
    const rows = await transaction.execute<TicketRankRow>(sql`
      with owners(work_item_id) as (values ${ownerValues})
      select
        owners.work_item_id as "workItemId",
        case
          when priority.rank is not null then (
            select count(*) + 1
            from work_item_priority_contexts peer
            where peer.rank is not null
              and peer.scheduling_project_id is not distinct from priority.scheduling_project_id
              and (
                peer.rank < priority.rank
                or (peer.rank = priority.rank and peer.work_item_id < priority.work_item_id)
              )
          )
          else (
            select floor(count(*) / 2.0) + 1
            from work_item_priority_contexts peer
            where peer.rank is not null
              and peer.scheduling_project_id is not distinct from priority.scheduling_project_id
          )
        end::integer as "ticketRank"
      from owners
      left join work_item_priority_contexts priority
        on priority.work_item_id = owners.work_item_id
    `);
    return new Map(rows.map((row) => [row.workItemId, row.ticketRank]));
  }

  private async findCurrentLease(
    transaction: DbTransaction,
    workItemId: string,
  ): Promise<StoredLease | null> {
    const [current] = await transaction
      .select()
      .from(lease)
      .where(and(eq(lease.workItemId, workItemId), isNull(lease.endedAt)))
      .limit(1);
    return current ?? null;
  }

  private async loadReadinessFacts(
    transaction: DbTransaction,
    workItemId: string,
    lineageIds: readonly string[],
  ): Promise<ReadinessFactsRow> {
    const lineageValues = sql.join(
      lineageIds.map((id) => sql`${id}`),
      sql`, `,
    );
    const [facts] = await transaction.execute<ReadinessFactsRow>(sql`
      select
        clock_timestamp() as "currentTime",
        exists (
          select 1
          from work_item_hierarchy hierarchy
          inner join work_items child
            on child.id = hierarchy.child_work_item_id
          where hierarchy.parent_work_item_id = ${workItemId}
            and child.lifecycle = 'open'
        ) as "hasUnfinishedDirectChildren",
        exists (
          select 1
          from work_item_dependencies dependency
          inner join work_items blocker
            on blocker.id = dependency.blocker_work_item_id
          where dependency.dependent_work_item_id in (${lineageValues})
            and blocker.lifecycle = 'open'
        ) as "hasUnsatisfiedDependencies",
        exists (
          select 1
          from attention_requests request
          left join attention_resolutions resolution
            on resolution.attention_request_id = request.id
          where request.work_item_id = ${workItemId}
            and request.blocking = true
            and resolution.id is null
        ) as "hasUnresolvedBlockingAttention"
    `);
    if (!facts) throw new Error("Reading work-item readiness returned no row.");
    return facts;
  }

  private async requireSelectionScopes(
    transaction: DbTransaction,
    selection: WorkItemSelectionScope,
    invalidCode:
      | "invalid_claim_scope"
      | "invalid_critical_path_scope"
      | "invalid_scheduling_scope",
  ): Promise<void> {
    const seen = new Set<string>();
    for (const { id, kind } of selectionScopeIds(selection)) {
      const key = `${kind}:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const scope = await this.requireStoredKnowledgeScope(transaction, id);
      if (scope.lifecycle !== "active" || scope.kind !== kind) {
        throw new WorkGraphError(
          invalidCode,
          `Knowledge scope ${id} is not an active ${kind}.`,
        );
      }
    }
  }

  private async requireStoredKnowledgeScope(
    transaction: DbTransaction,
    id: string,
  ): Promise<KnowledgeScope> {
    const [stored] = await transaction
      .select()
      .from(knowledgeScope)
      .where(eq(knowledgeScope.id, id))
      .limit(1);
    if (!stored) throw knowledgeScopeNotFound(id);
    return toKnowledgeScope(stored);
  }

  private async requireActiveKnowledgeScope(
    transaction: DbTransaction,
    id: string,
  ): Promise<KnowledgeScope> {
    const scope = await this.requireStoredKnowledgeScope(transaction, id);
    if (scope.lifecycle !== "active") {
      throw new WorkGraphError(
        "invalid_knowledge_scope_lifecycle",
        `Knowledge scope ${id} is archived.`,
      );
    }
    return scope;
  }

  private async requireStoredPriorityContext(
    transaction: DbTransaction,
    workItemId: string,
  ): Promise<typeof workItemPriorityContext.$inferSelect> {
    const [stored] = await transaction
      .select()
      .from(workItemPriorityContext)
      .where(eq(workItemPriorityContext.workItemId, workItemId))
      .limit(1);
    if (!stored) {
      throw new WorkGraphError(
        "invalid_priority_move",
        `Work item ${workItemId} inherits priority from a parent and cannot be moved independently.`,
      );
    }
    return stored;
  }

  private async validateSchedulingScopes(
    transaction: DbTransaction,
    input: Pick<
      WorkItem,
      "schedulingInitiativeId" | "schedulingProjectId"
    >,
  ): Promise<{
    readonly initiativeId: string | null;
    readonly projectId: string | null;
  }> {
    let initiativeId = input.schedulingInitiativeId;
    const projectId = input.schedulingProjectId;

    if (initiativeId !== null) {
      const initiative = await this.requireActiveKnowledgeScope(
        transaction,
        initiativeId,
      );
      if (initiative.kind !== "initiative") {
        throw new WorkGraphError(
          "invalid_scheduling_scope",
          `Knowledge scope ${initiativeId} is not an initiative.`,
        );
      }
    }
    if (projectId !== null) {
      const project = await this.requireActiveKnowledgeScope(
        transaction,
        projectId,
      );
      if (project.kind !== "project") {
        throw new WorkGraphError(
          "invalid_scheduling_scope",
          `Knowledge scope ${projectId} is not a project.`,
        );
      }

      const parents = await transaction
        .select({ id: knowledgeScope.id })
        .from(knowledgeScopeRelationship)
        .innerJoin(
          knowledgeScope,
          eq(
            knowledgeScope.id,
            knowledgeScopeRelationship.parentKnowledgeScopeId,
          ),
        )
        .where(
          and(
            eq(knowledgeScopeRelationship.childKnowledgeScopeId, projectId),
            eq(knowledgeScope.kind, "initiative"),
            eq(knowledgeScope.lifecycle, "active"),
          ),
        )
        .orderBy(knowledgeScope.rank, knowledgeScope.id);

      if (initiativeId === null && parents.length === 1) {
        initiativeId = parents[0]!.id;
      } else if (initiativeId === null && parents.length > 1) {
        throw new WorkGraphError(
          "invalid_scheduling_scope",
          `Project ${projectId} has several initiative parents; choose one scheduling initiative.`,
        );
      } else if (
        initiativeId !== null &&
        !parents.some(({ id }) => id === initiativeId)
      ) {
        throw new WorkGraphError(
          "invalid_scheduling_scope",
          `Project ${projectId} is not linked to scheduling initiative ${initiativeId}.`,
        );
      }
    }

    return { initiativeId, projectId };
  }

  private insertionIndex(
    orderedIds: readonly string[],
    input: PriorityMoveInput,
  ): number {
    if (input.higherThanId === undefined && input.lowerThanId === undefined) {
      throw new WorkGraphError(
        "invalid_priority_move",
        "A priority move requires a higher-than or lower-than anchor.",
      );
    }
    const higherIndex =
      input.higherThanId === undefined
        ? orderedIds.length
        : orderedIds.indexOf(input.higherThanId);
    const lowerIndex =
      input.lowerThanId === undefined
        ? -1
        : orderedIds.indexOf(input.lowerThanId);
    if (
      (input.higherThanId !== undefined && higherIndex < 0) ||
      (input.lowerThanId !== undefined && lowerIndex < 0)
    ) {
      throw new WorkGraphError(
        "invalid_priority_move",
        "Priority anchors must exist in the same contextual ranking.",
      );
    }
    const minimum = lowerIndex + 1;
    const maximum = higherIndex;
    if (minimum > maximum) {
      throw new WorkGraphError(
        "invalid_priority_move",
        "The requested higher-than and lower-than anchors contradict their current order.",
      );
    }
    if (input.lowerThanId === undefined) return maximum;
    if (input.higherThanId === undefined) return minimum;
    return Math.floor((minimum + maximum) / 2);
  }

  private async writeKnowledgeScopeRanks(
    transaction: DbTransaction,
    orderedIds: readonly string[],
  ): Promise<void> {
    if (orderedIds.length === 0) return;
    await transaction
      .update(knowledgeScope)
      .set({ rank: null })
      .where(inArray(knowledgeScope.id, [...orderedIds]));
    for (const [index, id] of orderedIds.entries()) {
      await transaction
        .update(knowledgeScope)
        .set({ rank: (index + 1) * PRIORITY_RANK_GAP })
        .where(eq(knowledgeScope.id, id));
    }
  }

  private async placeKnowledgeScopeAtMedian(
    transaction: DbTransaction,
    id: string,
    kind: KnowledgeScope["kind"],
  ): Promise<void> {
    const rows = await transaction
      .select({ id: knowledgeScope.id, rank: knowledgeScope.rank })
      .from(knowledgeScope)
      .where(
        and(
          eq(knowledgeScope.kind, kind),
          eq(knowledgeScope.lifecycle, "active"),
        ),
      );
    const orderedIds = rows
      .filter((row) => row.id !== id)
      .sort((left, right) =>
        (left.rank ?? Number.MAX_SAFE_INTEGER) -
          (right.rank ?? Number.MAX_SAFE_INTEGER) ||
        left.id.localeCompare(right.id),
      )
      .map(({ id: candidateId }) => candidateId);
    orderedIds.splice(Math.ceil(orderedIds.length / 2), 0, id);
    await this.writeKnowledgeScopeRanks(transaction, orderedIds);
  }

  private async writeWorkItemPriorityRanks(
    transaction: DbTransaction,
    orderedIds: readonly string[],
  ): Promise<void> {
    if (orderedIds.length === 0) return;
    await transaction
      .update(workItemPriorityContext)
      .set({ rank: null })
      .where(inArray(workItemPriorityContext.workItemId, [...orderedIds]));
    for (const [index, id] of orderedIds.entries()) {
      await transaction
        .update(workItemPriorityContext)
        .set({ rank: (index + 1) * PRIORITY_RANK_GAP })
        .where(eq(workItemPriorityContext.workItemId, id));
    }
  }

  private async listPriorityOwnerIds(
    transaction: DbTransaction,
    projectId: string | null,
  ): Promise<string[]> {
    const rows = await transaction
      .select({
        id: workItemPriorityContext.workItemId,
        rank: workItemPriorityContext.rank,
      })
      .from(workItemPriorityContext)
      .where(
        projectId === null
          ? isNull(workItemPriorityContext.schedulingProjectId)
          : eq(workItemPriorityContext.schedulingProjectId, projectId),
      );
    rows.sort(compareStoredRanks);
    return rows.map(({ id }) => id);
  }

  private async placeWorkItemAtMedian(
    transaction: DbTransaction,
    workItemId: string,
    projectId: string | null,
  ): Promise<void> {
    const orderedIds = (
      await this.listPriorityOwnerIds(transaction, projectId)
    ).filter((id) => id !== workItemId);
    orderedIds.splice(Math.ceil(orderedIds.length / 2), 0, workItemId);
    await this.writeWorkItemPriorityRanks(transaction, orderedIds);
  }

  private selectWorkItems(transaction: DbTransaction, filter?: SQL) {
    return transaction
      .select({
        id: workItem.id,
        title: workItem.title,
        lifecycle: workItem.lifecycle,
        expedited: workItem.expedited,
        expediteReason: workItem.expediteReason,
        priorityRank: workItemPriorityContext.rank,
        schedulingInitiativeId:
          workItemPriorityContext.schedulingInitiativeId,
        schedulingProjectId: workItemPriorityContext.schedulingProjectId,
        parentId: workItemHierarchy.parentWorkItemId,
        rank: workItemHierarchy.rank,
      })
      .from(workItem)
      .leftJoin(
        workItemHierarchy,
        eq(workItemHierarchy.childWorkItemId, workItem.id),
      )
      .leftJoin(
        workItemPriorityContext,
        eq(workItemPriorityContext.workItemId, workItem.id),
      )
      .where(filter)
      .orderBy(workItem.createdAt, workItem.id);
  }

  private async loadLineage(transaction: DbTransaction, id: string) {
    const items = await this.selectWorkItems(transaction, sql`${workItem.id} in (
      with recursive lineage(id) as (
        select ${id}::text
        union
        select parent_work_item_id from work_item_hierarchy
        join lineage on child_work_item_id = lineage.id
      )
      select id from lineage
    )`);
    if (items.length === 0) throw workItemNotFound(id);
    return items;
  }

  private async loadSchedulingGraph(
    transaction: DbTransaction,
  ): Promise<WorkGraph> {
    const workItems = await this.selectWorkItems(transaction);
    const dependencies = await transaction
      .select({
        dependentWorkItemId: workItemDependency.dependentWorkItemId,
        blockerWorkItemId: workItemDependency.blockerWorkItemId,
      })
      .from(workItemDependency)
      .orderBy(
        workItemDependency.dependentWorkItemId,
        workItemDependency.blockerWorkItemId,
      );

    return createWorkGraph({ workItems, dependencies });
  }

  private async loadGraph(
    transaction: DbTransaction,
    contextFor?: string,
  ): Promise<WorkGraph> {
    // Context inheritance follows parents only, never dependency edges.
    const schedulingGraph = contextFor === undefined
      ? await this.loadSchedulingGraph(transaction)
      : { workItems: await this.loadLineage(transaction, contextFor), dependencies: [] };
    const ids = contextFor === undefined
      ? undefined
      : schedulingGraph.workItems.map(({ id }) => id);

    const contexts = await transaction
      .select({
        workItemId: workItemContext.workItemId,
        kind: workItemContext.kind,
        content: workItemContext.content,
      })
      .from(workItemContext)
      .where(ids && inArray(workItemContext.workItemId, ids))
      .orderBy(workItemContext.workItemId, workItemContext.kind);
    const architectureDecisions = await transaction
      .select({
        workItemId: workItemArchitectureDecision.workItemId,
        title: workItemArchitectureDecision.title,
        url: workItemArchitectureDecision.url,
        role: workItemArchitectureDecision.role,
      })
      .from(workItemArchitectureDecision)
      .where(ids && inArray(workItemArchitectureDecision.workItemId, ids))
      .orderBy(
        workItemArchitectureDecision.workItemId,
        workItemArchitectureDecision.url,
      );
    const references = await transaction
      .select({
        workItemId: workItemReference.workItemId,
        title: workItemReference.title,
        url: workItemReference.url,
      })
      .from(workItemReference)
      .where(ids && inArray(workItemReference.workItemId, ids))
      .orderBy(workItemReference.workItemId, workItemReference.url);
    const pullRequests = (
      await transaction
        .select({
          repository: pullRequest.repository,
          number: pullRequest.number,
          url: pullRequest.url,
          headSha: pullRequest.headSha,
          acceptedHeadSha: pullRequest.acceptedHeadSha,
          mergeCommitSha: pullRequest.mergeCommitSha,
          state: pullRequest.state,
          draft: pullRequest.draft,
          mergeability: pullRequest.mergeability,
          reviewDecision: pullRequest.reviewDecision,
          checkSummary: pullRequest.checkSummary,
          changedPaths: pullRequest.changedPaths,
          deliveryMetadataSourceRevision:
            pullRequest.deliveryMetadataSourceRevision,
          observedAt: pullRequest.observedAt,
        })
        .from(pullRequest)
        .where(ids && sql`exists (
          select 1 from ${workItemPullRequest}
          where ${workItemPullRequest.repository} = ${pullRequest.repository}
            and ${workItemPullRequest.number} = ${pullRequest.number}
            and ${inArray(workItemPullRequest.workItemId, ids)}
        )`)
        .orderBy(pullRequest.repository, pullRequest.number)
    ).map(
      ({
        observedAt,
        changedPaths,
        deliveryMetadataSourceRevision,
        ...snapshot
      }) => ({
      ...snapshot,
      observedAt: observedAt.toISOString(),
      ...(changedPaths === null ? {} : { changedPaths }),
      ...(deliveryMetadataSourceRevision === null
        ? {}
        : { deliveryMetadataSourceRevision }),
      }),
    );
    const workItemPullRequests = await transaction
      .select({
        workItemId: workItemPullRequest.workItemId,
        repository: workItemPullRequest.repository,
        number: workItemPullRequest.number,
        role: workItemPullRequest.role,
      })
      .from(workItemPullRequest)
      .where(ids && inArray(workItemPullRequest.workItemId, ids))
      .orderBy(
        workItemPullRequest.workItemId,
        workItemPullRequest.repository,
        workItemPullRequest.number,
      );

    return createWorkGraph({
      ...schedulingGraph,
      contexts,
      architectureDecisions,
      references,
      pullRequests,
      workItemPullRequests,
    });
  }

  private async requireCompletionCandidateEvaluation(
    transaction: DbTransaction,
    id: string,
  ): Promise<StoredCompletionCandidateEvaluation> {
    const [stored] = await transaction
      .select()
      .from(completionCandidateEvaluation)
      .where(eq(completionCandidateEvaluation.id, id))
      .limit(1);
    if (!stored) {
      throw new Error(`Completion candidate evaluation ${id} is missing.`);
    }
    return {
      ...stored,
      reasons: stored.reasons as readonly CompletionCandidateReason[],
      evaluatedAt: stored.evaluatedAt.toISOString(),
    };
  }

  private async requireStoredPullRequest(
    transaction: DbTransaction,
    repository: string,
    number: number,
  ): Promise<PullRequestSnapshot> {
    const [stored] = await transaction
      .select({
        repository: pullRequest.repository,
        number: pullRequest.number,
        url: pullRequest.url,
        headSha: pullRequest.headSha,
        acceptedHeadSha: pullRequest.acceptedHeadSha,
        mergeCommitSha: pullRequest.mergeCommitSha,
        state: pullRequest.state,
        draft: pullRequest.draft,
        mergeability: pullRequest.mergeability,
        reviewDecision: pullRequest.reviewDecision,
        checkSummary: pullRequest.checkSummary,
        changedPaths: pullRequest.changedPaths,
        deliveryMetadataSourceRevision:
          pullRequest.deliveryMetadataSourceRevision,
        observedAt: pullRequest.observedAt,
      })
      .from(pullRequest)
      .where(
        and(
          eq(pullRequest.repository, repository),
          eq(pullRequest.number, number),
        ),
      )
      .limit(1);
    if (!stored) {
      throw new WorkGraphError(
        "pull_request_not_found",
        `Pull request ${repository}#${number} does not exist.`,
      );
    }
    const { changedPaths, deliveryMetadataSourceRevision, ...snapshot } = stored;
    return {
      ...snapshot,
      observedAt: stored.observedAt.toISOString(),
      ...(changedPaths === null ? {} : { changedPaths }),
      ...(deliveryMetadataSourceRevision === null
        ? {}
        : { deliveryMetadataSourceRevision }),
    };
  }

  private async requireGraphWorkItem(
    transaction: DbTransaction,
    workItemId: string,
  ): Promise<WorkItem> {
    const [item] = await this.selectWorkItems(
      transaction,
      eq(workItem.id, workItemId),
    );
    if (!item) throw workItemNotFound(workItemId);
    return item;
  }

  private async lockGraphSnapshot(transaction: DbTransaction): Promise<void> {
    const locked = await transaction
      .select({ id: graphMutationLock.id })
      .from(graphMutationLock)
      .where(eq(graphMutationLock.id, GRAPH_MUTATION_LOCK_ID))
      .for("share");
    if (locked.length !== 1) {
      throw new Error("The global graph mutation lock row is missing.");
    }
  }

  private async lockEventSequence(transaction: DbTransaction): Promise<void> {
    const locked = await transaction
      .select({ id: graphMutationLock.id })
      .from(graphMutationLock)
      .where(eq(graphMutationLock.id, EVENT_SEQUENCE_LOCK_ID))
      .for("update");
    if (locked.length !== 1) {
      throw new Error("The event sequence lock row is missing.");
    }
  }

  private async findClaimableWorkItemId(
    transaction: DbTransaction,
    requestedWorkItemId?: string,
    scope: WorkItemSelectionScope = {},
  ): Promise<string | null> {
    let candidateIds: readonly string[];
    if (requestedWorkItemId === undefined) {
      await transaction.execute(sql`set local jit = off`);
      const rows = await transaction.execute<{ id: string }>(
        claimCandidatesQuery(workItemSelectionWhere(scope, "queue")),
      );
      candidateIds = rows.map(({ id }) => id);
    } else {
      candidateIds = [requestedWorkItemId];
    }

    for (const candidateId of candidateIds) {
      const [candidate] = await transaction
        .select({ id: workItem.id })
        .from(workItem)
        .where(
          claimableWorkItemWhere(
            candidateId,
            {
              allowStaleRecovery: requestedWorkItemId !== undefined,
              requireNoLeaseHistory: requestedWorkItemId === undefined,
            },
          ),
        )
        .limit(1)
        .for("update", { of: workItem, skipLocked: true });
      if (!candidate) continue;

      // A concurrent claimant can commit between predicate evaluation and row
      // locking. Recheck in a new READ COMMITTED statement after the lock is
      // held, then move on if it is no longer eligible.
      const [stillClaimable] = await transaction
        .select({ id: workItem.id })
        .from(workItem)
        .where(
          claimableWorkItemWhere(
            candidate.id,
            {
              allowStaleRecovery: requestedWorkItemId !== undefined,
              requireNoLeaseHistory: requestedWorkItemId === undefined,
            },
          ),
        )
        .limit(1);
      if (stillClaimable) return candidate.id;
    }

    if (requestedWorkItemId !== undefined) {
      await this.requireStoredWorkItem(transaction, requestedWorkItemId);
    }
    return null;
  }

  private async requireStoredWorkItem(
    transaction: DbTransaction,
    workItemId: string,
  ): Promise<void> {
    const stored = await transaction
      .select({ id: workItem.id })
      .from(workItem)
      .where(eq(workItem.id, workItemId))
      .limit(1);
    if (stored.length === 0) {
      throw workItemNotFound(workItemId);
    }
  }

  private async rejectCycle(transaction: DbTransaction): Promise<void> {
    const [result] = await transaction.execute<GraphCycleRow>(graphCycleQuery);
    if (result?.hasCycle === true) {
      throw new WorkGraphError(
        "graph_cycle",
        "The change creates a waits-for cycle.",
      );
    }
  }
}

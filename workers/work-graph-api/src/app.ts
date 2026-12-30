import type { ReadCache } from "./read-cache";
import { createHash } from "node:crypto";
import {
  createRoute,
  type Hook,
  OpenAPIHono,
} from "@hono/zod-openapi";
import type { Env } from "hono";
import { routePath } from "hono/route";
import {
  type ArchiveKnowledgeScopeInput,
  type AssignCompletionPolicyInput,
  type AttentionRequestReadModel,
  type ClaimWorkItemInput,
  type CompletionPolicyEvaluationResult,
  type CreateAttentionRequestInput,
  type CreateAttentionRequestResult,
  type CreateNoteInput,
  type CreatePostReleaseNoteInput,
  classifyRetryableDatabaseFailure,
  type DatabaseQueryMetrics,
  type DecomposeClaimedWorkItemInput,
  type DecomposeClaimedWorkItemResult,
  type EvaluateCompletionCandidateInput,
  type IdempotentMutationOptions,
  type KnowledgeScopeRelationshipCursor,
  type ListAttentionRequestsInput,
  type ListDeliveryRecoveriesInput,
  type ListEventsInput,
  type ListKnowledgeScopeRelationshipsInput,
  type ListKnowledgeScopesInput,
  type ListWorkItemDeliveryEvidenceInput,
  type ListWorkItemDependenciesInput,
  type ListWorkItemLeasesInput,
  type ListWorkItemNotesInput,
  type ListWorkItemPageInput,
  type PriorityMoveInput,
  type ProjectCriticalPathInput,
  type PutDeliveryTargetOverrideInput,
  type RenewLeaseInput,
  type ResolveAttentionRequestInput,
  type ResolveAttentionRequestResult,
  type RetryableDatabaseFailure,
  type StoredAttentionRequest,
  type StoredAttentionResolution,
  type StoredCompletionCandidateEvaluation,
  type StoredDeliveryRecoveryDelivery,
  type StoredEvent,
  type StoredLease,
  type StoredNote,
  type StoredWorkItemDeliveryEvidence,
  type TerminateClaimedWorkItemInput,
  type TerminateClaimedWorkItemResult,
  type WORK_GRAPH_EVENT_TYPES,
  type WorkItemDependencyCursor,
  type WorkItemReadModel,
  type WorkItemSchedulingScopeInput,
} from "work-graph-db";
import {
  ARCHITECTURE_DECISION_ROLES,
  COMPLETION_CANDIDATE_REASONS,
  type CompletionPolicyRevision,
  type CriticalPathProjection,
  DELIVERY_ACTION_KINDS,
  DELIVERY_EVIDENCE_KINDS,
  DELIVERY_EVIDENCE_STATES,
  DELIVERY_RECOVERY_DELIVERY_KINDS,
  DELIVERY_RECOVERY_FALLBACKS,
  type DeliveryActionRequest,
  type DeliveryRecoveryDelivery,
  type DeliveryRecoveryRecord,
  EVIDENCE_CORRELATION_KINDS,
  type GeneratedDeliveryMetadataRevision,
  KNOWLEDGE_SCOPE_KINDS,
  KNOWLEDGE_SCOPE_LIFECYCLES,
  type KnowledgeScope,
  type KnowledgeScopeInput,
  type KnowledgeScopeRelationship,
  LEASE_OUTCOMES,
  MAX_CRITICAL_PATH_BLOCKING_PATHS,
  MAX_CRITICAL_PATH_NODES,
  type NewWorkItemInput,
  normalizeWorkItemSelectionScope,
  PULL_REQUEST_CHECK_SUMMARIES,
  PULL_REQUEST_MERGEABILITIES,
  PULL_REQUEST_REVIEW_DECISIONS,
  PULL_REQUEST_ROLES,
  PULL_REQUEST_STATES,
  type PullRequestSnapshot,
  type RepositoryCompletionPolicyDefaultRevision,
  type ResolvedWorkItemContext,
  WORK_ITEM_CONTEXT_KINDS,
  WORK_ITEM_LIFECYCLES,
  WORK_STAGES,
  WorkGraphError,
  type WorkItem,
  type WorkItemArchitectureDecision,
  type WorkItemArchitectureDecisionIdentity,
  type WorkItemContext,
  type WorkItemDependency,
  type WorkItemPullRequest,
  type WorkItemReference,
  type WorkItemSelectionScope,
} from "work-graph-domain";
import { z } from "zod";
import {
  type WorkGraphAuthorityProfile,
  type WorkGraphAuthorizer,
  workGraphActionForRequest,
  workGraphAuthorizer,
} from "./authorization";
import { handleWorkGraphMcpRequest } from "./mcp";

const MAX_IDENTIFIER_LENGTH = 200;
const MAX_TITLE_LENGTH = 10_000;
const MAX_LEASE_DURATION_SECONDS = 86_400;
const MAX_DECOMPOSITION_CHILDREN = 100;
const MAX_DECOMPOSITION_DEPENDENCIES = 1_000;
const MAX_UNBLOCKED_WORK_ITEMS = 10_000;
const DEFAULT_LIST_LIMIT = 50;
const MAX_URL_LENGTH = 2_048;

const selectionScopeFrom = (
  input: WorkItemSelectionScope,
): WorkItemSelectionScope => normalizeWorkItemSelectionScope(input);
const MAX_RELATIONSHIP_CURSOR_LENGTH = 4_096;
const MAX_METADATA_CURSOR_LENGTH = 4_096;
const MAX_INT32 = 2_147_483_647;
const MAX_CRITICAL_PATH_EDGES = 5_000;

const assignmentEvaluationId = (
  workItemId: string,
  policyId: string,
  policyRevision: number,
  assignedAt: string,
): string => {
  const bytes = createHash("sha256")
    .update(JSON.stringify([workItemId, policyId, policyRevision, assignedAt]))
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const WORK_ITEM_EVENT_TYPES = [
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
  "lease.claimed",
  "lease.ended",
  "lease.renewed",
  "note.created",
  "pull_request.delivery_targets_resolved",
  "pull_request.linked",
  "reference.put",
  "work_item.created",
  "work_item.decomposed",
  "work_item.expedited",
  "work_item.priority_moved",
  "work_item.lifecycle_changed",
  "work_item.reparented",
  "work_item.scheduling_scope_changed",
  "work_item.unexpedited",
] as const satisfies readonly (typeof WORK_GRAPH_EVENT_TYPES)[number][];
const workItemEventTypes = new Set<string>(WORK_ITEM_EVENT_TYPES);
const CREDENTIAL_FREE_HTTP_URL_PATTERN =
  /^[hH][tT][tT][pP][sS]?:\/\/(?![^/?#]*@)/;

const identifierSchema = z.string().trim().min(1).max(MAX_IDENTIFIER_LENGTH);
const leaseIdSchema = z.uuid().max(36);
const leaseEpochSchema = z
  .number()
  .int()
  .min(1)
  .max(2_147_483_647)
  .openapi({ format: "int32" });
const leaseDurationSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_LEASE_DURATION_SECONDS)
  .openapi({ format: "int32" });
const childRankSchema = z
  .number()
  .int()
  .min(1)
  .max(2_147_483_647)
  .openapi({ format: "int32" });
const timestampSchema = z.iso.datetime().max(30);
const idempotencyHeadersSchema = z.object({
  "idempotency-key": z.uuid().max(36).optional().openapi({
    description:
      "Client-generated mutation ID. Reusing it with the same request replays the committed effect. Reusing it for different input returns a conflict.",
  }),
});

const errorSchema = z
  .object({
    error: z.object({
      code: z.string().min(1).max(100),
      message: z.string().min(1).max(500),
      requestId: z.string().min(1).max(128).optional(),
      details: z
        .array(
          z.object({
            path: z.array(z.union([z.string().max(200), z.number()])).max(20),
            message: z.string().max(500),
          }),
        )
        .max(100)
        .optional(),
    }),
  })
  .openapi("Error");

const leaseSchema = z
  .object({
    id: leaseIdSchema,
    workItemId: identifierSchema,
    workerId: identifierSchema,
    epoch: leaseEpochSchema,
    acquiredAt: timestampSchema,
    expiresAt: timestampSchema,
    endedAt: z.union([timestampSchema, z.null()]),
    outcome: z.union([z.enum(LEASE_OUTCOMES), z.null()]),
  })
  .openapi("Lease");

const storedWorkItemSchema = z
  .object({
    id: identifierSchema,
    title: z.string().min(1).max(MAX_TITLE_LENGTH),
    lifecycle: z.enum(WORK_ITEM_LIFECYCLES),
    parentId: z.union([identifierSchema, z.null()]),
    rank: z.union([childRankSchema, z.null()]),
    priorityRank: z.union([childRankSchema, z.null()]),
    schedulingInitiativeId: z.union([identifierSchema, z.null()]),
    schedulingProjectId: z.union([identifierSchema, z.null()]),
    expedited: z.boolean(),
    expediteReason: z.union([
      z.string().trim().min(1).max(MAX_TITLE_LENGTH),
      z.null(),
    ]),
  })
  .openapi("StoredWorkItem");
const workItemPrioritySchema = z
  .object({
    initiativeRank: childRankSchema,
    projectRank: childRankSchema,
    ticketRank: childRankSchema,
    expedited: z.boolean(),
    effectiveExpedited: z.boolean(),
    donatedFromWorkItemId: z.union([identifierSchema, z.null()]),
  })
  .openapi("WorkItemPriority");
const workItemSchema = storedWorkItemSchema
  .extend({
    priority: workItemPrioritySchema,
    stage: z.enum(WORK_STAGES),
    currentLease: z.union([leaseSchema, z.null()]),
  })
  .openapi("WorkItem");

const workItemListSchema = z
  .object({
    items: z.array(workItemSchema).max(100),
    nextCursor: z.union([identifierSchema, z.null()]),
  })
  .openapi("WorkItemList");
const criticalPathInclusionReasonSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("target_outcome") }),
    z.object({
      kind: z.literal("decomposition_child"),
      fromWorkItemId: identifierSchema,
    }),
    z.object({
      kind: z.literal("dependency_blocker"),
      fromWorkItemId: identifierSchema,
      dependencyDeclaredByWorkItemId: identifierSchema,
    }),
  ])
  .openapi("CriticalPathInclusionReason");
const criticalPathNodeSchema = z
  .object({
    item: storedWorkItemSchema,
    stage: z.enum(WORK_STAGES),
    claimable: z.boolean(),
    priority: workItemPrioritySchema,
    inclusionReasons: z
      .array(criticalPathInclusionReasonSchema)
      .min(1)
      .max(MAX_CRITICAL_PATH_EDGES + 1),
  })
  .openapi("CriticalPathNode");
const criticalPathEdgeSchema = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("decomposition"),
      fromWorkItemId: identifierSchema,
      toWorkItemId: identifierSchema,
    }),
    z.object({
      kind: z.literal("dependency"),
      fromWorkItemId: identifierSchema,
      toWorkItemId: identifierSchema,
      dependencyDeclaredByWorkItemId: identifierSchema,
    }),
  ])
  .openapi("CriticalPathEdge");
const criticalPathPathSchema = z
  .array(identifierSchema)
  .min(1)
  .max(MAX_CRITICAL_PATH_NODES)
  .openapi("CriticalPathWorkItemPath");
const criticalPathParallelBranchSchema = z
  .object({
    workItemId: identifierSchema,
    stage: z.enum(WORK_STAGES),
    claimable: z.boolean(),
    targetWorkItemIds: z
      .array(identifierSchema)
      .max(MAX_CRITICAL_PATH_NODES),
    paths: z
      .array(criticalPathPathSchema)
      .max(MAX_CRITICAL_PATH_BLOCKING_PATHS),
  })
  .openapi("CriticalPathParallelBranch");
const criticalPathProjectionSchema = z
  .object({
    targetOutcomeIds: z.array(identifierSchema).max(MAX_CRITICAL_PATH_NODES),
    nodes: z.array(criticalPathNodeSchema).max(MAX_CRITICAL_PATH_NODES),
    edges: z.array(criticalPathEdgeSchema).max(MAX_CRITICAL_PATH_EDGES),
    blockingPaths: z
      .array(criticalPathPathSchema)
      .max(MAX_CRITICAL_PATH_BLOCKING_PATHS),
    readyLeafIds: z.array(identifierSchema).max(MAX_CRITICAL_PATH_NODES),
    blockingAttentionIds: z
      .array(identifierSchema)
      .max(MAX_CRITICAL_PATH_NODES),
    parallelBranches: z
      .array(criticalPathParallelBranchSchema)
      .max(MAX_CRITICAL_PATH_NODES),
  })
  .openapi("CriticalPathProjection");
const knowledgeScopeUrlSchema = z
  .url()
  .max(MAX_URL_LENGTH)
  .regex(CREDENTIAL_FREE_HTTP_URL_PATTERN)
  .openapi({ format: "uri" });
const knowledgeScopeSchema = z
  .object({
    id: identifierSchema,
    kind: z.enum(KNOWLEDGE_SCOPE_KINDS),
    title: z.string().min(1).max(MAX_TITLE_LENGTH),
    canonicalUrl: knowledgeScopeUrlSchema,
    markdownUrl: knowledgeScopeUrlSchema,
    sourceRevision: z.union([identifierSchema, z.null()]),
    lifecycle: z.enum(KNOWLEDGE_SCOPE_LIFECYCLES),
    archiveReason: z.union([
      z.string().min(1).max(MAX_TITLE_LENGTH),
      z.null(),
    ]),
    rank: z.union([childRankSchema, z.null()]),
  })
  .openapi("KnowledgeScope");
const contextUrlSchema = z
  .url()
  .max(MAX_URL_LENGTH)
  .regex(CREDENTIAL_FREE_HTTP_URL_PATTERN)
  .openapi({ format: "uri" });
const inheritanceDepthSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_INT32)
  .openapi({ format: "int32" });
const commitShaSchema = z.string().max(40).regex(/^[0-9a-f]{40}$/);
const workItemTextContextSchema = z.object({
  workItemId: identifierSchema,
  kind: z.enum(WORK_ITEM_CONTEXT_KINDS),
  content: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
});
const workItemArchitectureDecisionSchema = z.object({
  workItemId: identifierSchema,
  kind: z.literal("architecture_decision"),
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  url: contextUrlSchema,
  role: z.enum(ARCHITECTURE_DECISION_ROLES),
});
const pullRequestSnapshotSchema = z
  .object({
    repository: identifierSchema,
    number: z.number().int().min(1).max(MAX_INT32).openapi({ format: "int32" }),
    url: contextUrlSchema,
    headSha: commitShaSchema,
    acceptedHeadSha: z.union([commitShaSchema, z.null()]),
    mergeCommitSha: z.union([commitShaSchema, z.null()]),
    state: z.enum(PULL_REQUEST_STATES),
    draft: z.boolean(),
    mergeability: z.enum(PULL_REQUEST_MERGEABILITIES),
    reviewDecision: z.union([
      z.enum(PULL_REQUEST_REVIEW_DECISIONS),
      z.null(),
    ]),
    checkSummary: z.enum(PULL_REQUEST_CHECK_SUMMARIES),
    changedPaths: z.array(z.string().trim().min(1).max(1_024)).max(3_000).optional(),
    deliveryMetadataSourceRevision: identifierSchema.optional(),
    observedAt: timestampSchema,
  })
  .openapi("PullRequestSnapshot");
const resolvedPullRequestSchema = z
  .object({
    kind: z.literal("pull_request"),
    role: z.enum(PULL_REQUEST_ROLES),
    pullRequest: pullRequestSnapshotSchema,
    sourceWorkItemId: identifierSchema,
    inheritanceDepth: inheritanceDepthSchema,
  })
  .openapi("ResolvedPullRequest");
const deliveryEvidenceSchema = z
  .object({
    id: z.uuid().max(36),
    deliveryProvider: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    deliveryExternalId: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    provider: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    externalId: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    repository: identifierSchema,
    commitSha: commitShaSchema,
    kind: z.enum(DELIVERY_EVIDENCE_KINDS),
    state: z.enum(DELIVERY_EVIDENCE_STATES),
    name: z.union([z.string().trim().min(1).max(MAX_TITLE_LENGTH), z.null()]),
    environment: z.union([
      z.string().trim().min(1).max(MAX_TITLE_LENGTH),
      z.null(),
    ]),
    sourceUrl: contextUrlSchema,
    providerObservedAt: timestampSchema,
    ingestedAt: timestampSchema,
    correlationKind: z.enum(EVIDENCE_CORRELATION_KINDS),
    pullRequestRepository: z.union([identifierSchema, z.null()]),
    pullRequestNumber: z.union([
      z.number().int().min(1).max(MAX_INT32).openapi({ format: "int32" }),
      z.null(),
    ]),
    current: z.boolean(),
    projectedAt: z.union([timestampSchema, z.null()]),
  })
  .openapi("DeliveryEvidence");
const completionCandidateSchema = z
  .object({
    id: z.uuid().max(36),
    workItemId: identifierSchema,
    policyId: identifierSchema,
    policyRevision: z
      .number()
      .int()
      .min(1)
      .max(MAX_INT32)
      .openapi({ format: "int32" }),
    candidate: z.boolean(),
    reasons: z
      .array(z.enum(COMPLETION_CANDIDATE_REASONS))
      .max(COMPLETION_CANDIDATE_REASONS.length),
    evidenceObservationIds: z.array(z.uuid().max(36)).max(1_000),
    evaluatedAt: timestampSchema,
  })
  .openapi("CompletionCandidate");
const completionPolicyRevisionSchema = z
  .object({
    policyId: identifierSchema,
    revision: z
      .number()
      .int()
      .min(1)
      .max(MAX_INT32)
      .openapi({ format: "int32" }),
    requiredCiNames: z.array(z.string().trim().min(1).max(MAX_TITLE_LENGTH)).min(1).max(100),
    productionEnvironments: z.array(z.string().trim().min(1).max(MAX_TITLE_LENGTH)).min(1).max(100),
    automaticRelease: z.boolean(),
    createdAt: timestampSchema,
  })
  .openapi("CompletionPolicyRevision");
const completionPolicyRevisionPathSchema = z.object({
  policyId: identifierSchema,
  revision: z.coerce.number().int().min(1).max(MAX_INT32).openapi({ format: "int32" }),
});
const repositoryCompletionPolicyDefaultRevisionSchema = z
  .object({
    repository: z
      .string()
      .max(MAX_IDENTIFIER_LENGTH)
      .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u),
    revision: z.number().int().min(1).max(MAX_INT32).openapi({ format: "int32" }),
    policyId: identifierSchema,
    policyRevision: z
      .number()
      .int()
      .min(1)
      .max(MAX_INT32)
      .openapi({ format: "int32" }),
    enabled: z.boolean(),
    createdAt: timestampSchema,
  })
  .openapi("RepositoryCompletionPolicyDefaultRevision");
const repositoryCompletionPolicyDefaultRevisionPathSchema = z.object({
  owner: z
    .string()
    .max(MAX_IDENTIFIER_LENGTH)
    .regex(/^[A-Za-z0-9_.-]+$/u),
  repository: z
    .string()
    .max(MAX_IDENTIFIER_LENGTH)
    .regex(/^[A-Za-z0-9_.-]+$/u),
  revision: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_INT32)
    .openapi({ format: "int32" }),
});
const putRepositoryCompletionPolicyDefaultRevisionBodySchema =
  repositoryCompletionPolicyDefaultRevisionSchema
    .omit({
      repository: true,
      revision: true,
    })
    .extend({ enabled: z.boolean().default(true) });
const putCompletionPolicyRevisionBodySchema = completionPolicyRevisionSchema.omit({
  policyId: true,
  revision: true,
}).extend({ automaticRelease: z.boolean().default(false) });
const workItemCompletionPolicySchema = z
  .object({
    workItemId: identifierSchema,
    policyId: identifierSchema,
    policyRevision: z.number().int().min(1).max(MAX_INT32).openapi({ format: "int32" }),
    assignedAt: timestampSchema,
  })
  .openapi("WorkItemCompletionPolicy");
const putWorkItemCompletionPolicyBodySchema = workItemCompletionPolicySchema.omit({
  workItemId: true,
});
const generatedDeliveryTargetSchema = z
  .object({
    id: identifierSchema,
    projectId: identifierSchema,
    repository: z
      .string()
      .max(MAX_IDENTIFIER_LENGTH)
      .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u),
    sourcePaths: z
      .array(
        z
          .object({
            path: z.string().trim().min(1).max(1_024),
            mode: z.enum(["exclusive", "shared"]),
            subjects: z.array(identifierSchema).max(1_000),
          })
          .strict(),
      )
      .min(1)
      .max(1_000),
    subjects: z.array(identifierSchema).max(1_000),
    sharedHostId: z.union([identifierSchema, z.null()]),
    requiredCiNames: z.array(z.string().trim().min(1).max(500)).min(1).max(100),
    productionEnvironments: z
      .array(z.string().trim().min(1).max(500))
      .min(1)
      .max(100),
  })
  .strict()
  .openapi("GeneratedDeliveryTarget");
const deliveryMetadataPathSchema = z.object({
  owner: z.string().max(MAX_IDENTIFIER_LENGTH).regex(/^[A-Za-z0-9_.-]+$/u),
  repository: z
    .string()
    .max(MAX_IDENTIFIER_LENGTH)
    .regex(/^[A-Za-z0-9_.-]+$/u),
  sourceRevision: identifierSchema,
});
const putDeliveryMetadataBodySchema = z
  .object({
    targets: z.array(generatedDeliveryTargetSchema).min(1).max(1_000),
    createdAt: timestampSchema,
  })
  .strict();
const putDeliveryTargetOverrideBodySchema = z
  .object({
    targetIds: z.array(identifierSchema).min(1).max(100),
    updatedAt: timestampSchema,
  })
  .strict();
const deliveryActionRequestSchema = z
  .object({
    id: z.uuid().max(36),
    workItemId: identifierSchema,
    kind: z.enum(DELIVERY_ACTION_KINDS),
    provider: z.literal("github"),
    evidenceKind: z.enum(["pull_request", "deployment"]),
    evidenceExternalId: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    repository: z
      .string()
      .max(MAX_IDENTIFIER_LENGTH)
      .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u),
    commitSha: commitShaSchema,
    policyId: identifierSchema,
    policyRevision: z
      .number()
      .int()
      .min(1)
      .max(MAX_INT32)
      .openapi({ format: "int32" }),
    initiatingSessionId: z.union([identifierSchema, z.null()]),
    unavailableSessionFallback: z.enum(DELIVERY_RECOVERY_FALLBACKS),
    requestedAt: timestampSchema,
  })
  .openapi("DeliveryActionRequest");
const deliveryRecoveryEvidenceSchema = z.object({
  provider: z.string().trim().min(1).max(MAX_IDENTIFIER_LENGTH),
  externalId: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  repository: z
    .string()
    .max(MAX_IDENTIFIER_LENGTH)
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u),
  commitSha: commitShaSchema,
  kind: z.enum(["pull_request", "deployment"]),
  state: z.enum(["failure", "cancelled"]),
  sourceUrl: contextUrlSchema,
  observedAt: timestampSchema,
});
const deliveryRecoverySchema = z
  .object({
    id: z.uuid().max(36),
    workItemId: identifierSchema,
    actionRequestId: z.uuid().max(36),
    actionResultId: z.uuid().max(36),
    initiatingSessionId: z.union([identifierSchema, z.null()]),
    unavailableSessionFallback: z.enum(DELIVERY_RECOVERY_FALLBACKS),
    attentionRequestId: z.uuid().max(36),
    createdAt: timestampSchema,
    resolvedAt: z.union([timestampSchema, z.null()]),
    evidence: deliveryRecoveryEvidenceSchema,
  })
  .openapi("DeliveryRecovery");
const deliveryRecoveryListSchema = z
  .object({
    items: z.array(deliveryRecoverySchema).max(100),
    nextCursor: z.union([z.uuid().max(36), z.null()]),
  })
  .openapi("DeliveryRecoveryList");
const deliveryRecoveryDeliverySchema = z
  .object({
    id: z.uuid().max(36),
    recoveryId: z.uuid().max(36),
    kind: z.enum(DELIVERY_RECOVERY_DELIVERY_KINDS),
    targetSessionId: z.union([identifierSchema, z.null()]),
    reservedAt: timestampSchema,
  })
  .openapi("DeliveryRecoveryDelivery");
const workItemContextRecordSchema = z
  .union([workItemTextContextSchema, workItemArchitectureDecisionSchema])
  .openapi("WorkItemContextRecord");
const resolvedWorkItemContextSchema = z
  .union([
    workItemTextContextSchema
      .omit({ workItemId: true })
      .extend({
        sourceWorkItemId: identifierSchema,
        inheritanceDepth: inheritanceDepthSchema,
      }),
    workItemArchitectureDecisionSchema
      .omit({ workItemId: true })
      .extend({
        sourceWorkItemId: identifierSchema,
        inheritanceDepth: inheritanceDepthSchema,
      }),
    z.object({
      kind: z.enum(["project", "initiative"]),
      scope: knowledgeScopeSchema,
      sourceWorkItemId: identifierSchema,
      inheritanceDepth: inheritanceDepthSchema,
    }),
    z.object({
      kind: z.literal("reference"),
      title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
      url: contextUrlSchema,
      sourceWorkItemId: identifierSchema,
      inheritanceDepth: inheritanceDepthSchema,
    }),
    resolvedPullRequestSchema,
    z.object({
      kind: z.literal("delivery_evidence"),
      evidence: deliveryEvidenceSchema,
      sourceWorkItemId: identifierSchema,
      inheritanceDepth: inheritanceDepthSchema,
    }),
  ])
  .openapi("ResolvedWorkItemContext");
const resolvedWorkItemContextListSchema = z
  .object({ items: z.array(resolvedWorkItemContextSchema).max(1_000) })
  .openapi("ResolvedWorkItemContextList");
const workItemReferenceSchema = z
  .object({
    workItemId: identifierSchema,
    title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    url: contextUrlSchema,
  })
  .openapi("WorkItemReference");
const workItemPullRequestSchema = z
  .object({
    workItemId: identifierSchema,
    repository: identifierSchema,
    number: z.number().int().min(1).max(MAX_INT32).openapi({ format: "int32" }),
    role: z.enum(PULL_REQUEST_ROLES),
  })
  .openapi("WorkItemPullRequest");
const resolvedPullRequestListSchema = z
  .object({ items: z.array(resolvedPullRequestSchema).max(1_000) })
  .openapi("ResolvedPullRequestList");
const deliveryEvidenceListSchema = z
  .object({
    items: z.array(deliveryEvidenceSchema).max(100),
    nextCursor: z.union([z.uuid().max(36), z.null()]),
  })
  .openapi("DeliveryEvidenceList");
const completionCandidateResponseSchema = z
  .object({ candidate: z.union([completionCandidateSchema, z.null()]) })
  .openapi("CompletionCandidateResponse");
const workItemDetailsSchema = workItemSchema
  .extend({
    deliveryEvidence: deliveryEvidenceListSchema,
    completionCandidate: z.union([completionCandidateSchema, z.null()]),
  })
  .openapi("WorkItemDetails");
const knowledgeScopeListSchema = z
  .object({
    items: z.array(knowledgeScopeSchema).max(100),
    nextCursor: z.union([identifierSchema, z.null()]),
  })
  .openapi("KnowledgeScopeList");
const knowledgeScopeRelationshipSchema = z
  .object({
    parentKnowledgeScopeId: identifierSchema,
    childKnowledgeScopeId: identifierSchema,
  })
  .openapi("KnowledgeScopeRelationship");
const knowledgeScopeRelationshipListSchema = z
  .object({
    items: z.array(knowledgeScopeRelationshipSchema).max(100),
    nextCursor: z.union([
      z.string().min(1).max(MAX_RELATIONSHIP_CURSOR_LENGTH),
      z.null(),
    ]),
  })
  .openapi("KnowledgeScopeRelationshipList");
const workItemDependencySchema = z
  .object({
    dependentWorkItemId: identifierSchema,
    blockerWorkItemId: identifierSchema,
  })
  .openapi("WorkItemDependency");
const noteSchema = z
  .object({
    id: z.uuid().max(36),
    workItemId: identifierSchema,
    kind: z.enum(["work", "post_release"]),
    leaseId: z.union([leaseIdSchema, z.null()]),
    author: identifierSchema,
    content: z.string().min(1).max(MAX_TITLE_LENGTH),
    createdAt: timestampSchema,
  })
  .openapi("WorkItemNote");
const noteListSchema = z
  .object({
    items: z.array(noteSchema).max(100),
    nextCursor: z.union([z.uuid().max(36), z.null()]),
  })
  .openapi("WorkItemNoteList");
const eventSchema = z
  .object({
    sequence: z
      .number()
      .int()
      .min(1)
      .max(MAX_INT32)
      .openapi({ format: "int32" }),
    type: z.enum(WORK_ITEM_EVENT_TYPES),
    workItemId: z.union([identifierSchema, z.null()]),
    data: z.record(z.string(), z.unknown()),
    occurredAt: timestampSchema,
  })
  .openapi("WorkItemEvent");
const eventListSchema = z
  .object({
    items: z.array(eventSchema).max(100),
    nextCursor: z.union([
      z.number().int().min(1).max(MAX_INT32).openapi({ format: "int32" }),
      z.null(),
    ]),
  })
  .openapi("WorkItemEventList");
const dependencyListSchema = z
  .object({
    items: z.array(workItemDependencySchema).max(100),
    nextCursor: z.union([
      z.string().min(1).max(MAX_METADATA_CURSOR_LENGTH),
      z.null(),
    ]),
  })
  .openapi("WorkItemDependencyList");
const leaseListSchema = z
  .object({
    items: z.array(leaseSchema).max(100),
    nextCursor: z.union([
      z.number().int().min(1).max(MAX_INT32).openapi({ format: "int32" }),
      z.null(),
    ]),
  })
  .openapi("WorkItemLeaseList");
const attentionRequestSchema = z
  .object({
    id: z.uuid().max(36),
    workItemId: identifierSchema,
    requestingLeaseId: z.union([leaseIdSchema, z.null()]),
    deliveryRecoveryId: z.union([z.uuid().max(36), z.null()]),
    deliveryResolutionId: z.union([z.uuid().max(36), z.null()]),
    kind: z.string().min(1).max(100),
    question: z.string().min(1).max(MAX_TITLE_LENGTH),
    note: z.union([
      z.string().min(1).max(MAX_TITLE_LENGTH),
      z.null(),
    ]),
    blocking: z.boolean(),
    createdAt: timestampSchema,
  })
  .openapi("AttentionRequest");
const attentionResolutionSchema = z
  .object({
    id: z.uuid().max(36),
    attentionRequestId: z.uuid().max(36),
    resolution: z.string().min(1).max(MAX_TITLE_LENGTH),
    createdAt: timestampSchema,
  })
  .openapi("AttentionResolution");
const attentionRequestReadSchema = attentionRequestSchema
  .extend({ resolution: z.union([attentionResolutionSchema, z.null()]) })
  .openapi("AttentionRequestReadModel");
const attentionRequestListSchema = z
  .object({
    items: z.array(attentionRequestReadSchema).max(100),
    nextCursor: z.union([z.uuid().max(36), z.null()]),
  })
  .openapi("AttentionRequestList");
const attentionRequestResponseSchema = z
  .object({
    attentionRequest: attentionRequestSchema,
    endedLease: z.union([leaseSchema, z.null()]),
    workItem: workItemSchema,
  })
  .openapi("AttentionRequestResponse");
const attentionResolutionResponseSchema = z
  .object({
    resolution: attentionResolutionSchema,
    workItem: workItemSchema,
  })
  .openapi("AttentionResolutionResponse");
const leaseWithWorkItemSchema = z
  .object({ lease: leaseSchema, workItem: workItemSchema })
  .openapi("LeaseWithWorkItem");
const releaseResponseSchema = leaseWithWorkItemSchema
  .extend({
    unblockedWorkItemIds: z
      .array(identifierSchema)
      .max(MAX_UNBLOCKED_WORK_ITEMS)
      .openapi({
        description:
          "Open work items whose derived stage changed from blocked to ready because of this release.",
      }),
  })
  .openapi("ReleaseResponse");
const claimResponseSchema = leaseWithWorkItemSchema
  .extend({ context: z.array(resolvedWorkItemContextSchema).max(1_000) })
  .openapi("ClaimResponse");
const leaseResponseSchema = z
  .object({ lease: leaseSchema })
  .openapi("LeaseResponse");

const repeatedScopeIdsSchema = z
  .preprocess(
    (value) => (typeof value === "string" ? [value] : value),
    z.array(identifierSchema).max(100),
  )
  .openapi({
    description: "Repeat the query parameter to select more than one scope.",
    param: { explode: true, style: "form" },
  });
const repeatedParentTitlesSchema = z
  .preprocess(
    (value) => (typeof value === "string" ? [value] : value),
    z.array(z.string().trim().min(1).max(MAX_TITLE_LENGTH)).max(100),
  )
  .openapi({
    description:
      "Repeat the query parameter to select more than one exact ticket title, ignoring case.",
    param: { explode: true, style: "form" },
  });
const deprecatedInitiativeIdSchema = identifierSchema.optional().openapi({
  deprecated: true,
  description:
    "Deprecated one-item alias for includeInitiativeIds.",
});
const deprecatedProjectIdSchema = identifierSchema.optional().openapi({
  deprecated: true,
  description: "Deprecated one-item alias for includeProjectIds.",
});

const listWorkItemsQuerySchema = z.object({
  stage: z.enum(WORK_STAGES).optional(),
  includeInitiativeIds: repeatedScopeIdsSchema.optional(),
  excludeInitiativeIds: repeatedScopeIdsSchema.optional(),
  includeParentTitles: repeatedParentTitlesSchema.optional(),
  excludeParentTitles: repeatedParentTitlesSchema.optional(),
  includeProjectIds: repeatedScopeIdsSchema.optional(),
  excludeProjectIds: repeatedScopeIdsSchema.optional(),
  initiativeId: deprecatedInitiativeIdSchema,
  projectId: deprecatedProjectIdSchema,
  parentId: identifierSchema.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(DEFAULT_LIST_LIMIT)
    .openapi({ format: "int32" }),
  cursor: identifierSchema.optional(),
});
const getCriticalPathQuerySchema = z
  .object({
    includeInitiativeIds: repeatedScopeIdsSchema.optional(),
    excludeInitiativeIds: repeatedScopeIdsSchema.optional(),
    includeParentTitles: repeatedParentTitlesSchema.optional(),
    excludeParentTitles: repeatedParentTitlesSchema.optional(),
    includeProjectIds: repeatedScopeIdsSchema.optional(),
    excludeProjectIds: repeatedScopeIdsSchema.optional(),
    initiativeId: deprecatedInitiativeIdSchema,
    projectId: deprecatedProjectIdSchema,
    rootWorkItemId: identifierSchema.optional(),
  })
  .refine(
    ({
      excludeInitiativeIds,
      excludeParentTitles,
      excludeProjectIds,
      includeInitiativeIds,
      includeParentTitles,
      includeProjectIds,
      initiativeId,
      projectId,
      rootWorkItemId,
    }) =>
      rootWorkItemId === undefined ||
      (initiativeId === undefined &&
        projectId === undefined &&
        includeInitiativeIds === undefined &&
        excludeInitiativeIds === undefined &&
        includeParentTitles === undefined &&
        excludeParentTitles === undefined &&
        includeProjectIds === undefined &&
        excludeProjectIds === undefined),
    {
      message: "rootWorkItemId cannot be combined with scope filters",
      path: ["rootWorkItemId"],
    },
  );
const listAttentionRequestsQuerySchema = z.object({
  workItemId: identifierSchema.optional(),
  state: z.enum(["all", "unresolved", "resolved"]).default("unresolved"),
  blocking: z.enum(["true", "false"]).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(DEFAULT_LIST_LIMIT)
    .openapi({ format: "int32" }),
  cursor: z.uuid().max(36).optional(),
});
const metadataPageLimitSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(100)
  .default(DEFAULT_LIST_LIMIT)
  .openapi({ format: "int32" });
const listWorkItemNotesQuerySchema = z.object({
  limit: metadataPageLimitSchema,
  cursor: z.uuid().max(36).optional(),
});
const listWorkItemEventsQuerySchema = z
  .object({
    type: z.enum(WORK_ITEM_EVENT_TYPES).optional(),
    lifecycle: z.enum(["released", "cancelled"]).optional(),
    limit: metadataPageLimitSchema,
    afterSequence: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_INT32)
      .openapi({ format: "int32" })
      .optional(),
  })
  .refine(
    ({ lifecycle, type }) =>
      lifecycle === undefined || type === "work_item.lifecycle_changed",
    {
      message:
        "lifecycle requires type work_item.lifecycle_changed",
      path: ["lifecycle"],
    },
  );
const listWorkItemDependenciesQuerySchema = z.object({
  limit: metadataPageLimitSchema,
  cursor: z.string().min(1).max(MAX_METADATA_CURSOR_LENGTH).optional(),
});
const listWorkItemLeasesQuerySchema = z.object({
  limit: metadataPageLimitSchema,
  afterEpoch: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_INT32)
    .openapi({ format: "int32" })
    .optional(),
});
const listKnowledgeScopesQuerySchema = z.object({
  kind: z.enum(KNOWLEDGE_SCOPE_KINDS).optional(),
  includeArchived: z.enum(["true"]).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(DEFAULT_LIST_LIMIT)
    .openapi({ format: "int32" }),
  cursor: identifierSchema.optional(),
});
const listKnowledgeScopeRelationshipsQuerySchema = z.object({
  includeArchived: z.enum(["true"]).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(DEFAULT_LIST_LIMIT)
    .openapi({ format: "int32" }),
  cursor: z
    .string()
    .min(1)
    .max(MAX_RELATIONSHIP_CURSOR_LENGTH)
    .optional(),
});
const workItemParamsSchema = z.object({ workItemId: identifierSchema });
const listWorkItemEvidenceQuerySchema = z.object({
  currentOnly: z.enum(["true"]).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(DEFAULT_LIST_LIMIT)
    .openapi({ format: "int32" }),
  cursor: z.uuid().max(36).optional(),
});
const listDeliveryRecoveriesQuerySchema = z.object({
  initiatingSessionId: identifierSchema.optional(),
  workItemId: identifierSchema.optional(),
  includeResolved: z.enum(["true"]).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(DEFAULT_LIST_LIMIT)
    .openapi({ format: "int32" }),
  cursor: z.uuid().max(36).optional(),
});
const deliveryRecoveryParamsSchema = z.object({
  recoveryId: z.uuid().max(36),
});
const reserveDeliveryRecoveryBodySchema = deliveryRecoveryDeliverySchema
  .omit({ recoveryId: true })
  .strict();
const knowledgeScopeParamsSchema = z.object({
  knowledgeScopeId: identifierSchema,
});
const leaseParamsSchema = z.object({ leaseId: leaseIdSchema });
const attentionRequestParamsSchema = z.object({
  attentionRequestId: z.uuid().max(36),
});
const createWorkItemBodySchema = z
  .object({
    id: identifierSchema,
    title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    parentId: z.union([identifierSchema, z.null()]).optional(),
    schedulingInitiativeId: z
      .union([identifierSchema, z.null()])
      .optional(),
    schedulingProjectId: z.union([identifierSchema, z.null()]).optional(),
  })
  .strict();
const putWorkItemContextBodySchema = z.union([
  workItemTextContextSchema.omit({ workItemId: true }).strict(),
  workItemArchitectureDecisionSchema.omit({ workItemId: true }).strict(),
]);
const deleteWorkItemArchitectureDecisionBodySchema =
  workItemArchitectureDecisionSchema
    .pick({ url: true })
    .strict();
const workItemArchitectureDecisionIdentitySchema =
  workItemArchitectureDecisionSchema
    .pick({ workItemId: true, url: true })
    .openapi("WorkItemArchitectureDecisionIdentity");
const putWorkItemReferenceBodySchema = workItemReferenceSchema
  .omit({ workItemId: true })
  .strict();
const refreshPullRequestBodySchema = pullRequestSnapshotSchema
  .extend({
    acceptedHeadSha: pullRequestSnapshotSchema.shape.acceptedHeadSha
      .optional()
      .default(null),
    mergeCommitSha: pullRequestSnapshotSchema.shape.mergeCommitSha
      .optional()
      .default(null),
  })
  .strict();
const putWorkItemPullRequestBodySchema = workItemPullRequestSchema
  .omit({ workItemId: true })
  .strict();
const putKnowledgeScopeBodySchema = knowledgeScopeSchema
  .omit({
    id: true,
    lifecycle: true,
    archiveReason: true,
    rank: true,
  })
  .extend({
    sourceRevision: z.union([identifierSchema, z.null()]).optional(),
  })
  .strict();
const archiveKnowledgeScopeBodySchema = z
  .object({
    reason: z.string().min(1).max(MAX_TITLE_LENGTH),
  })
  .strict();
const priorityMoveBodySchema = z.union([
  z
    .object({
      higherThanId: identifierSchema,
      lowerThanId: identifierSchema.optional(),
    })
    .strict(),
  z
    .object({
      higherThanId: identifierSchema.optional(),
      lowerThanId: identifierSchema,
    })
    .strict(),
]);
const expediteWorkItemBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  })
  .strict();
const knowledgeScopeRelationshipBodySchema =
  knowledgeScopeRelationshipSchema.strict();
const dependencyBodySchema = workItemDependencySchema.strict();
const createNoteBodySchema = z
  .object({
    id: z.uuid().max(36),
    leaseId: leaseIdSchema,
    epoch: leaseEpochSchema,
    content: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  })
  .strict();
const createPostReleaseNoteBodySchema = z
  .object({
    id: z.uuid().max(36),
    author: identifierSchema,
    content: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  })
  .strict();
const createAttentionRequestBodySchema = z
  .object({
    id: z.uuid().max(36),
    workItemId: identifierSchema,
    leaseId: leaseIdSchema,
    epoch: leaseEpochSchema,
    kind: z.string().trim().min(1).max(100),
    question: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    note: z.string().trim().min(1).max(MAX_TITLE_LENGTH).optional(),
    blocking: z.boolean().default(true),
  })
  .strict();
const resolveAttentionRequestBodySchema = z
  .object({
    id: z.uuid().max(36),
    resolution: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  })
  .strict();
const createLeaseBodySchema = z.union([
  z
    .object({
      workerId: identifierSchema,
      leaseDurationSeconds: leaseDurationSchema,
      workItemId: identifierSchema,
    })
    .strict(),
  z
    .object({
      workerId: identifierSchema,
      leaseDurationSeconds: leaseDurationSchema,
      includeInitiativeIds: z.array(identifierSchema).max(100).optional(),
      excludeInitiativeIds: z.array(identifierSchema).max(100).optional(),
      includeParentTitles: z
        .array(z.string().trim().min(1).max(MAX_TITLE_LENGTH))
        .max(100)
        .optional(),
      excludeParentTitles: z
        .array(z.string().trim().min(1).max(MAX_TITLE_LENGTH))
        .max(100)
        .optional(),
      includeProjectIds: z.array(identifierSchema).max(100).optional(),
      excludeProjectIds: z.array(identifierSchema).max(100).optional(),
      initiativeId: deprecatedInitiativeIdSchema,
      projectId: deprecatedProjectIdSchema,
      parentId: identifierSchema.optional(),
    })
    .strict(),
]);
const putWorkItemSchedulingScopeBodySchema = z
  .object({
    schedulingInitiativeId: z.union([identifierSchema, z.null()]),
    schedulingProjectId: z.union([identifierSchema, z.null()]),
  })
  .strict();
const putWorkItemParentBodySchema = z
  .object({ parentId: z.union([identifierSchema, z.null()]) })
  .strict();
const renewLeaseBodySchema = z
  .object({
    epoch: leaseEpochSchema,
    leaseDurationSeconds: leaseDurationSchema,
  })
  .strict();
const terminateWorkItemBodySchema = z
  .object({ leaseId: leaseIdSchema, epoch: leaseEpochSchema })
  .strict();
const releaseWorkItemBodySchema = terminateWorkItemBodySchema
  .extend({
    mergeEvidence: z
      .string()
      .trim()
      .min(1)
      .max(MAX_TITLE_LENGTH)
      .regex(/\S/),
    deploymentEvidence: z
      .string()
      .trim()
      .min(1)
      .max(MAX_TITLE_LENGTH)
      .regex(/\S/),
  })
  .strict();
const decompositionChildSchema = z
  .object({
    id: identifierSchema,
    title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    rank: childRankSchema,
  })
  .strict();
const decompositionClaimSchema = z
  .object({
    workItemId: identifierSchema,
    leaseId: leaseIdSchema,
    leaseDurationSeconds: leaseDurationSchema,
  })
  .strict();
const createDecompositionBodySchema = z
  .object({
    leaseId: leaseIdSchema,
    epoch: leaseEpochSchema,
    children: z
      .array(decompositionChildSchema)
      .min(1)
      .max(MAX_DECOMPOSITION_CHILDREN),
    dependencies: z
      .array(dependencyBodySchema)
      .max(MAX_DECOMPOSITION_DEPENDENCIES)
      .optional(),
    claim: decompositionClaimSchema.optional(),
  })
  .strict();

const decompositionResponseSchema = z
  .object({
    parent: workItemSchema,
    children: z
      .array(
        z.object({
          rank: childRankSchema,
          workItem: workItemSchema,
        }),
      )
      .max(MAX_DECOMPOSITION_CHILDREN),
    dependencies: z
      .array(workItemDependencySchema)
      .max(MAX_DECOMPOSITION_DEPENDENCIES),
    endedLease: leaseSchema,
    claimedLease: z.union([leaseSchema, z.null()]),
  })
  .openapi("WorkItemDecomposition");

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: errorSchema } },
});
const retryableDatabaseErrorResponse = {
  ...errorResponse("Database request can be retried after a transient failure"),
  headers: {
    "Retry-After": {
      description: "Seconds until the request may be retried",
      schema: {
        type: "string" as const,
        pattern: "^[1-9][0-9]*$",
        maxLength: 10,
      },
    },
    "X-Request-Id": {
      description: "Request correlation identifier",
      schema: { type: "string" as const, minLength: 1, maxLength: 128 },
    },
  },
};
const standardErrors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Cloudflare Access authentication required"),
  403: errorResponse("Cloudflare Access denied the request"),
  404: errorResponse("Resource not found"),
  409: errorResponse("Request conflicts with current Work Graph state"),
  422: errorResponse("Request validation failed"),
  500: errorResponse("Unexpected server error"),
  503: retryableDatabaseErrorResponse,
};
const accessSecurity = [
  { cloudflareAccessClientId: [], cloudflareAccessClientSecret: [] },
];

const listWorkItemsRoute = createRoute({
  method: "get",
  path: "/api/work-items",
  operationId: "listWorkItems",
  summary: "List work items with their derived stage",
  description:
    "Returns one bounded page in global priority order. Scope arrays use repeated query parameters. Values within one inclusion dimension are alternatives, initiative, project, and parent-title filters must all match, and exclusions win. Parent titles match the candidate ticket or any ancestor by exact title without regard to case. Empty inclusion arrays impose no restriction. Optional stage and direct-parent filters preserve priority order. The singular initiativeId and projectId parameters remain deprecated one-item inclusion aliases. Pass nextCursor to continue after the last observed item without offset drift during lease transitions.",
  tags: ["work-items"],
  security: accessSecurity,
  request: { query: listWorkItemsQuerySchema },
  responses: {
    200: {
      description: "Work items in deterministic priority order",
      content: { "application/json": { schema: workItemListSchema } },
    },
    ...standardErrors,
  },
});

const getCriticalPathRoute = createRoute({
  method: "get",
  path: "/api/critical-path",
  operationId: "getCriticalPath",
  summary: "Project the current delivery-critical path",
  description:
    "Returns one deterministic, bounded projection for global open roots, selected scopes, or one explicit root work item. Scope arrays use repeated query parameters. Values within one inclusion dimension are alternatives, initiative, project, and parent-title filters must all match, and exclusions win. Parent titles match the candidate ticket or any ancestor by exact title without regard to case. Exclusions remove matching targets but retain cross-scope blockers required by included outcomes. The singular initiativeId and projectId parameters remain deprecated one-item inclusion aliases. An explicit root cannot be combined with scope filters. Projections are limited to 1,000 nodes, 5,000 edges, and 5,000 blocking paths; larger projections return a conflict instead of a partial graph.",
  tags: ["work-items"],
  security: accessSecurity,
  request: { query: getCriticalPathQuerySchema },
  responses: {
    200: {
      description:
        "Critical-path targets, included nodes and edges, blocking paths, and claimable parallel branches",
      content: {
        "application/json": { schema: criticalPathProjectionSchema },
      },
    },
    ...standardErrors,
  },
});

const listKnowledgeScopesRoute = createRoute({
  method: "get",
  path: "/api/knowledge-scopes",
  operationId: "listKnowledgeScopes",
  summary: "List knowledge-scope mirrors",
  description:
    "Returns active initiative and project mirrors in stable source-key order. The optional kind filter does not change that order. Set includeArchived=true for an audit view.",
  tags: ["knowledge-scopes"],
  security: accessSecurity,
  request: { query: listKnowledgeScopesQuerySchema },
  responses: {
    200: {
      description: "Knowledge scopes in stable source-key order",
      content: { "application/json": { schema: knowledgeScopeListSchema } },
    },
    ...standardErrors,
  },
});

const getKnowledgeScopeRoute = createRoute({
  method: "get",
  path: "/api/knowledge-scopes/{knowledgeScopeId}",
  operationId: "getKnowledgeScope",
  summary: "Read a knowledge-scope mirror",
  description:
    "Returns the current source snapshot and scheduling fields for one stable source key.",
  tags: ["knowledge-scopes"],
  security: accessSecurity,
  request: { params: knowledgeScopeParamsSchema },
  responses: {
    200: {
      description: "Current knowledge-scope mirror",
      content: { "application/json": { schema: knowledgeScopeSchema } },
    },
    ...standardErrors,
  },
});

const putKnowledgeScopeRoute = createRoute({
  method: "put",
  path: "/api/knowledge-scopes/{knowledgeScopeId}",
  operationId: "putKnowledgeScope",
  summary: "Create or replace a knowledge-scope mirror",
  description:
    "Uses the stable public source key as the resource ID. Replacing a mirror updates its source snapshot without changing relationship identity.",
  tags: ["knowledge-scopes"],
  security: accessSecurity,
  request: {
    params: knowledgeScopeParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: putKnowledgeScopeBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Knowledge scope created, replaced, or replayed",
      content: { "application/json": { schema: knowledgeScopeSchema } },
    },
    ...standardErrors,
  },
});

const archiveKnowledgeScopeRoute = createRoute({
  method: "post",
  path: "/api/knowledge-scopes/{knowledgeScopeId}/archival",
  operationId: "archiveKnowledgeScope",
  summary: "Archive a knowledge-scope mirror",
  description:
    "Removes a scope from active scheduling and priority order while retaining its source snapshot, relationships, and historical work-item context. Open work must move or terminate first.",
  tags: ["knowledge-scopes"],
  security: accessSecurity,
  request: {
    params: knowledgeScopeParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: archiveKnowledgeScopeBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "Knowledge scope archived or matching mutation replayed",
      content: { "application/json": { schema: knowledgeScopeSchema } },
    },
    ...standardErrors,
  },
});

const restoreKnowledgeScopeRoute = createRoute({
  method: "delete",
  path: "/api/knowledge-scopes/{knowledgeScopeId}/archival",
  operationId: "restoreKnowledgeScope",
  summary: "Restore an archived knowledge-scope mirror",
  description:
    "Returns an archived scope to active scheduling at the median position for its kind.",
  tags: ["knowledge-scopes"],
  security: accessSecurity,
  request: {
    params: knowledgeScopeParamsSchema,
    headers: idempotencyHeadersSchema,
  },
  responses: {
    200: {
      description: "Knowledge scope restored or matching mutation replayed",
      content: { "application/json": { schema: knowledgeScopeSchema } },
    },
    ...standardErrors,
  },
});

const moveKnowledgeScopePriorityRoute = createRoute({
  method: "post",
  path: "/api/knowledge-scopes/{knowledgeScopeId}/priority-moves",
  operationId: "moveKnowledgeScopePriority",
  summary: "Move a knowledge scope within its priority list",
  description:
    "Places an initiative among initiatives or a project among projects using relative anchors. The service owns numeric ranks.",
  tags: ["knowledge-scopes"],
  security: accessSecurity,
  request: {
    params: knowledgeScopeParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: priorityMoveBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Knowledge scope moved or matching mutation replayed",
      content: { "application/json": { schema: knowledgeScopeSchema } },
    },
    ...standardErrors,
  },
});

const listKnowledgeScopeRelationshipsRoute = createRoute({
  method: "get",
  path: "/api/knowledge-scope-relationships",
  operationId: "listKnowledgeScopeRelationships",
  summary: "List knowledge-scope relationships",
  description:
    "Returns a bounded page of directed parent-to-child edges between active scopes in stable order. Set includeArchived=true for an audit view. Pass nextCursor unchanged to continue.",
  tags: ["knowledge-scopes"],
  security: accessSecurity,
  request: { query: listKnowledgeScopeRelationshipsQuerySchema },
  responses: {
    200: {
      description: "Knowledge-scope relationships",
      content: {
        "application/json": { schema: knowledgeScopeRelationshipListSchema },
      },
    },
    ...standardErrors,
  },
});

const createKnowledgeScopeRelationshipRoute = createRoute({
  method: "post",
  path: "/api/knowledge-scope-relationships",
  operationId: "createKnowledgeScopeRelationship",
  summary: "Add a knowledge-scope relationship",
  description:
    "Adds one parent-to-child edge after rejecting missing scopes, duplicates, self-links, and cycles.",
  tags: ["knowledge-scopes"],
  security: accessSecurity,
  request: {
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: knowledgeScopeRelationshipBodySchema },
      },
    },
  },
  responses: {
    201: {
      description: "Knowledge-scope relationship added or replayed",
      content: {
        "application/json": { schema: knowledgeScopeRelationshipSchema },
      },
    },
    ...standardErrors,
  },
});

const deleteKnowledgeScopeRelationshipRoute = createRoute({
  method: "delete",
  path: "/api/knowledge-scope-relationships",
  operationId: "deleteKnowledgeScopeRelationship",
  summary: "Remove a knowledge-scope relationship",
  description:
    "Removes one parent-to-child edge without deleting either scope mirror.",
  tags: ["knowledge-scopes"],
  security: accessSecurity,
  request: {
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: knowledgeScopeRelationshipBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "Knowledge-scope relationship removed or replayed",
      content: {
        "application/json": { schema: knowledgeScopeRelationshipSchema },
      },
    },
    ...standardErrors,
  },
});

const getWorkItemRoute = createRoute({
  method: "get",
  path: "/api/work-items/{workItemId}",
  operationId: "getWorkItem",
  summary: "Read a work item with its derived stage",
  description:
    "Returns stored lifecycle data together with the current derived operational stage and lease.",
  tags: ["work-items"],
  security: accessSecurity,
  request: { params: workItemParamsSchema },
  responses: {
    200: {
      description: "Current work-item projection",
      content: { "application/json": { schema: workItemSchema } },
    },
    ...standardErrors,
  },
});

const getWorkItemDetailsRoute = createRoute({
  method: "get",
  path: "/api/work-items/{workItemId}/details",
  operationId: "getWorkItemDetails",
  summary: "Read the details shown for a work item",
  description:
    "Returns the current work-item projection, current delivery evidence, and latest completion candidacy in one request. The standalone projections remain available for callers that need independent pagination or refresh cycles.",
  tags: ["work-items"],
  security: accessSecurity,
  request: { params: workItemParamsSchema },
  responses: {
    200: {
      description: "Current work-item details",
      content: { "application/json": { schema: workItemDetailsSchema } },
    },
    ...standardErrors,
  },
});

const listWorkItemEvidenceRoute = createRoute({
  method: "get",
  path: "/api/work-items/{workItemId}/evidence",
  operationId: "listWorkItemEvidence",
  summary: "List delivery evidence for a work item",
  description:
    "Returns immutable evidence correlated through the work item's pull requests. Each record identifies whether it is the current provider projection. Set currentOnly=true for claim context and pass nextCursor unchanged to continue.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    query: listWorkItemEvidenceQuerySchema,
  },
  responses: {
    200: {
      description: "Delivery evidence in stable observation-ID order",
      content: { "application/json": { schema: deliveryEvidenceListSchema } },
    },
    ...standardErrors,
  },
});

const getWorkItemCompletionCandidateRoute = createRoute({
  method: "get",
  path: "/api/work-items/{workItemId}/completion-candidate",
  operationId: "getWorkItemCompletionCandidate",
  summary: "Read the current completion candidacy",
  description:
    "Returns the latest immutable completion evaluation and its policy revision, or null when the work item has not been evaluated.",
  tags: ["work-items"],
  security: accessSecurity,
  request: { params: workItemParamsSchema },
  responses: {
    200: {
      description: "Current completion-candidate projection",
      content: {
        "application/json": { schema: completionCandidateResponseSchema },
      },
    },
    ...standardErrors,
  },
});

const putCompletionPolicyRevisionRoute = createRoute({
  method: "put",
  path: "/api/completion-policies/{policyId}/revisions/{revision}",
  operationId: "putCompletionPolicyRevision",
  summary: "Create an immutable completion-policy revision",
  description:
    "Stores one owner-controlled set of required CI names and production environments. Reusing the same ID and revision with different contents is rejected.",
  tags: ["completion-policies"],
  security: accessSecurity,
  request: {
    params: completionPolicyRevisionPathSchema,
    body: { required: true, content: { "application/json": { schema: putCompletionPolicyRevisionBodySchema } } },
  },
  responses: {
    200: { description: "Policy revision created or matched", content: { "application/json": { schema: completionPolicyRevisionSchema } } },
    ...standardErrors,
  },
});

const putRepositoryCompletionPolicyDefaultRevisionRoute = createRoute({
  method: "put",
  path: "/api/github/repositories/{owner}/{repository}/completion-policy-defaults/{revision}",
  operationId: "putRepositoryCompletionPolicyDefaultRevision",
  summary: "Create an immutable repository completion-policy default",
  description:
    "Stores one versioned owner selection for unassigned work linked to implementation pull requests in the repository. A later disabled revision pauses automatic default assignment.",
  tags: ["completion-policies", "pull-requests"],
  security: accessSecurity,
  request: {
    params: repositoryCompletionPolicyDefaultRevisionPathSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: putRepositoryCompletionPolicyDefaultRevisionBodySchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: "Repository completion-policy default created or matched",
      content: {
        "application/json": {
          schema: repositoryCompletionPolicyDefaultRevisionSchema,
        },
      },
    },
    ...standardErrors,
  },
});

const putWorkItemCompletionPolicyRoute = createRoute({
  method: "put",
  path: "/api/work-items/{workItemId}/completion-policy",
  operationId: "putWorkItemCompletionPolicy",
  summary: "Assign a completion policy and evaluate current evidence",
  description:
    "Assigns an existing immutable policy revision to a work item and immediately evaluates evidence already correlated to its implementation pull requests.",
  tags: ["completion-policies", "work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    body: { required: true, content: { "application/json": { schema: putWorkItemCompletionPolicyBodySchema } } },
  },
  responses: {
    200: { description: "Policy assigned", content: { "application/json": { schema: workItemCompletionPolicySchema } } },
    ...standardErrors,
  },
});

const putDeliveryMetadataRevisionRoute = createRoute({
  method: "put",
  path: "/api/github/repositories/{owner}/{repository}/delivery-metadata-revisions/{sourceRevision}",
  operationId: "putDeliveryMetadataRevision",
  summary: "Create an immutable generated delivery-metadata revision",
  description:
    "Stores Copier-compiled target IDs, path bindings, subjects, CI names, and production environments at one catalog source revision.",
  tags: ["completion-policies", "pull-requests"],
  security: accessSecurity,
  request: {
    params: deliveryMetadataPathSchema,
    body: {
      required: true,
      content: { "application/json": { schema: putDeliveryMetadataBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Delivery metadata revision created or matched",
      content: {
        "application/json": {
          schema: z.object({
            repository: z.string().max(MAX_IDENTIFIER_LENGTH),
            sourceRevision: identifierSchema,
            targets: z.array(generatedDeliveryTargetSchema).max(1_000),
          }),
        },
      },
    },
    ...standardErrors,
  },
});

const putDeliveryTargetOverrideRoute = createRoute({
  method: "put",
  path: "/api/work-items/{workItemId}/delivery-target-override",
  operationId: "putDeliveryTargetOverride",
  summary: "Narrow a ticket to owner-approved delivery targets",
  description:
    "Stores an explicit target subset and re-resolves linked pull requests. Targets outside the generated owner selection fail closed.",
  tags: ["completion-policies", "work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: putDeliveryTargetOverrideBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "Delivery-target override stored",
      content: {
        "application/json": {
          schema: putDeliveryTargetOverrideBodySchema.extend({
            workItemId: identifierSchema,
          }),
        },
      },
    },
    ...standardErrors,
  },
});

const createDeliveryActionRequestRoute = createRoute({
  method: "post",
  path: "/api/delivery-action-requests",
  operationId: "createDeliveryActionRequest",
  summary: "Record a policy-controlled delivery action request",
  description:
    "Binds one merge or deployment request to a work item, immutable policy revision, exact GitHub evidence identity, and initiating session when one exists.",
  tags: ["delivery-actions"],
  security: accessSecurity,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: deliveryActionRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Delivery action request created or matched",
      content: { "application/json": { schema: deliveryActionRequestSchema } },
    },
    ...standardErrors,
  },
});

const listDeliveryRecoveriesRoute = createRoute({
  method: "get",
  path: "/api/delivery-recoveries",
  operationId: "listDeliveryRecoveries",
  summary: "Pull unresolved delivery recovery work",
  description:
    "Returns sanitized failed delivery evidence. Initiating sessions use their stable session ID to pull recovery on their next Work Graph interaction.",
  tags: ["delivery-actions"],
  security: accessSecurity,
  request: { query: listDeliveryRecoveriesQuerySchema },
  responses: {
    200: {
      description: "Delivery recoveries in stable recovery-ID order",
      content: { "application/json": { schema: deliveryRecoveryListSchema } },
    },
    ...standardErrors,
  },
});

const reserveDeliveryRecoveryRoute = createRoute({
  method: "post",
  path: "/api/delivery-recoveries/{recoveryId}/deliveries",
  operationId: "reserveDeliveryRecovery",
  summary: "Reserve one deduplicated recovery delivery",
  description:
    "Reserves a push to the recorded initiating session or one owner-authorized replacement launch before the coordinator performs the external action.",
  tags: ["delivery-actions"],
  security: accessSecurity,
  request: {
    params: deliveryRecoveryParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: reserveDeliveryRecoveryBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "Existing matching reservation returned",
      content: {
        "application/json": { schema: deliveryRecoveryDeliverySchema },
      },
    },
    201: {
      description: "Recovery delivery reserved",
      content: {
        "application/json": { schema: deliveryRecoveryDeliverySchema },
      },
    },
    ...standardErrors,
  },
});

const createWorkItemRoute = createRoute({
  method: "post",
  path: "/api/work-items",
  operationId: "createWorkItem",
  summary: "Create a sparse work item",
  description:
    "Creates an open work item from its identity and title, with an optional parent. Lifecycle and operational stage are not accepted because the service derives them from graph state.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: createWorkItemBodySchema } },
    },
  },
  responses: {
    201: {
      description: "Work item created or matching mutation replayed",
      content: { "application/json": { schema: workItemSchema } },
    },
    ...standardErrors,
  },
});

const putWorkItemParentRoute = createRoute({
  method: "put",
  path: "/api/work-items/{workItemId}/parent",
  operationId: "putWorkItemParent",
  summary: "Replace or remove a work item's parent",
  description:
    "Reparents an existing work item without replacing its identity or attached history. A null parent detaches it to the graph root. The service rejects hierarchy, dependency, and combined waits-for cycles atomically.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: putWorkItemParentBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Work item reparented, detached, unchanged, or replayed",
      content: { "application/json": { schema: workItemSchema } },
    },
    ...standardErrors,
  },
});

const moveWorkItemPriorityRoute = createRoute({
  method: "post",
  path: "/api/work-items/{workItemId}/priority-moves",
  operationId: "moveWorkItemPriority",
  summary: "Move a ticket within its project priority list",
  description:
    "Places a priority-owning ticket relative to tickets in the same scheduling project. Decomposed children inherit their ticket's position.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: priorityMoveBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Ticket moved or matching mutation replayed",
      content: { "application/json": { schema: workItemSchema } },
    },
    ...standardErrors,
  },
});

const putWorkItemSchedulingScopeRoute = createRoute({
  method: "put",
  path: "/api/work-items/{workItemId}/scheduling-scope",
  operationId: "putWorkItemSchedulingScope",
  summary: "Set a root ticket's scheduling scope",
  description:
    "Assigns a priority-owning root ticket to an initiative and project. Descendants inherit the assignment. Null values move the ticket back to the unscoped queue.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: putWorkItemSchedulingScopeBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "Scheduling scope assigned or matching mutation replayed",
      content: { "application/json": { schema: workItemSchema } },
    },
    ...standardErrors,
  },
});

const expediteWorkItemRoute = createRoute({
  method: "post",
  path: "/api/work-items/{workItemId}/expedites",
  operationId: "expediteWorkItem",
  summary: "Expedite a ticket",
  description:
    "Places a ticket ahead of normal fused priority and donates that urgency to unresolved blockers without permanently expediting them.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: expediteWorkItemBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Ticket expedited or matching mutation replayed",
      content: { "application/json": { schema: workItemSchema } },
    },
    ...standardErrors,
  },
});

const unexpediteWorkItemRoute = createRoute({
  method: "delete",
  path: "/api/work-items/{workItemId}/expedites",
  operationId: "unexpediteWorkItem",
  summary: "Remove a ticket expedite",
  description:
    "Returns a ticket to the fused normal queue and removes its donated urgency from unresolved blockers.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
  },
  responses: {
    200: {
      description: "Ticket expedite removed or matching mutation replayed",
      content: { "application/json": { schema: workItemSchema } },
    },
    ...standardErrors,
  },
});

const listWorkItemContextsRoute = createRoute({
  method: "get",
  path: "/api/work-items/{workItemId}/contexts",
  operationId: "listWorkItemContexts",
  summary: "Resolve context for a work item",
  description:
    "Returns the work item's own and inherited context in deterministic claim order, with source and inheritance depth retained.",
  tags: ["work-items"],
  security: accessSecurity,
  request: { params: workItemParamsSchema },
  responses: {
    200: {
      description: "Resolved context in claim order",
      content: {
        "application/json": { schema: resolvedWorkItemContextListSchema },
      },
    },
    ...standardErrors,
  },
});

const putWorkItemContextRoute = createRoute({
  method: "put",
  path: "/api/work-items/{workItemId}/contexts",
  operationId: "putWorkItemContext",
  summary: "Create or replace typed work-item context",
  description:
    "Upserts a brief or acceptance criteria by kind, or an architecture decision by URL. Context never changes scheduling eligibility.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: putWorkItemContextBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Context created, replaced, or replayed",
      content: { "application/json": { schema: workItemContextRecordSchema } },
    },
    ...standardErrors,
  },
});

const deleteWorkItemArchitectureDecisionRoute = createRoute({
  method: "delete",
  path: "/api/work-items/{workItemId}/contexts/architecture-decisions",
  operationId: "deleteWorkItemArchitectureDecision",
  summary: "Remove an architecture-decision link",
  description:
    "Removes one architecture-decision link by URL without changing the work item or the decision document.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: deleteWorkItemArchitectureDecisionBodySchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: "Architecture-decision link removed or matching mutation replayed",
      content: {
        "application/json": {
          schema: workItemArchitectureDecisionIdentitySchema,
        },
      },
    },
    ...standardErrors,
  },
});

const putWorkItemReferenceRoute = createRoute({
  method: "put",
  path: "/api/work-items/{workItemId}/references",
  operationId: "putWorkItemReference",
  summary: "Create or replace a supplemental reference",
  description:
    "Upserts a supplemental reference by URL. References provide worker context and never affect scheduling eligibility.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: putWorkItemReferenceBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Reference created, replaced, or replayed",
      content: { "application/json": { schema: workItemReferenceSchema } },
    },
    ...standardErrors,
  },
});

const refreshPullRequestRoute = createRoute({
  method: "put",
  path: "/api/pull-requests",
  operationId: "refreshPullRequest",
  summary: "Create or refresh a pull-request snapshot",
  description:
    "Upserts informational pull-request state by repository and number. This mutation is separate from claim transactions.",
  tags: ["pull-requests"],
  security: accessSecurity,
  request: {
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: refreshPullRequestBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Pull-request snapshot created, refreshed, or replayed",
      content: { "application/json": { schema: pullRequestSnapshotSchema } },
    },
    ...standardErrors,
  },
});

const listWorkItemPullRequestsRoute = createRoute({
  method: "get",
  path: "/api/work-items/{workItemId}/pull-requests",
  operationId: "listWorkItemPullRequests",
  summary: "List pull requests for a work item",
  description:
    "Returns direct and inherited pull-request links in claim-context order. Snapshot state is informational and does not affect scheduling.",
  tags: ["work-items", "pull-requests"],
  security: accessSecurity,
  request: { params: workItemParamsSchema },
  responses: {
    200: {
      description: "Resolved pull requests in claim-context order",
      content: { "application/json": { schema: resolvedPullRequestListSchema } },
    },
    ...standardErrors,
  },
});

const putWorkItemPullRequestRoute = createRoute({
  method: "put",
  path: "/api/work-items/{workItemId}/pull-requests",
  operationId: "putWorkItemPullRequest",
  summary: "Link a pull request to a work item",
  description:
    "Upserts a typed implementation, evidence, or related link to an existing pull-request snapshot. Links never create dependency edges.",
  tags: ["work-items", "pull-requests"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: putWorkItemPullRequestBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "Pull-request link created, replaced, or replayed",
      content: { "application/json": { schema: workItemPullRequestSchema } },
    },
    ...standardErrors,
  },
});

const createDependencyRoute = createRoute({
  method: "post",
  path: "/api/dependencies",
  operationId: "createDependency",
  summary: "Add a work-item dependency",
  description:
    "Adds one explicit blocker edge after checking the serialized hierarchy and dependency waits-for graph for cycles.",
  tags: ["dependencies"],
  security: accessSecurity,
  request: {
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: dependencyBodySchema } },
    },
  },
  responses: {
    201: {
      description: "Dependency added or matching mutation replayed",
      content: { "application/json": { schema: workItemDependencySchema } },
    },
    ...standardErrors,
  },
});

const deleteDependencyRoute = createRoute({
  method: "delete",
  path: "/api/dependencies",
  operationId: "deleteDependency",
  summary: "Remove a work-item dependency",
  description:
    "Removes one explicit blocker edge without changing hierarchy or work-item lifecycle.",
  tags: ["dependencies"],
  security: accessSecurity,
  request: {
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: dependencyBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Dependency removed or matching mutation replayed",
      content: { "application/json": { schema: workItemDependencySchema } },
    },
    ...standardErrors,
  },
});

const createNoteRoute = createRoute({
  method: "post",
  path: "/api/work-items/{workItemId}/notes",
  operationId: "createWorkItemNote",
  summary: "Record a note for claimed work",
  description:
    "Records a short or long note only when the supplied lease ID and epoch still own the named work item.",
  tags: ["notes"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: createNoteBodySchema } },
    },
  },
  responses: {
    201: {
      description: "Note recorded or matching mutation replayed",
      content: { "application/json": { schema: noteSchema } },
    },
    ...standardErrors,
  },
});

const createPostReleaseNoteRoute = createRoute({
  method: "post",
  path: "/api/work-items/{workItemId}/comments",
  operationId: "createPostReleaseWorkItemNote",
  summary: "Append discussion to released work",
  description:
    "Appends an immutable, attributed note to a released work item without changing its lifecycle, release evidence, lease history, or timestamps. Cloudflare Access must authenticate the caller.",
  tags: ["notes"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: createPostReleaseNoteBodySchema },
      },
    },
  },
  responses: {
    201: {
      description: "Post-release note appended or matching mutation replayed",
      content: { "application/json": { schema: noteSchema } },
    },
    ...standardErrors,
  },
});

const listWorkItemNotesRoute = createRoute({
  method: "get",
  path: "/api/work-items/{workItemId}/notes",
  operationId: "listWorkItemNotes",
  summary: "List notes for a work item",
  description:
    "Returns immutable lease-fenced work notes and append-only post-release discussion in stable note-ID order. Pass nextCursor to continue without offset drift.",
  tags: ["notes"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    query: listWorkItemNotesQuerySchema,
  },
  responses: {
    200: {
      description: "Work-item notes in stable order",
      content: { "application/json": { schema: noteListSchema } },
    },
    ...standardErrors,
  },
});

const listWorkItemEventsRoute = createRoute({
  method: "get",
  path: "/api/work-items/{workItemId}/events",
  operationId: "listWorkItemEvents",
  summary: "List immutable events for a work item",
  description:
    "Returns events in stable sequence order. Type and terminal-lifecycle filters expose decomposition, cancellation, and release history without separate mutable records.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    query: listWorkItemEventsQuerySchema,
  },
  responses: {
    200: {
      description: "Work-item events in stable sequence order",
      content: { "application/json": { schema: eventListSchema } },
    },
    ...standardErrors,
  },
});

const listWorkItemDependenciesRoute = createRoute({
  method: "get",
  path: "/api/work-items/{workItemId}/dependencies",
  operationId: "listWorkItemDependencies",
  summary: "List dependency edges involving a work item",
  description:
    "Returns current incoming and outgoing dependency edges in stable dependent-ID and blocker-ID order.",
  tags: ["dependencies"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    query: listWorkItemDependenciesQuerySchema,
  },
  responses: {
    200: {
      description: "Current dependency edges involving the work item",
      content: { "application/json": { schema: dependencyListSchema } },
    },
    ...standardErrors,
  },
});

const listWorkItemLeasesRoute = createRoute({
  method: "get",
  path: "/api/work-items/{workItemId}/leases",
  operationId: "listWorkItemLeases",
  summary: "List lease history for a work item",
  description:
    "Returns immutable lease history in monotonically increasing epoch order.",
  tags: ["leases"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    query: listWorkItemLeasesQuerySchema,
  },
  responses: {
    200: {
      description: "Work-item leases in epoch order",
      content: { "application/json": { schema: leaseListSchema } },
    },
    ...standardErrors,
  },
});

const listAttentionRequestsRoute = createRoute({
  method: "get",
  path: "/api/attention-requests",
  operationId: "listAttentionRequests",
  summary: "List attention requests",
  description:
    "Returns unresolved requests by default in stable request-ID order. Filters can include resolved requests or select blocking and non-blocking work.",
  tags: ["attention"],
  security: accessSecurity,
  request: { query: listAttentionRequestsQuerySchema },
  responses: {
    200: {
      description: "Attention requests in stable request-ID order",
      content: { "application/json": { schema: attentionRequestListSchema } },
    },
    ...standardErrors,
  },
});

const createAttentionRequestRoute = createRoute({
  method: "post",
  path: "/api/attention-requests",
  operationId: "createAttentionRequest",
  summary: "Request attention for claimed work",
  description:
    "Records the decision or review needed. A blocking request atomically ends the current lease and removes the work item from the claimable queue.",
  tags: ["attention"],
  security: accessSecurity,
  request: {
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: createAttentionRequestBodySchema },
      },
    },
  },
  responses: {
    201: {
      description: "Attention request recorded or matching mutation replayed",
      content: {
        "application/json": { schema: attentionRequestResponseSchema },
      },
    },
    ...standardErrors,
  },
});

const resolveAttentionRequestRoute = createRoute({
  method: "post",
  path: "/api/attention-requests/{attentionRequestId}/resolutions",
  operationId: "createAttentionResolution",
  summary: "Resolve an attention request",
  description:
    "Records one resolution and returns the work item's newly derived stage. The item becomes ready only when no other readiness blocker remains.",
  tags: ["attention"],
  security: accessSecurity,
  request: {
    params: attentionRequestParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: resolveAttentionRequestBodySchema },
      },
    },
  },
  responses: {
    201: {
      description: "Attention request resolved or matching mutation replayed",
      content: {
        "application/json": { schema: attentionResolutionResponseSchema },
      },
    },
    ...standardErrors,
  },
});

const createLeaseRoute = createRoute({
  method: "post",
  path: "/api/leases",
  operationId: "createLease",
  summary: "Claim a specified or first eligible work item",
  description:
    "Creates a fenced lease for the requested item, including continuation after resolved attention and recovery of its expired lease after graph blockers changed. When workItemId is absent, claims only the highest-priority ready item with no prior lease within the optional scope filters. Values within one inclusion dimension are alternatives, initiative and project filters must both match, and exclusions win. Empty inclusion arrays impose no restriction. The singular initiativeId and projectId fields remain deprecated one-item inclusion aliases. Explicit claims by workItemId reject every selection filter.",
  tags: ["leases"],
  security: accessSecurity,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: createLeaseBodySchema } },
    },
  },
  responses: {
    201: {
      description: "Lease created and work item claimed",
      content: { "application/json": { schema: claimResponseSchema } },
    },
    ...standardErrors,
  },
});

const renewLeaseRoute = createRoute({
  method: "post",
  path: "/api/leases/{leaseId}/renewals",
  operationId: "createLeaseRenewal",
  summary: "Renew the current lease at its fenced epoch",
  description:
    "Extends a live lease only when its ID and epoch still identify the current worker claim.",
  tags: ["leases"],
  security: accessSecurity,
  request: {
    params: leaseParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: renewLeaseBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Lease expiry extended",
      content: { "application/json": { schema: leaseResponseSchema } },
    },
    ...standardErrors,
  },
});

const releaseWorkItemRoute = createRoute({
  method: "post",
  path: "/api/work-items/{workItemId}/releases",
  operationId: "createWorkItemRelease",
  summary: "Complete merged and deployed work at its fenced lease epoch",
  description:
    "Ends the current lease and changes the named work item's stored lifecycle to released only when the request identifies the merge and deployment evidence.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: releaseWorkItemBodySchema } },
    },
  },
  responses: {
    201: {
      description: "Completed work released and lease ended",
      content: { "application/json": { schema: releaseResponseSchema } },
    },
    ...standardErrors,
  },
});

const cancelWorkItemRoute = createRoute({
  method: "post",
  path: "/api/work-items/{workItemId}/cancellations",
  operationId: "createWorkItemCancellation",
  summary: "Cancel claimed work at its fenced lease epoch",
  description:
    "Ends the current lease and changes the named work item's stored lifecycle to cancelled.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: terminateWorkItemBodySchema } },
    },
  },
  responses: {
    201: {
      description: "Work item cancelled and lease ended",
      content: { "application/json": { schema: leaseWithWorkItemSchema } },
    },
    ...standardErrors,
  },
});

const createDecompositionRoute = createRoute({
  method: "post",
  path: "/api/work-items/{workItemId}/decompositions",
  operationId: "createWorkItemDecomposition",
  summary: "Decompose claimed work into ranked children",
  description:
    "Creates ranked children and dependency edges, ends the fenced parent lease with a decomposed outcome, and can claim one ready child for the same worker in one transaction. Children retain the parent link used to resolve inherited context.",
  tags: ["work-items"],
  security: accessSecurity,
  request: {
    params: workItemParamsSchema,
    headers: idempotencyHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: createDecompositionBodySchema },
      },
    },
  },
  responses: {
    201: {
      description: "Work item decomposed or matching mutation replayed",
      content: { "application/json": { schema: decompositionResponseSchema } },
    },
    ...standardErrors,
  },
});

export interface WorkGraphApiRepository {
  projectCriticalPath(
    input?: ProjectCriticalPathInput,
  ): Promise<CriticalPathProjection>;
  listKnowledgeScopes(
    input?: ListKnowledgeScopesInput,
  ): Promise<readonly KnowledgeScope[]>;
  getKnowledgeScope(id: string): Promise<KnowledgeScope>;
  putKnowledgeScope(
    input: KnowledgeScopeInput,
    options?: IdempotentMutationOptions,
  ): Promise<KnowledgeScope>;
  archiveKnowledgeScope(
    id: string,
    input: ArchiveKnowledgeScopeInput,
    options?: IdempotentMutationOptions,
  ): Promise<KnowledgeScope>;
  restoreKnowledgeScope(
    id: string,
    options?: IdempotentMutationOptions,
  ): Promise<KnowledgeScope>;
  moveKnowledgeScopePriority(
    id: string,
    input: PriorityMoveInput,
    options?: IdempotentMutationOptions,
  ): Promise<KnowledgeScope>;
  listKnowledgeScopeRelationships(
    input?: ListKnowledgeScopeRelationshipsInput,
  ): Promise<
    readonly KnowledgeScopeRelationship[]
  >;
  addKnowledgeScopeRelationship(
    relationship: KnowledgeScopeRelationship,
    options?: IdempotentMutationOptions,
  ): Promise<void>;
  removeKnowledgeScopeRelationship(
    relationship: KnowledgeScopeRelationship,
    options?: IdempotentMutationOptions,
  ): Promise<void>;
  listWorkItemPage(
    input: ListWorkItemPageInput,
  ): Promise<readonly WorkItemReadModel[]>;
  assertWorkItemExists(workItemId: string): Promise<void>;
  getWorkItem(workItemId: string): Promise<WorkItemReadModel>;
  listWorkItemDeliveryEvidence(
    input: ListWorkItemDeliveryEvidenceInput,
  ): Promise<readonly StoredWorkItemDeliveryEvidence[]>;
  getCompletionCandidate(
    workItemId: string,
  ): Promise<StoredCompletionCandidateEvaluation | null>;
  putCompletionPolicyRevision(
    input: CompletionPolicyRevision,
  ): Promise<CompletionPolicyRevision>;
  putRepositoryCompletionPolicyDefaultRevision(
    input: RepositoryCompletionPolicyDefaultRevision,
  ): Promise<RepositoryCompletionPolicyDefaultRevision>;
  putDeliveryMetadataRevision(
    input: GeneratedDeliveryMetadataRevision,
    createdAt?: string,
  ): Promise<GeneratedDeliveryMetadataRevision>;
  putDeliveryTargetOverride(input: PutDeliveryTargetOverrideInput): Promise<void>;
  putDeliveryActionRequest(
    input: DeliveryActionRequest,
  ): Promise<DeliveryActionRequest>;
  listDeliveryRecoveries(
    input?: ListDeliveryRecoveriesInput,
  ): Promise<readonly DeliveryRecoveryRecord[]>;
  reserveDeliveryRecovery(
    input: DeliveryRecoveryDelivery,
  ): Promise<{
    readonly delivery: StoredDeliveryRecoveryDelivery;
    readonly created: boolean;
  }>;
  assignCompletionPolicy(input: AssignCompletionPolicyInput): Promise<void>;
  evaluateCompletionCandidateIfConfigured(
    input: EvaluateCompletionCandidateInput,
  ): Promise<StoredCompletionCandidateEvaluation | null>;
  evaluateCompletionCandidateAndReleaseIfConfigured(
    input: EvaluateCompletionCandidateInput,
  ): Promise<CompletionPolicyEvaluationResult | null>;
  resolveWorkItemContext(
    workItemId: string,
  ): Promise<readonly ResolvedWorkItemContext[]>;
  listNotes(input: ListWorkItemNotesInput): Promise<readonly StoredNote[]>;
  listEvents(input?: ListEventsInput): Promise<readonly StoredEvent[]>;
  listDependencies(
    input: ListWorkItemDependenciesInput,
  ): Promise<readonly WorkItemDependency[]>;
  listLeases(
    input: ListWorkItemLeasesInput,
  ): Promise<readonly StoredLease[]>;
  listAttentionRequests(
    input?: ListAttentionRequestsInput,
  ): Promise<readonly AttentionRequestReadModel[]>;
  createWorkItem(
    input: NewWorkItemInput,
    options?: IdempotentMutationOptions,
  ): Promise<WorkItem>;
  putWorkItemContext(
    input: WorkItemContext,
    options?: IdempotentMutationOptions,
  ): Promise<WorkItemContext>;
  putWorkItemArchitectureDecision(
    input: WorkItemArchitectureDecision,
    options?: IdempotentMutationOptions,
  ): Promise<WorkItemArchitectureDecision>;
  removeWorkItemArchitectureDecision(
    input: WorkItemArchitectureDecisionIdentity,
    options?: IdempotentMutationOptions,
  ): Promise<WorkItemArchitectureDecisionIdentity>;
  putWorkItemReference(
    input: WorkItemReference,
    options?: IdempotentMutationOptions,
  ): Promise<WorkItemReference>;
  refreshPullRequest(
    input: PullRequestSnapshot,
    options?: IdempotentMutationOptions,
  ): Promise<PullRequestSnapshot>;
  putWorkItemPullRequest(
    input: WorkItemPullRequest,
    options?: IdempotentMutationOptions,
  ): Promise<WorkItemPullRequest>;
  moveWorkItemPriority(
    workItemId: string,
    input: PriorityMoveInput,
    options?: IdempotentMutationOptions,
  ): Promise<WorkItem>;
  reparentWorkItem(
    workItemId: string,
    parentId: string | null,
    options?: IdempotentMutationOptions,
  ): Promise<void>;
  setWorkItemSchedulingScope(
    workItemId: string,
    input: WorkItemSchedulingScopeInput,
    options?: IdempotentMutationOptions,
  ): Promise<WorkItem>;
  expediteWorkItem(
    workItemId: string,
    reason: string,
    options?: IdempotentMutationOptions,
  ): Promise<WorkItem>;
  unexpediteWorkItem(
    workItemId: string,
    options?: IdempotentMutationOptions,
  ): Promise<WorkItem>;
  addDependency(
    dependency: WorkItemDependency,
    options?: IdempotentMutationOptions,
  ): Promise<void>;
  removeDependency(
    dependency: WorkItemDependency,
    options?: IdempotentMutationOptions,
  ): Promise<void>;
  createNote(
    input: CreateNoteInput,
    options?: IdempotentMutationOptions,
  ): Promise<StoredNote>;
  createPostReleaseNote(
    input: CreatePostReleaseNoteInput,
    options?: IdempotentMutationOptions,
  ): Promise<StoredNote>;
  createAttentionRequest(
    input: CreateAttentionRequestInput,
    options?: IdempotentMutationOptions,
  ): Promise<CreateAttentionRequestResult>;
  resolveAttentionRequest(
    input: ResolveAttentionRequestInput,
    options?: IdempotentMutationOptions,
  ): Promise<ResolveAttentionRequestResult>;
  claimWorkItem(input: ClaimWorkItemInput): Promise<StoredLease | null>;
  renewLease(input: RenewLeaseInput): Promise<StoredLease>;
  terminateClaimedWorkItem(
    input: TerminateClaimedWorkItemInput,
  ): Promise<TerminateClaimedWorkItemResult>;
  decomposeClaimedWorkItem(
    input: DecomposeClaimedWorkItemInput,
    options?: IdempotentMutationOptions,
  ): Promise<DecomposeClaimedWorkItemResult>;
}

export interface WorkGraphAppOptions {
  readonly readCache?: ReadCache;
  readonly authorization?: {
    readonly authorizer?: WorkGraphAuthorizer;
    readonly resolveIdentity?: (
      request: Request,
    ) =>
      | Promise<WorkGraphAuthorizationIdentity>
      | WorkGraphAuthorizationIdentity;
  };
  readonly createLeaseId?: () => string;
  readonly createRequestId?: () => string;
  readonly databaseMetrics?: DatabaseQueryMetrics;
  readonly workerVersion?: string;
}

export interface WorkGraphAuthorizationIdentity {
  readonly authorityProfileId: WorkGraphAuthorityProfile;
  readonly principalId: string;
}

const idempotencyOptions = (
  key: string | undefined,
): IdempotentMutationOptions =>
  key === undefined ? {} : { idempotencyKey: key };

const relationshipCursorTupleSchema = z.tuple([
  identifierSchema,
  identifierSchema,
]);

const encodeKnowledgeScopeRelationshipCursor = (
  relationship: KnowledgeScopeRelationship,
): string =>
  JSON.stringify([
    relationship.parentKnowledgeScopeId,
    relationship.childKnowledgeScopeId,
  ]);

const decodeKnowledgeScopeRelationshipCursor = (
  cursor: string,
): KnowledgeScopeRelationshipCursor => {
  try {
    const parsed = relationshipCursorTupleSchema.safeParse(JSON.parse(cursor));
    if (parsed.success) {
      return {
        parentKnowledgeScopeId: parsed.data[0],
        childKnowledgeScopeId: parsed.data[1],
      };
    }
  } catch {
    // The normalized error below keeps cursor internals out of API responses.
  }
  throw new WorkGraphError(
    "invalid_knowledge_scope_relationship_cursor",
    "The knowledge-scope relationship cursor is invalid.",
  );
};

const dependencyCursorTupleSchema = z.tuple([
  identifierSchema,
  identifierSchema,
]);

const encodeWorkItemDependencyCursor = (
  dependency: WorkItemDependency,
): string =>
  JSON.stringify([
    dependency.dependentWorkItemId,
    dependency.blockerWorkItemId,
  ]);

const decodeWorkItemDependencyCursor = (
  cursor: string,
): WorkItemDependencyCursor => {
  try {
    const parsed = dependencyCursorTupleSchema.safeParse(JSON.parse(cursor));
    if (parsed.success) {
      return {
        dependentWorkItemId: parsed.data[0],
        blockerWorkItemId: parsed.data[1],
      };
    }
  } catch {
    // The normalized error below keeps cursor internals out of API responses.
  }
  throw new WorkGraphError(
    "invalid_work_item_dependency_cursor",
    "The work-item dependency cursor is invalid.",
  );
};

const serializeLease = (storedLease: StoredLease) => ({
  ...storedLease,
  acquiredAt: storedLease.acquiredAt.toISOString(),
  expiresAt: storedLease.expiresAt.toISOString(),
  endedAt: storedLease.endedAt?.toISOString() ?? null,
});

const serializeWorkItem = (item: WorkItemReadModel) => ({
  ...item,
  currentLease: item.currentLease ? serializeLease(item.currentLease) : null,
});

const serializeCompletionCandidate = (
  candidate: StoredCompletionCandidateEvaluation | null,
) =>
  candidate === null
    ? null
    : {
        ...candidate,
        reasons: [...candidate.reasons],
        evidenceObservationIds: [...candidate.evidenceObservationIds],
      };

const serializeNote = (storedNote: StoredNote) => ({
  ...storedNote,
  kind:
    storedNote.leaseId === null
      ? ("post_release" as const)
      : ("work" as const),
  createdAt: storedNote.createdAt.toISOString(),
});

const serializeEvent = (storedEvent: StoredEvent) => {
  if (!workItemEventTypes.has(storedEvent.type)) {
    throw new Error(`Unknown stored work-item event type ${storedEvent.type}.`);
  }
  return {
    ...storedEvent,
    type: storedEvent.type as (typeof WORK_ITEM_EVENT_TYPES)[number],
    occurredAt: storedEvent.occurredAt.toISOString(),
  };
};

const serializeAttentionRequest = (stored: StoredAttentionRequest) => ({
  ...stored,
  createdAt: stored.createdAt.toISOString(),
});

const serializeAttentionResolution = (
  stored: StoredAttentionResolution,
) => ({
  ...stored,
  createdAt: stored.createdAt.toISOString(),
});

const serializeAttentionRequestReadModel = (
  stored: AttentionRequestReadModel,
) => ({
  ...serializeAttentionRequest(stored),
  resolution: stored.resolution
    ? serializeAttentionResolution(stored.resolution)
    : null,
});

const validationHook: Hook<unknown, Env, string, Response | void> = (
  result,
  context,
) => {
  if (result.success) return;
  return context.json(
    {
      error: {
        code: "validation_failed",
        message: "The request does not match the API contract.",
        details: result.error.issues.map((issue) => ({
          path: issue.path,
          message: issue.message,
        })),
      },
    },
    422,
  );
};

const statusForWorkGraphError = (error: WorkGraphError): 400 | 404 | 409 => {
  if (
    error.code === "work_item_not_found" ||
    error.code === "architecture_decision_not_found" ||
    error.code === "attention_request_not_found" ||
    error.code === "external_delivery_not_found" ||
    error.code === "knowledge_scope_not_found" ||
    error.code === "pull_request_not_found"
  ) {
    return 404;
  }
  if (error.code.startsWith("invalid_")) return 400;
  return 409;
};

const retryableDatabaseErrors: Record<
  RetryableDatabaseFailure,
  { code: string; message: string }
> = {
  timeout: {
    code: "database_timeout",
    message: "The Work Graph database request timed out. Retry it.",
  },
  capacity: {
    code: "database_capacity",
    message: "The Work Graph database is at connection capacity. Retry it.",
  },
  infrastructure: {
    code: "database_unavailable",
    message: "The Work Graph database is temporarily unavailable. Retry it.",
  },
};

class UncertainClaimOutcomeError extends Error {
  constructor(cause: unknown) {
    super("A lease claim may have committed before its response failed.", {
      cause,
    });
    this.name = "UncertainClaimOutcomeError";
  }
}

const requireBoundedCriticalPath = (
  projection: CriticalPathProjection,
): CriticalPathProjection => {
  const parallelPathCount = projection.parallelBranches.reduce(
    (total, branch) => total + branch.paths.length,
    0,
  );
  const tooLarge =
    projection.nodes.length > MAX_CRITICAL_PATH_NODES ||
    projection.edges.length > MAX_CRITICAL_PATH_EDGES ||
    projection.blockingPaths.length > MAX_CRITICAL_PATH_BLOCKING_PATHS ||
    projection.blockingPaths.some(
      (path) => path.length > MAX_CRITICAL_PATH_NODES,
    ) ||
    projection.parallelBranches.length > MAX_CRITICAL_PATH_NODES ||
    parallelPathCount > MAX_CRITICAL_PATH_BLOCKING_PATHS ||
    projection.parallelBranches.some((branch) =>
      branch.paths.some((path) => path.length > MAX_CRITICAL_PATH_NODES),
    );
  if (tooLarge) {
    throw new WorkGraphError(
      "critical_path_projection_too_large",
      `The critical-path projection exceeds the response limit of ${MAX_CRITICAL_PATH_NODES} nodes, ${MAX_CRITICAL_PATH_EDGES} edges, or ${MAX_CRITICAL_PATH_BLOCKING_PATHS} paths. Narrow the request by initiative, project, or root work item.`,
    );
  }
  return projection;
};

export const createWorkGraphApp = (
  repository: WorkGraphApiRepository,
  options: WorkGraphAppOptions = {},
) => {
  const app = new OpenAPIHono({ defaultHook: validationHook });
  const createLeaseId = options.createLeaseId ?? (() => crypto.randomUUID());
  const createRequestId = options.createRequestId ?? (() => crypto.randomUUID());
  const authorizer = options.authorization?.authorizer ?? workGraphAuthorizer;
  const resolveAuthorizationIdentity =
    options.authorization?.resolveIdentity ??
    (() => ({
      authorityProfileId: "authority:work-graph-full" as const,
      principalId: "cloudflare-access:service-client",
    }));
  const databaseMetrics = options.databaseMetrics;
  if (databaseMetrics !== undefined) {
    app.use("*", async (context, next) => {
      const startedAt = Date.now();
      await next();
      const requestId =
        context.res.headers.get("X-Request-Id") ?? createRequestId();
      context.header("X-Request-Id", requestId);
      const responseBytes = (await context.res.clone().arrayBuffer()).byteLength;
      console.info({
        message: "Work Graph request usage",
        event: "request_usage",
        cacheStatus: context.res.headers.get("X-Work-Graph-Cache-Status") ?? "bypass",
        requestId,
        method: context.req.method,
        // A cache hit ends at middleware. Use the matched endpoint template.
        route: routePath(context, -1) || "unmatched",
        outcome: "usage",
        status: context.res.status,
        workerVersion: options.workerVersion ?? "local",
        databaseQueryCount: databaseMetrics.queryCount,
        databaseResultRowCount: databaseMetrics.resultRowCount,
        databaseResultBytesEstimated: databaseMetrics.resultBytesEstimated,
        responseBytes,
        durationMs: Date.now() - startedAt,
      });
    });
  }
  app.use("/api/*", async (context, next) => {
    const identity = await resolveAuthorizationIdentity(context.req.raw);
    const path = new URL(context.req.url).pathname;
    const decision = authorizer.authorize({
      action: workGraphActionForRequest(context.req.method, path),
      authorityProfileId: identity.authorityProfileId,
      method: context.req.method,
      path,
      principalId: identity.principalId,
    });
    if (decision.decision === "deny") {
      return context.json(
        {
          error: {
            code: "authorization_denied",
            message: "The authenticated client cannot perform this action.",
          },
        },
        403,
      );
    }
    const entry = await options.readCache?.lookup(context.req.raw, identity);
    if (entry?.response) {
      context.res = entry.response;
      context.header("X-Request-Id", createRequestId());
      return;
    }
    await next();
    if (context.req.method !== "GET" && context.req.method !== "HEAD" &&
        (context.res.ok || context.res.status >= 500)) {
      await options.readCache?.invalidate();
    } else if (entry?.store) {
      await entry.store(context.res);
    }
  });
  app.use("/mcp", async (context, next) => {
    const identity = await resolveAuthorizationIdentity(context.req.raw);
    const decision = authorizer.authorize({
      action: "mcp.invoke",
      authorityProfileId: identity.authorityProfileId,
      method: context.req.method,
      path: "/mcp",
      principalId: identity.principalId,
    });
    if (decision.decision === "deny") {
      return context.json(
        {
          error: {
            code: "authorization_denied",
            message: "The authenticated client cannot perform this action.",
          },
        },
        403,
      );
    }
    await next();
  });
  const resolveContextWithEvidence = async (workItemId: string) => {
    const resolved = [...(await repository.resolveWorkItemContext(workItemId))];
    const remaining = Math.max(0, 1_000 - resolved.length);
    if (remaining === 0) return resolved;
    const evidence = await repository.listWorkItemDeliveryEvidence({
      workItemId,
      currentOnly: true,
      limit: remaining,
    });
    return [
      ...resolved,
      ...evidence.map((item) => ({
        kind: "delivery_evidence" as const,
        evidence: item,
        sourceWorkItemId: workItemId,
        inheritanceDepth: 0,
      })),
    ];
  };

  app.openAPIRegistry.registerComponent(
    "securitySchemes",
    "cloudflareAccessClientId",
    {
      type: "apiKey",
      in: "header",
      name: "CF-Access-Client-Id",
      description: "Cloudflare Access service-token client ID",
    },
  );
  app.openAPIRegistry.registerComponent(
    "securitySchemes",
    "cloudflareAccessClientSecret",
    {
      type: "apiKey",
      in: "header",
      name: "CF-Access-Client-Secret",
      description: "Cloudflare Access service-token client secret",
    },
  );

  app.onError((error, context) => {
    if (error instanceof WorkGraphError) {
      return context.json(
        { error: { code: error.code, message: error.message } },
        statusForWorkGraphError(error),
      );
    }
    const requestId = createRequestId();
    context.header("X-Request-Id", requestId);
    const logFailure = (message: string, code: string, status: number) => {
      console.error({
        message,
        code,
        requestId,
        method: context.req.method,
        route: routePath(context) || "unmatched",
        outcome: "error",
        status,
        workerVersion: options.workerVersion ?? "local",
        exceptionClass: code,
      });
    };
    if (error instanceof UncertainClaimOutcomeError) {
      logFailure(
        "Work Graph lease claim outcome is uncertain",
        "claim_outcome_uncertain",
        500,
      );
      return context.json(
        {
          error: {
            code: "claim_outcome_uncertain",
            message:
              "The lease claim may have succeeded, but its response could not be completed. Inspect the work item before claiming again.",
            requestId,
          },
        },
        500,
      );
    }
    const retryableDatabaseFailure = classifyRetryableDatabaseFailure(error);
    if (retryableDatabaseFailure !== undefined) {
      const responseError = retryableDatabaseErrors[retryableDatabaseFailure];
      context.header("Retry-After", "1");
      logFailure(
        "Work Graph database request can be retried",
        responseError.code,
        503,
      );
      return context.json(
        {
          error: {
            ...responseError,
            requestId,
          },
        },
        503,
      );
    }
    logFailure("Work Graph request failed", "internal_error", 500);
    return context.json(
      {
        error: {
          code: "internal_error",
          message: "The Work Graph request failed.",
          requestId,
        },
      },
      500,
    );
  });
  app.notFound((context) =>
    context.json(
      { error: { code: "not_found", message: "Resource not found." } },
      404,
    ),
  );

  app.openapi(getCriticalPathRoute, async (context) => {
    const query = context.req.valid("query");
    const projection = await repository.projectCriticalPath({
      ...selectionScopeFrom(query),
      ...(query.rootWorkItemId === undefined
        ? {}
        : { rootWorkItemId: query.rootWorkItemId }),
    });
    return context.json(
      criticalPathProjectionSchema.parse(
        requireBoundedCriticalPath(projection),
      ),
      200,
    );
  });

  app.openapi(listWorkItemsRoute, async (context) => {
    const query = context.req.valid("query");
    const items = await repository.listWorkItemPage({
      ...selectionScopeFrom(query),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      limit: query.limit + 1,
      ...(query.stage === undefined ? {} : { stage: query.stage }),
    });
    const page = items.slice(0, query.limit);
    return context.json(
      {
        items: page.map(serializeWorkItem),
        nextCursor:
          items.length > query.limit
            ? (page.at(-1)?.id ?? null)
            : null,
      },
      200,
    );
  });

  app.openapi(listKnowledgeScopesRoute, async (context) => {
    const { cursor, includeArchived, kind, limit } =
      context.req.valid("query");
    const scopes = await repository.listKnowledgeScopes({
      ...(kind === undefined ? {} : { kind }),
      ...(includeArchived === undefined ? {} : { includeArchived: true }),
      ...(cursor === undefined ? {} : { cursor }),
      limit: limit + 1,
    });
    const page = scopes.slice(0, limit);
    return context.json(
      {
        items: page,
        nextCursor: scopes.length > limit ? (page.at(-1)?.id ?? null) : null,
      },
      200,
    );
  });

  app.openapi(getKnowledgeScopeRoute, async (context) => {
    const { knowledgeScopeId } = context.req.valid("param");
    return context.json(
      await repository.getKnowledgeScope(knowledgeScopeId),
      200,
    );
  });

  app.openapi(putKnowledgeScopeRoute, async (context) => {
    const { knowledgeScopeId } = context.req.valid("param");
    const request = context.req.valid("json");
    const headers = context.req.valid("header");
    return context.json(
      await repository.putKnowledgeScope(
        { id: knowledgeScopeId, ...request },
        idempotencyOptions(headers["idempotency-key"]),
      ),
      200,
    );
  });

  app.openapi(archiveKnowledgeScopeRoute, async (context) => {
    const { knowledgeScopeId } = context.req.valid("param");
    const request = context.req.valid("json");
    const headers = context.req.valid("header");
    return context.json(
      await repository.archiveKnowledgeScope(
        knowledgeScopeId,
        request,
        idempotencyOptions(headers["idempotency-key"]),
      ),
      200,
    );
  });

  app.openapi(restoreKnowledgeScopeRoute, async (context) => {
    const { knowledgeScopeId } = context.req.valid("param");
    const headers = context.req.valid("header");
    return context.json(
      await repository.restoreKnowledgeScope(
        knowledgeScopeId,
        idempotencyOptions(headers["idempotency-key"]),
      ),
      200,
    );
  });

  app.openapi(moveKnowledgeScopePriorityRoute, async (context) => {
    const { knowledgeScopeId } = context.req.valid("param");
    const request = context.req.valid("json");
    const headers = context.req.valid("header");
    return context.json(
      await repository.moveKnowledgeScopePriority(
        knowledgeScopeId,
        request,
        idempotencyOptions(headers["idempotency-key"]),
      ),
      200,
    );
  });

  app.openapi(listKnowledgeScopeRelationshipsRoute, async (context) => {
    const { cursor, includeArchived, limit } = context.req.valid("query");
    const relationships = await repository.listKnowledgeScopeRelationships({
      ...(includeArchived === undefined ? {} : { includeArchived: true }),
      ...(cursor === undefined
        ? {}
        : { cursor: decodeKnowledgeScopeRelationshipCursor(cursor) }),
      limit: limit + 1,
    });
    const page = relationships.slice(0, limit);
    const last = page.at(-1);
    return context.json(
      {
        items: page,
        nextCursor:
          relationships.length > limit && last
            ? encodeKnowledgeScopeRelationshipCursor(last)
            : null,
      },
      200,
    );
  });

  app.openapi(createKnowledgeScopeRelationshipRoute, async (context) => {
    const relationship = context.req.valid("json");
    const headers = context.req.valid("header");
    await repository.addKnowledgeScopeRelationship(
      relationship,
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(relationship, 201);
  });

  app.openapi(deleteKnowledgeScopeRelationshipRoute, async (context) => {
    const relationship = context.req.valid("json");
    const headers = context.req.valid("header");
    await repository.removeKnowledgeScopeRelationship(
      relationship,
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(relationship, 200);
  });

  app.openapi(getWorkItemRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    return context.json(
      serializeWorkItem(await repository.getWorkItem(workItemId)),
      200,
    );
  });

  app.openapi(getWorkItemDetailsRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const workItem = await repository.getWorkItem(workItemId);
    const [evidence, candidate] = await Promise.all([
      repository.listWorkItemDeliveryEvidence({
        workItemId,
        currentOnly: true,
        limit: 101,
      }),
      repository.getCompletionCandidate(workItemId),
    ]);
    const evidencePage = evidence.slice(0, 100);
    return context.json(
      {
        ...serializeWorkItem(workItem),
        deliveryEvidence: {
          items: evidencePage,
          nextCursor:
            evidence.length > 100 ? evidencePage[99]!.id : null,
        },
        completionCandidate: serializeCompletionCandidate(candidate),
      },
      200,
    );
  });

  app.openapi(listWorkItemEvidenceRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const { currentOnly, cursor, limit } = context.req.valid("query");
    const evidence = await repository.listWorkItemDeliveryEvidence({
      workItemId,
      currentOnly: currentOnly === "true",
      ...(cursor === undefined ? {} : { cursor }),
      limit: limit + 1,
    });
    const page = evidence.slice(0, limit);
    return context.json(
      {
        items: page,
        nextCursor:
          evidence.length > limit ? (page.at(-1)?.id ?? null) : null,
      },
      200,
    );
  });

  app.openapi(getWorkItemCompletionCandidateRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const candidate = await repository.getCompletionCandidate(workItemId);
    return context.json(
      {
        candidate: serializeCompletionCandidate(candidate),
      },
      200,
    );
  });

  app.openapi(putCompletionPolicyRevisionRoute, async (context) => {
    const { policyId, revision } = context.req.valid("param");
    const stored = await repository.putCompletionPolicyRevision({
      policyId,
      revision,
      ...context.req.valid("json"),
    });
    return context.json(
      {
        ...stored,
        requiredCiNames: [...stored.requiredCiNames],
        productionEnvironments: [...stored.productionEnvironments],
      },
      200,
    );
  });

  app.openapi(
    putRepositoryCompletionPolicyDefaultRevisionRoute,
    async (context) => {
      const {
        owner,
        repository: repositoryName,
        revision,
      } = context.req.valid("param");
      const stored =
        await repository.putRepositoryCompletionPolicyDefaultRevision({
          repository: `${owner}/${repositoryName}`,
          revision,
          ...context.req.valid("json"),
        });
      return context.json(stored, 200);
    },
  );

  app.openapi(putWorkItemCompletionPolicyRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const assignment = { workItemId, ...context.req.valid("json") };
    await repository.assignCompletionPolicy(assignment);
    await repository.evaluateCompletionCandidateAndReleaseIfConfigured({
      id: assignmentEvaluationId(
        assignment.workItemId,
        assignment.policyId,
        assignment.policyRevision,
        assignment.assignedAt,
      ),
      workItemId,
      evaluatedAt: assignment.assignedAt,
    });
    return context.json(assignment, 200);
  });

  app.openapi(putDeliveryMetadataRevisionRoute, async (context) => {
    const { owner, repository: repositoryName, sourceRevision } =
      context.req.valid("param");
    const { createdAt, targets } = context.req.valid("json");
    const stored = await repository.putDeliveryMetadataRevision(
      {
        repository: `${owner}/${repositoryName}`,
        sourceRevision,
        targets,
      },
      createdAt,
    );
    return context.json(
      {
        ...stored,
        targets: stored.targets.map((target) => ({
          ...target,
          sourcePaths: target.sourcePaths.map((binding) => ({
            ...binding,
            subjects: [...binding.subjects],
          })),
          subjects: [...target.subjects],
          requiredCiNames: [...target.requiredCiNames],
          productionEnvironments: [...target.productionEnvironments],
        })),
      },
      200,
    );
  });

  app.openapi(putDeliveryTargetOverrideRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const request = { workItemId, ...context.req.valid("json") };
    await repository.putDeliveryTargetOverride(request);
    return context.json(request, 200);
  });

  app.openapi(createDeliveryActionRequestRoute, async (context) => {
    return context.json(
      await repository.putDeliveryActionRequest(context.req.valid("json")),
      201,
    );
  });

  app.openapi(listDeliveryRecoveriesRoute, async (context) => {
    const {
      cursor,
      includeResolved,
      initiatingSessionId,
      limit,
      workItemId,
    } = context.req.valid("query");
    const recoveries = await repository.listDeliveryRecoveries({
      ...(initiatingSessionId === undefined ? {} : { initiatingSessionId }),
      ...(workItemId === undefined ? {} : { workItemId }),
      unresolvedOnly: includeResolved !== "true",
      ...(cursor === undefined ? {} : { cursor }),
      limit: limit + 1,
    });
    const page = recoveries.slice(0, limit);
    return context.json(
      {
        items: page,
        nextCursor:
          recoveries.length > limit ? (page.at(-1)?.id ?? null) : null,
      },
      200,
    );
  });

  app.openapi(reserveDeliveryRecoveryRoute, async (context) => {
    const { recoveryId } = context.req.valid("param");
    const result = await repository.reserveDeliveryRecovery({
      ...context.req.valid("json"),
      recoveryId,
    });
    return context.json(result.delivery, result.created ? 201 : 200);
  });

  app.openapi(listWorkItemContextsRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    return context.json(
      { items: await resolveContextWithEvidence(workItemId) },
      200,
    );
  });

  app.openapi(putWorkItemContextRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const request = context.req.valid("json");
    const options = idempotencyOptions(
      context.req.valid("header")["idempotency-key"],
    );
    if (request.kind === "architecture_decision") {
      const stored = await repository.putWorkItemArchitectureDecision(
        {
          workItemId,
          title: request.title,
          url: request.url,
          role: request.role,
        },
        options,
      );
      return context.json(
        { kind: "architecture_decision" as const, ...stored },
        200,
      );
    }
    return context.json(
      await repository.putWorkItemContext({ workItemId, ...request }, options),
      200,
    );
  });

  app.openapi(deleteWorkItemArchitectureDecisionRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    return context.json(
      await repository.removeWorkItemArchitectureDecision(
        { workItemId, ...context.req.valid("json") },
        idempotencyOptions(
          context.req.valid("header")["idempotency-key"],
        ),
      ),
      200,
    );
  });

  app.openapi(putWorkItemReferenceRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const request = context.req.valid("json");
    return context.json(
      await repository.putWorkItemReference(
        { workItemId, ...request },
        idempotencyOptions(
          context.req.valid("header")["idempotency-key"],
        ),
      ),
      200,
    );
  });

  app.openapi(refreshPullRequestRoute, async (context) => {
    return context.json(
      await repository.refreshPullRequest(
        context.req.valid("json"),
        idempotencyOptions(
          context.req.valid("header")["idempotency-key"],
        ),
      ),
      200,
    );
  });

  app.openapi(listWorkItemPullRequestsRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const resolved = await repository.resolveWorkItemContext(workItemId);
    return context.json(
      {
        items: resolved.filter(
          (item): item is Extract<
            ResolvedWorkItemContext,
            { kind: "pull_request" }
          > => item.kind === "pull_request",
        ),
      },
      200,
    );
  });

  app.openapi(putWorkItemPullRequestRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const request = { workItemId, ...context.req.valid("json") };
    const linked = await repository.putWorkItemPullRequest(
      request,
      idempotencyOptions(
        context.req.valid("header")["idempotency-key"],
      ),
    );
    return context.json(linked, 200);
  });

  app.openapi(createWorkItemRoute, async (context) => {
    const request = context.req.valid("json");
    const headers = context.req.valid("header");
    await repository.createWorkItem(
      request,
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(
      serializeWorkItem(await repository.getWorkItem(request.id)),
      201,
    );
  });

  app.openapi(putWorkItemParentRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const { parentId } = context.req.valid("json");
    const headers = context.req.valid("header");
    await repository.reparentWorkItem(
      workItemId,
      parentId,
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(
      serializeWorkItem(await repository.getWorkItem(workItemId)),
      200,
    );
  });

  app.openapi(moveWorkItemPriorityRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const request = context.req.valid("json");
    const headers = context.req.valid("header");
    await repository.moveWorkItemPriority(
      workItemId,
      request,
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(
      serializeWorkItem(await repository.getWorkItem(workItemId)),
      200,
    );
  });

  app.openapi(putWorkItemSchedulingScopeRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const request = context.req.valid("json");
    const headers = context.req.valid("header");
    await repository.setWorkItemSchedulingScope(
      workItemId,
      request,
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(
      serializeWorkItem(await repository.getWorkItem(workItemId)),
      200,
    );
  });

  app.openapi(expediteWorkItemRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const { reason } = context.req.valid("json");
    const headers = context.req.valid("header");
    await repository.expediteWorkItem(
      workItemId,
      reason,
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(
      serializeWorkItem(await repository.getWorkItem(workItemId)),
      200,
    );
  });

  app.openapi(unexpediteWorkItemRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const headers = context.req.valid("header");
    await repository.unexpediteWorkItem(
      workItemId,
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(
      serializeWorkItem(await repository.getWorkItem(workItemId)),
      200,
    );
  });

  app.openapi(createDependencyRoute, async (context) => {
    const dependency = context.req.valid("json");
    const headers = context.req.valid("header");
    await repository.addDependency(
      dependency,
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(dependency, 201);
  });

  app.openapi(deleteDependencyRoute, async (context) => {
    const dependency = context.req.valid("json");
    const headers = context.req.valid("header");
    await repository.removeDependency(
      dependency,
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(dependency, 200);
  });

  app.openapi(createNoteRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const request = context.req.valid("json");
    const headers = context.req.valid("header");
    const created = await repository.createNote(
      { ...request, workItemId },
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(serializeNote(created), 201);
  });

  app.openapi(createPostReleaseNoteRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const request = context.req.valid("json");
    const headers = context.req.valid("header");
    const created = await repository.createPostReleaseNote(
      { ...request, workItemId },
      idempotencyOptions(headers["idempotency-key"]),
    );
    return context.json(serializeNote(created), 201);
  });

  // Nonempty metadata pages prove existence through their ticket foreign keys.
  app.openapi(listWorkItemNotesRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const { cursor, limit } = context.req.valid("query");
    const notes = await repository.listNotes({
      workItemId,
      ...(cursor === undefined ? {} : { cursor }),
      limit: limit + 1,
    });
    if (notes.length === 0) {
      await repository.assertWorkItemExists(workItemId);
    }
    const page = notes.slice(0, limit);
    const last = page.at(-1);
    return context.json(
      {
        items: page.map(serializeNote),
        nextCursor: notes.length > limit && last ? last.id : null,
      },
      200,
    );
  });

  app.openapi(listWorkItemEventsRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const { afterSequence, lifecycle, limit, type } =
      context.req.valid("query");
    const events = await repository.listEvents({
      workItemId,
      ...(type === undefined ? {} : { type }),
      ...(lifecycle === undefined ? {} : { lifecycle }),
      ...(afterSequence === undefined ? {} : { afterSequence }),
      limit: limit + 1,
    });
    if (events.length === 0) {
      await repository.assertWorkItemExists(workItemId);
    }
    const page = events.slice(0, limit);
    return context.json(
      {
        items: page.map(serializeEvent),
        nextCursor:
          events.length > limit ? (page.at(-1)?.sequence ?? null) : null,
      },
      200,
    );
  });

  app.openapi(listWorkItemDependenciesRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const { cursor, limit } = context.req.valid("query");
    const dependencies = await repository.listDependencies({
      workItemId,
      ...(cursor === undefined
        ? {}
        : { cursor: decodeWorkItemDependencyCursor(cursor) }),
      limit: limit + 1,
    });
    if (dependencies.length === 0) {
      await repository.assertWorkItemExists(workItemId);
    }
    const page = dependencies.slice(0, limit);
    const last = page.at(-1);
    return context.json(
      {
        items: page,
        nextCursor:
          dependencies.length > limit && last
            ? encodeWorkItemDependencyCursor(last)
            : null,
      },
      200,
    );
  });

  app.openapi(listWorkItemLeasesRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const { afterEpoch, limit } = context.req.valid("query");
    const leases = await repository.listLeases({
      workItemId,
      ...(afterEpoch === undefined ? {} : { afterEpoch }),
      limit: limit + 1,
    });
    if (leases.length === 0) {
      await repository.assertWorkItemExists(workItemId);
    }
    const page = leases.slice(0, limit);
    return context.json(
      {
        items: page.map(serializeLease),
        nextCursor: leases.length > limit ? (page.at(-1)?.epoch ?? null) : null,
      },
      200,
    );
  });

  app.openapi(listAttentionRequestsRoute, async (context) => {
    const { blocking, cursor, limit, state, workItemId } =
      context.req.valid("query");
    const requests = await repository.listAttentionRequests({
      ...(workItemId === undefined ? {} : { workItemId }),
      ...(state === "all" ? {} : { state }),
      limit: limit + 1,
      ...(blocking === undefined ? {} : { blocking: blocking === "true" }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (workItemId !== undefined && requests.length === 0) {
      await repository.assertWorkItemExists(workItemId);
    }
    const page = requests.slice(0, limit);
    return context.json(
      {
        items: page.map(serializeAttentionRequestReadModel),
        nextCursor: requests.length > limit ? (page.at(-1)?.id ?? null) : null,
      },
      200,
    );
  });

  app.openapi(createAttentionRequestRoute, async (context) => {
    const request = context.req.valid("json");
    const headers = context.req.valid("header");
    const created = await repository.createAttentionRequest(
      request,
      idempotencyOptions(headers["idempotency-key"]),
    );
    const item = await repository.getWorkItem(request.workItemId);
    return context.json(
      {
        attentionRequest: serializeAttentionRequest(
          created.attentionRequest,
        ),
        endedLease: created.endedLease
          ? serializeLease(created.endedLease)
          : null,
        workItem: serializeWorkItem(item),
      },
      201,
    );
  });

  app.openapi(resolveAttentionRequestRoute, async (context) => {
    const { attentionRequestId } = context.req.valid("param");
    const request = context.req.valid("json");
    const headers = context.req.valid("header");
    const resolved = await repository.resolveAttentionRequest(
      { ...request, attentionRequestId },
      idempotencyOptions(headers["idempotency-key"]),
    );
    const item = await repository.getWorkItem(resolved.workItemId);
    return context.json(
      {
        resolution: serializeAttentionResolution(resolved.resolution),
        workItem: serializeWorkItem(item),
      },
      201,
    );
  });

  app.openapi(createLeaseRoute, async (context) => {
    const request = context.req.valid("json");
    const selection =
      "workItemId" in request
        ? { workItemId: request.workItemId }
        : selectionScopeFrom(request);
    const claimed = await repository.claimWorkItem({
      leaseId: createLeaseId(),
      workerId: request.workerId,
      leaseDurationSeconds: request.leaseDurationSeconds,
      ...selection,
    });
    if (!claimed) {
      return context.json(
        {
          error: {
            code: "work_item_not_claimable",
            message: "workItemId" in request
              ? `Work item ${request.workItemId} is neither ready nor recoverable stale work.`
              : "No never-started ready work item is currently claimable. Specify a ticket ID to continue or recover earlier work.",
          },
        },
        409,
      );
    }
    try {
      const item = await repository.getWorkItem(claimed.workItemId);
      return context.json(
        {
          lease: serializeLease(claimed),
          workItem: serializeWorkItem(item),
          context: [
            ...(await resolveContextWithEvidence(claimed.workItemId)),
          ],
        },
        201,
      );
    } catch (error) {
      if (classifyRetryableDatabaseFailure(error) !== undefined) {
        throw new UncertainClaimOutcomeError(error);
      }
      throw error;
    }
  });

  app.openapi(renewLeaseRoute, async (context) => {
    const { leaseId } = context.req.valid("param");
    const request = context.req.valid("json");
    const renewed = await repository.renewLease({ leaseId, ...request });
    return context.json({ lease: serializeLease(renewed) }, 200);
  });

  app.openapi(releaseWorkItemRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const request = context.req.valid("json");
    const result = await repository.terminateClaimedWorkItem({
      ...request,
      workItemId,
      outcome: "released",
    });
    const item = await repository.getWorkItem(workItemId);
    return context.json(
      {
        lease: serializeLease(result.lease),
        workItem: serializeWorkItem(item),
        unblockedWorkItemIds: [...result.unblockedWorkItemIds],
      },
      201,
    );
  });

  app.openapi(cancelWorkItemRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const request = context.req.valid("json");
    const result = await repository.terminateClaimedWorkItem({
      ...request,
      workItemId,
      outcome: "cancelled",
    });
    const item = await repository.getWorkItem(workItemId);
    return context.json(
      { lease: serializeLease(result.lease), workItem: serializeWorkItem(item) },
      201,
    );
  });

  app.openapi(createDecompositionRoute, async (context) => {
    const { workItemId } = context.req.valid("param");
    const request = context.req.valid("json");
    const headers = context.req.valid("header");
    const decomposed = await repository.decomposeClaimedWorkItem(
      { ...request, workItemId },
      idempotencyOptions(headers["idempotency-key"]),
    );
    const workItemIds = [
      workItemId,
      ...decomposed.children.map(({ workItem }) => workItem.id),
    ];
    const items = await repository.listWorkItemPage({
      workItemIds,
      limit: workItemIds.length,
    });
    const projection = new Map(items.map((item) => [item.id, item]));
    const parent = projection.get(workItemId);
    if (!parent) throw new Error("Decomposition parent projection is missing.");
    return context.json(
      {
        parent: serializeWorkItem(parent),
        children: decomposed.children.map(({ rank, workItem: created }) => {
          const child = projection.get(created.id);
          if (!child) {
            throw new Error("Decomposition child projection is missing.");
          }
          return { rank, workItem: serializeWorkItem(child) };
        }),
        dependencies: [...decomposed.dependencies],
        endedLease: serializeLease(decomposed.endedLease),
        claimedLease: decomposed.claimedLease
          ? serializeLease(decomposed.claimedLease)
          : null,
      },
      201,
    );
  });

  app.all("/mcp", (context) =>
    handleWorkGraphMcpRequest(context.req.raw, (request) =>
      app.request(request),
    ),
  );

  return app;
};

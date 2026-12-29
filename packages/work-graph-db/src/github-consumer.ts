import { createHash } from "node:crypto";
import { and, eq, inArray, or } from "drizzle-orm";
import {
  type GitHubDelivery,
  type GitHubDeliveryDisposition,
  type GitHubObservation,
  InvalidGitHubDelivery,
  normalizeGitHubDelivery,
  type PullRequestSnapshot,
  WorkGraphError,
} from "work-graph-domain";
import type { Db, DbTransaction } from "./connection";
import {
  appendCorrelatedEvidence,
  correlateWaitingDeliveries,
} from "./github-correlation";
import { WorkGraphRepository } from "./repository";
import {
  githubDeliveryProcessing,
  graphMutationLock,
  pullRequest,
  workItemPullRequest,
} from "./schema";

async function previousTerminalDisposition(
  transaction: DbTransaction,
  deliveryId: string,
) {
  // Share the PR/link event lock so association and projection are atomic
  // with explicit links and concurrent consumers, including redeliveries.
  await transaction
    .select()
    .from(graphMutationLock)
    .where(eq(graphMutationLock.id, "event-sequence"))
    .for("update");
  const [previous] = await transaction
    .select({
      disposition: githubDeliveryProcessing.disposition,
      commitSha: githubDeliveryProcessing.commitSha,
    })
    .from(githubDeliveryProcessing)
    .where(eq(githubDeliveryProcessing.deliveryId, deliveryId));
  return previous?.disposition === "processed" ||
    previous?.disposition === "ignored"
    ? previous
    : undefined;
}

async function processObservation(
  transaction: DbTransaction,
  raw: GitHubObservation | null,
  ingestedAt: string,
): Promise<{
  disposition: GitHubDeliveryDisposition;
  observation: GitHubObservation | null;
}> {
  const scopedRepository = new WorkGraphRepository(transaction);
  const recordEvidence = (
    input: Parameters<WorkGraphRepository["recordEvidenceObservation"]>[0],
  ) => scopedRepository.recordEvidenceObservation(input, { projectCurrent: false });
  const recordDeliveryAction = async (observationId: string) => {
    await scopedRepository.recordDeliveryActionObservation(observationId);
  };
  const observation =
    raw === null
      ? null
      : { ...raw, evidence: { ...raw.evidence, ingestedAt } };
  if (observation?.pullRequest) {
    await refreshObservedPullRequest(transaction, observation.pullRequest);
  }
  const disposition =
    observation === null
      ? "ignored"
      : await appendCorrelatedEvidence(
          transaction,
          observation,
          recordEvidence,
          recordDeliveryAction,
        );
  if (observation?.pullRequest) {
    await correlateWaitingDeliveries(
      transaction,
      observation.pullRequest,
      recordEvidence,
      recordDeliveryAction,
    );
  }
  return { disposition, observation };
}

async function storeProcessingDisposition(
  transaction: DbTransaction,
  delivery: GitHubDelivery,
  disposition: GitHubDeliveryDisposition,
  observation: GitHubObservation | null,
): Promise<void> {
  await transaction
    .insert(githubDeliveryProcessing)
    .values({
      deliveryId: delivery.deliveryId,
      repository: delivery.repository.toLowerCase(),
      commitSha: observation?.evidence.commitSha ?? null,
      disposition,
      observation,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: githubDeliveryProcessing.deliveryId,
      set: {
        disposition,
        observation,
        failureCode: null,
        updatedAt: new Date(),
      },
    });
}

function evaluationId(deliveryId: string, workItemId: string): string {
  const bytes = createHash("sha256")
    .update("github-completion-candidate\0")
    .update(deliveryId)
    .update("\0")
    .update(workItemId)
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Converts a GitHub transport delivery into correlated evidence. On successful
 * processing, the database transaction stores the observation and disposition
 * atomically. Completion-policy evaluation starts only after it commits.
 *
 * The caller supplies evidence. A stored completion policy is the only route
 * from the resulting facts to a work-item state change.
 */
export class GitHubDeliveryConsumer {
  constructor(private readonly db: Db) {}

  private readonly receipts = new Map<string, { payloadDigest: string; ingestedAt: string }>();

  // Only newly inserted receipts can skip replay validation. Conflicts and
  // malformed batches take the normal per-message path with individual retries.
  async prepareBatch(deliveries: readonly GitHubDelivery[]): Promise<void> {
    this.receipts.clear();
    if (deliveries.length < 2) return;
    const ingestedAt = new Date().toISOString();
    const inserted = await new WorkGraphRepository(this.db).insertExternalDeliveries(
      deliveries.map(({ deliveryId, payloadDigest, receivedAt }) => ({
        provider: "github", externalId: deliveryId, payloadDigest, receivedAt, ingestedAt,
      })),
    );
    for (const row of inserted) {
      this.receipts.set(row.externalId, { payloadDigest: row.payloadDigest, ingestedAt });
    }
  }

  async consume(delivery: GitHubDelivery): Promise<GitHubDeliveryDisposition> {
    const repository = new WorkGraphRepository(this.db);
    const prepared = this.receipts.get(delivery.deliveryId);
    this.receipts.delete(delivery.deliveryId);
    const receipt = prepared && prepared.payloadDigest === delivery.payloadDigest
      ? prepared
      : await repository.recordExternalDelivery({
          provider: "github",
          externalId: delivery.deliveryId,
          payloadDigest: delivery.payloadDigest,
          receivedAt: delivery.receivedAt,
          ingestedAt: new Date().toISOString(),
        });
    try {
      const normalized = normalizeGitHubDelivery(delivery);
      if (
        normalized?.pullRequest &&
        normalized.deliveryMetadata !== undefined
      ) {
        // The observed PR is reconciled in the delivery transaction below.
        // Other open PRs are covered by bounded scheduled replay, avoiding a
        // repository-wide fan-out inside one observer invocation.
        await repository.putDeliveryMetadataRevision(
          normalized.deliveryMetadata,
          normalized.deliveryMetadataCreatedAt ?? receipt.ingestedAt,
          { reconcileLinkedPullRequests: false },
        );
      }
      const { disposition, commitSha } = await this.db.transaction(async (transaction) => {
        const previous = await previousTerminalDisposition(
          transaction,
          delivery.deliveryId,
        );
        if (previous !== undefined) return previous;
        const { disposition, observation } = await processObservation(
          transaction,
          normalized,
          receipt.ingestedAt,
        );
        await storeProcessingDisposition(
          transaction,
          delivery,
          disposition,
          observation,
        );
        return { disposition, commitSha: observation?.evidence.commitSha ?? null };
      });
      if (commitSha) {
        const targets = await this.db
          .selectDistinct({ workItemId: workItemPullRequest.workItemId })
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
              eq(workItemPullRequest.role, "implementation"),
              eq(pullRequest.repository, delivery.repository.toLowerCase()),
              or(
                eq(pullRequest.headSha, commitSha),
                eq(pullRequest.acceptedHeadSha, commitSha),
                eq(pullRequest.mergeCommitSha, commitSha),
              ),
            ),
          );
        const evaluatedAt = receipt.ingestedAt;
        await Promise.all(
          targets.map((target) =>
            repository.evaluateCompletionCandidateAndReleaseIfConfigured({
              id: evaluationId(delivery.deliveryId, target.workItemId),
              workItemId: target.workItemId,
              evaluatedAt,
            }),
          ),
        );
      }
      return disposition;
    } catch (error) {
      // Do not persist payloads, SQL errors, connection strings, or credentials.
      const failureCode =
        error instanceof InvalidGitHubDelivery ||
        error instanceof WorkGraphError
          ? "invalid_observation"
          : "processing_failed";
      try {
        await this.db
          .insert(githubDeliveryProcessing)
          .values({
            deliveryId: delivery.deliveryId,
            repository: delivery.repository.toLowerCase(),
            disposition: "failed",
            failureCode,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: githubDeliveryProcessing.deliveryId,
            set: { disposition: "failed", failureCode, updatedAt: new Date() },
            setWhere: inArray(githubDeliveryProcessing.disposition, [
              "failed",
              "unmatched",
            ]),
          });
      } catch {
        // A broken connection cannot record its own failure. Preserve the
        // original classified error so an idempotent caller can retry it.
        console.error(
          JSON.stringify({
            operation: "github-delivery-failure-recording-failed",
            deliveryId: delivery.deliveryId,
            failureCode,
          }),
        );
      }
      throw error;
    }
  }
}

async function refreshObservedPullRequest(
  transaction: DbTransaction,
  snapshot: PullRequestSnapshot,
): Promise<void> {
  const [current] = await transaction
    .select()
    .from(pullRequest)
    .where(
      and(
        eq(pullRequest.repository, snapshot.repository),
        eq(pullRequest.number, snapshot.number),
      ),
    );
  // A late open snapshot cannot undo a merge, even at equal provider times.
  if (current?.state !== "merged" || snapshot.state === "merged") {
    await new WorkGraphRepository(transaction).refreshPullRequest(snapshot);
  }
}

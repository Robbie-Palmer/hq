import { and, eq, exists, inArray, lt, or, sql } from "drizzle-orm";
import {
  InvalidGitHubDelivery,
  type DeliveryEvidenceObservation,
  type GitHubDeliveryDisposition,
  type GitHubObservation,
  type PullRequestSnapshot,
} from "work-graph-domain";
import type { DbTransaction } from "./connection";
import {
  currentDeliveryEvidence,
  deliveryEvidenceObservation,
  githubDeliveryProcessing,
  pullRequest,
  workItemPullRequest,
} from "./schema";
type EvidenceRecorder = (
  observation: DeliveryEvidenceObservation,
) => Promise<DeliveryEvidenceObservation>;
type DeliveryActionRecorder = (observationId: string) => Promise<void>;

function factIdentity(observation: DeliveryEvidenceObservation): string {
  return JSON.stringify([
    observation.repository,
    observation.commitSha,
    observation.kind,
    observation.state,
    observation.name,
    observation.environment,
    observation.providerObservedAt,
  ]);
}

export async function appendCorrelatedEvidence(
  transaction: DbTransaction,
  observation: GitHubObservation,
  recordEvidence: EvidenceRecorder,
  recordDeliveryAction?: DeliveryActionRecorder,
): Promise<GitHubDeliveryDisposition> {
  const fact = observation.evidence;
  const [existing] = await transaction
    .select()
    .from(deliveryEvidenceObservation)
    .where(
      and(
        eq(deliveryEvidenceObservation.provider, fact.provider),
        eq(deliveryEvidenceObservation.kind, fact.kind),
        eq(deliveryEvidenceObservation.externalId, fact.externalId),
        eq(
          deliveryEvidenceObservation.providerObservedAt,
          new Date(fact.providerObservedAt),
        ),
        eq(deliveryEvidenceObservation.state, fact.state),
      ),
    );
  if (existing) {
    if (
      factIdentity({
        ...existing,
        providerObservedAt: existing.providerObservedAt.toISOString(),
        ingestedAt: existing.ingestedAt.toISOString(),
      }) !== factIdentity(fact)
    ) {
      throw new InvalidGitHubDelivery();
    }
    await projectObservation(transaction, existing.id, observation);
    await recordDeliveryAction?.(existing.id);
    return "processed";
  }
  const candidates = await transaction
    .selectDistinct({
      repository: pullRequest.repository,
      number: pullRequest.number,
      headSha: pullRequest.headSha,
      acceptedHeadSha: pullRequest.acceptedHeadSha,
      mergeCommitSha: pullRequest.mergeCommitSha,
    })
    .from(pullRequest)
    .innerJoin(
      workItemPullRequest,
      and(
        eq(pullRequest.repository, workItemPullRequest.repository),
        eq(pullRequest.number, workItemPullRequest.number),
        eq(workItemPullRequest.role, "implementation"),
      ),
    )
    .where(
      and(
        eq(pullRequest.repository, fact.repository),
        observation.pullRequest
          ? eq(pullRequest.number, observation.pullRequest.number)
          : undefined,
        sql`(${pullRequest.headSha} = ${fact.commitSha} or ${pullRequest.acceptedHeadSha} = ${fact.commitSha} or ${pullRequest.mergeCommitSha} = ${fact.commitSha})`,
      ),
    );
  // A shared commit cannot choose between two different implementation PRs.
  // Keep the fact for reconciliation instead of inventing a single provenance.
  if (candidates.length !== 1) return "unmatched";
  const match = candidates[0];
  if (!match) return "unmatched";
  const isHeadCi =
    fact.kind === "ci" &&
    (match.headSha === fact.commitSha ||
      match.acceptedHeadSha === fact.commitSha);
  const stored = await recordEvidence({
    ...fact,
    correlationKind:
      !isHeadCi && match.mergeCommitSha === fact.commitSha
        ? "pull_request_merge"
        : "pull_request_head",
    pullRequestRepository: match.repository,
    pullRequestNumber: match.number,
  });
  await projectObservation(transaction, stored.id, observation);
  await recordDeliveryAction?.(stored.id);
  return "processed";
}

async function projectObservation(
  transaction: DbTransaction,
  observationId: string,
  observation: GitHubObservation,
): Promise<void> {
  const fact = observation.evidence;
  const projection = {
    provider: fact.provider,
    kind: fact.kind,
    externalId: fact.externalId,
    observationId,
    providerObservedAt: new Date(fact.providerObservedAt),
    providerSequence: observation.providerSequence,
    projectedAt: new Date(fact.ingestedAt),
  };
  await transaction
    .insert(currentDeliveryEvidence)
    .values(projection)
    .onConflictDoUpdate({
      target: [
        currentDeliveryEvidence.provider,
        currentDeliveryEvidence.kind,
        currentDeliveryEvidence.externalId,
      ],
      set: projection,
      setWhere: or(
        lt(
          currentDeliveryEvidence.providerObservedAt,
          projection.providerObservedAt,
        ),
        and(
          eq(
            currentDeliveryEvidence.providerObservedAt,
            projection.providerObservedAt,
          ),
          sql`coalesce(${currentDeliveryEvidence.providerSequence}, -1) < ${projection.providerSequence}`,
        ),
      ),
    });
}

export async function correlateWaitingDeliveries(
  transaction: DbTransaction,
  snapshot: PullRequestSnapshot,
  recordEvidence: EvidenceRecorder,
  recordDeliveryAction?: DeliveryActionRecorder,
): Promise<void> {
  const commits = [
    snapshot.headSha,
    snapshot.acceptedHeadSha,
    snapshot.mergeCommitSha,
  ].filter((value): value is string => value !== null);
  // Without an implementation link, another snapshot cannot newly correlate
  // these commits. Keep replays of recorded identities eligible for validation.
  const linked = transaction
    .select({ number: pullRequest.number })
    .from(pullRequest)
    .innerJoin(workItemPullRequest, and(
      eq(pullRequest.repository, workItemPullRequest.repository),
      eq(pullRequest.number, workItemPullRequest.number),
      eq(workItemPullRequest.role, "implementation"),
    ))
    .where(and(
      eq(pullRequest.repository, snapshot.repository),
      or(
        inArray(pullRequest.headSha, commits),
        inArray(pullRequest.acceptedHeadSha, commits),
        inArray(pullRequest.mergeCommitSha, commits),
      ),
    ));
  const recorded = transaction
    .select({ id: deliveryEvidenceObservation.id })
    .from(deliveryEvidenceObservation)
    .where(and(
      eq(deliveryEvidenceObservation.provider, "github"),
      eq(deliveryEvidenceObservation.kind,
        sql`(${githubDeliveryProcessing.observation} #>> '{evidence,kind}')::delivery_evidence_kind`),
      eq(deliveryEvidenceObservation.externalId,
        sql`${githubDeliveryProcessing.observation} #>> '{evidence,externalId}'`),
    ));
  const waiting = await transaction
    .select({
      deliveryId: githubDeliveryProcessing.deliveryId,
      observation: githubDeliveryProcessing.observation,
    })
    .from(githubDeliveryProcessing)
    .where(
      and(
        eq(githubDeliveryProcessing.repository, snapshot.repository),
        eq(githubDeliveryProcessing.disposition, "unmatched"),
        inArray(githubDeliveryProcessing.commitSha, commits),
        or(exists(linked), exists(recorded)),
      ),
    );
  const processed: string[] = [];
  for (const item of waiting) {
    if (!item.observation) continue;
    const disposition = await appendCorrelatedEvidence( // NOSONAR: Nested savepoints share one transaction and must run serially.
      transaction,
      item.observation,
      recordEvidence,
      recordDeliveryAction,
    );
    if (disposition === "processed") processed.push(item.deliveryId);
  }
  if (processed.length > 0) {
    await transaction
      .update(githubDeliveryProcessing)
      .set({ disposition: "processed", updatedAt: new Date() })
      .where(inArray(githubDeliveryProcessing.deliveryId, processed));
  }
}

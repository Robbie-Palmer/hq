import { encryptedContentClasses, retentionDays } from "./object-storage";

// This describes required controls. An inventory entry is not a deployment
// attestation or a successful private-mail rehearsal.
type Store = {
  owner: string;
  location: string;
  dataClass: string;
  encryption: string;
  retention: string;
  restore: string;
  deletion: string;
  verification: string;
  tables?: readonly string[];
};

const database = {
  owner: "Inbox Signal data service",
  encryption: "TLS and Neon storage encryption. Keep raw bytes and unwrapped keys out of SQL.",
  restore: "Restore to an isolated branch, reconcile later purges and destroy the branch within 24 hours.",
};

export const databaseStores = [
  {
    ...database,
    location: "Neon / provider connections",
    tables: ["mailbox_account", "provider_sync_state"],
    dataClass: "Account identity, sync cursors and provider state",
    retention: "While connected. Retain only an opaque archive identity when retained objects require it.",
    deletion: "Revoke provider grants on disconnect. Remove cursors and scrub identity fields.",
    verification: "Check grant revocation and query both tables for remaining provider identifiers.",
  },
  {
    ...database,
    location: "Neon / archive catalogue",
    tables: ["mail_message", "mail_attachment", "content_hash", "content_object"],
    dataClass: "Message and attachment metadata, digests, object references and wrapped keys",
    retention: "Follow the associated archive object through its recovery period.",
    deletion: "After final archive approval, remove metadata and release hashes only after the last reference.",
    verification: "Check all four tables by deletion scope. Verify remaining shared hashes have live references.",
  },
  {
    ...database,
    location: "Neon / evidence",
    tables: ["evidence"],
    dataClass: "Evidence locators, content digests and links to derived facts",
    retention: "Until source purge. Remove unsupported derived facts within 24 hours unless separately retained.",
    deletion: "Unlink purged sources and prune unsupported facts.",
    verification: "Query links by source and confirm remaining facts have live evidence or independent retention.",
  },
  {
    ...database,
    location: "Neon / action review",
    tables: ["action_proposal", "action_manifest", "approval", "action_outcome", "idempotency_key"],
    dataClass: "Review text, immutable operations, approvals, provider outcomes and retry details",
    retention: "Expire reversible details within 30 days of execution or on earlier archive purge.",
    deletion: "Invalidate manifests and remove identifying details and cached results. Preserve replay protection.",
    verification: "Query every action table by proposal and account scope. Reject replay of expired approvals.",
  },
  {
    ...database,
    location: "Neon / append-only audit",
    tables: ["audit_event"],
    dataClass: "Operational outcomes with random event IDs and no mailbox link",
    retention: "Keep only content-free audit outcomes. Reject linked IDs and free text at admission.",
    deletion: "Block private data at admission. Escalate contamination for a controlled audit migration.",
    verification: "Check event fields for prohibited content and confirm append-only triggers remain active.",
  },
] as const satisfies readonly Store[];

const objectRetention = {
  raw_mime: "Retain until approved archive purge. Enforce the seven-day lock.",
  attachment: "Retain with the archive until approved purge.",
  retained_document: "Enforce the seven-day lock. Review the retention reason annually and allow 30 days for recovery.",
  evaluation_sample: "Expire within 180 days of sampling or earlier on archive purge.",
  export_bundle: "Delete within 24 hours or earlier on archive purge.",
  temporary_work: "Delete within 24 hours or earlier on archive purge.",
};

export const objectStores = encryptedContentClasses.map((dataClass) => ({
  dataClass,
  owner: "Mail content service",
  location: `Private R2 / inbox-signal/v1/${dataClass}/`,
  encryption: "Per-object AES-256-GCM with identity AAD and versioned AES-256-KW wrapping before upload.",
  retention: objectRetention[dataClass],
  expirationDays: retentionDays(dataClass),
  restore: "Verify the object version and decrypt through the content service before the final purge.",
  deletion: "Issue explicit object deletion after applicable approvals and lock expiry.",
  verification: "Require a missing direct lookup and absence from every page of the prefix listing.",
}));

const sample = {
  owner: "Evaluation pipeline",
  dataClass: "Private evaluation samples",
  encryption: "Keep the original encrypted envelopes in the remote and managed caches.",
  retention: "At most 180 days from sample creation or earlier on archive purge.",
  restore: "Rehydrate only unexpired samples from retained encrypted data.",
  deletion: "Remove pointers and garbage-collect unreferenced private objects.",
};

const diagnostics = {
  owner: "Inbox Signal operations",
  encryption: "TLS and provider storage encryption. Disallow mail content and stable identifiers.",
  restore: "No recovery of expired observations.",
  deletion: "Expire automatically and investigate any prohibited dimensions.",
  verification: "Check retention settings and search for synthetic canaries and prohibited fields.",
};

export const storeInventory: readonly Store[] = [
  {
    owner: "Mac operator",
    location: "Mac / Inbox Signal import process and private import policy",
    dataClass: "Approved INBOX UIDs, public identities, transient credentials and raw mail",
    encryption: "Owner-only policy file, Proton Pass secrets, pinned STARTTLS and private HTTPS.",
    retention: "One process per batch. Remove the policy when the batch closes.",
    restore: "Reissue the scope after confirming the server cursor. Never spool mail.",
    deletion: "Clear message buffers, exit the child, remove the policy and revoke the adapter key.",
    verification: "Check the child exited, the policy is absent and retired grants fail.",
  },
  {
    owner: "Mail content service",
    location: "Private R2 / proton-envelopes/v1/",
    dataClass: "Object identity, encryption parameters and wrapped data key",
    encryption: "AES-KW under the Worker key. No unwrapped data keys or message bytes.",
    retention: "Follow the associated ciphertext through the recovery window.",
    restore: "Verify the authenticated ciphertext and catalogue against the current journal.",
    deletion: "Remove the envelope after verifying ciphertext absence.",
    verification: "Require both direct lookup and prefix listing to show absence.",
  },
  {
    owner: "Mail content service",
    location: "Private R2 / proton-journal/v1/",
    dataClass: "Opaque source references, object digests, scoped decisions and purge checkpoints",
    encryption: "Private R2 storage encryption and TLS. No mail bytes, addresses or filenames.",
    retention: "Replace each purged record with opaque replay protection while the archive can be restored or resynchronized.",
    restore: "Keep the journal independent of database restores and replay confirmed purges before reopening reads.",
    deletion: "Replace live digests, holds and grants with a tombstone after verifying cleanup.",
    verification: "Restart workerd and replay the operation on a pre-purge database snapshot.",
  },
  ...databaseStores,
  ...objectStores,
  {
    ...database,
    location: "Neon / point-in-time history and isolated restore branches",
    dataClass: "Database snapshots and changes",
    retention: "Six hours of history. Destroy restore branches within 24 hours.",
    deletion: "Expire history and delete restore branches after reconciliation.",
    verification: "Check the earliest restorable timestamp and confirm branch absence through the control plane.",
  },
  {
    ...sample,
    location: "DVC / private remote",
    verification: "Verify each unreferenced digest is absent from the remote, even if Git retains its pointer.",
  },
  {
    ...sample,
    location: "DVC / managed caches",
    verification: "Require absence by digest from every registered cache. An offline cache blocks completion.",
  },
  {
    ...diagnostics,
    location: "Service logs and traces",
    dataClass: "Operational events",
    retention: "14 days",
  },
  {
    ...diagnostics,
    location: "Aggregate telemetry",
    dataClass: "Non-identifying metrics",
    retention: "30 days",
  },
  {
    ...diagnostics,
    location: "Deletion receipts",
    dataClass: "Random operation IDs, timestamps, class totals, outcomes and failed store names",
    retention: "400 days",
  },
  {
    owner: "Mail content service",
    location: "Application read cache",
    dataClass: "Temporary authorized reads",
    encryption: "Process memory only. Never persist decrypted mail.",
    retention: "Request lifetime or earlier invalidation.",
    restore: "Fetch from the archive after checking authorization and deletion state.",
    deletion: "Invalidate affected reads and discard request buffers.",
    verification: "Check warm and cold reads both fail after purge.",
  },
  {
    owner: "Inbox Signal local rehearsal",
    location: "Disposable workerd / SYNTHETIC_ARCHIVE and JOURNAL",
    dataClass: "Synthetic ciphertext, envelopes, opaque object paths, owner decisions and recovery checkpoints",
    encryption: "Fixture AES-GCM envelopes with ephemeral AES-KW keys. Journal metadata stays in a private temporary directory.",
    retention: "Test lifetime only. Never accept private inputs or reuse the fixture keys.",
    restore: "Reopen the independent journal before making a restored synthetic archive readable.",
    deletion: "Verify ciphertext absence before dropping the envelope. Remove both stores on test teardown.",
    verification: "Restart workerd across the delete boundary, check lookup and listing and reapply deletion to restored copies.",
  },
  {
    owner: "Inbox Signal operator",
    location: "Private R2 / inbox-signal/v1/temporary_work/owner-verification/",
    dataClass: "Signed synthetic plan, public signing proof, fixture digests, encrypted objects and recovery journal",
    encryption: "TLS, private bucket, synthetic envelopes rewrapped under the active content key. No private inputs.",
    retention: "Remove commands after each slot and run data after verification. One-day expiry backstop.",
    restore: "Only resume the same synthetic manifest with a new signed reconciliation command.",
    deletion: "Remove the exact command, purge scoped ciphertext and remove journal entries after checking absence.",
    verification: "Check the signed phase, surviving control, restored-copy removal and complete temporary listing.",
  },
  {
    owner: "Vector operator",
    location: "Vector /var/lib/vector-inbox-signal and per-request systemd credentials",
    dataClass: "Bridge-generated login and pinned certificate. No messages or count history.",
    encryption: "Host-key encrypted systemd credentials with read-only per-service delivery.",
    retention: "Until revoked or rotated. Release plaintext when the handler exits.",
    restore: "Reprovision from the trusted Bridge on Vector.",
    deletion: "Stop the socket, drain handlers, remove both encrypted files and revoke exposed credentials.",
    verification: "Check service credential directories and encrypted files are absent and the socket is stopped.",
  },
];

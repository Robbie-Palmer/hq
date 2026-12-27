.mode tabs
WITH nonterminal_status(status) AS (
  VALUES ('pending'), ('starting'), ('running'), ('waiting')
),
thread_state AS (
  SELECT
    t.thread_id,
    t.updated_at,
    t.deleted_at,
    t.archived_at,
    t.payload_json,
    json_extract(t.payload_json, '$.worktreePath') AS worktree_path,
    json_extract(t.payload_json, '$.settledAt') AS settled_at,
    json_extract(t.payload_json, '$.pinnedAt') AS pinned_at
  FROM orchestration_v2_projection_threads AS t
)
SELECT
  t.thread_id,
  t.worktree_path,
  CASE
    WHEN t.deleted_at IS NOT NULL THEN 'deleted'
    WHEN t.archived_at IS NOT NULL THEN 'archived'
    ELSE 'settled'
  END,
  COALESCE(t.deleted_at, t.archived_at, t.settled_at)
FROM thread_state AS t
WHERE t.worktree_path IS NOT NULL
  AND (@thread_id IS NULL OR t.thread_id = @thread_id)
  AND t.pinned_at IS NULL
  AND COALESCE(json_extract(t.payload_json, '$.pendingApprovalCount'), 0) = 0
  AND COALESCE(json_extract(t.payload_json, '$.pendingUserInputCount'), 0) = 0
  AND NOT EXISTS (
    SELECT 1
    FROM orchestration_v2_projection_nodes AS n
    WHERE n.thread_id = t.thread_id
      AND n.kind != 'todo_list'
      AND n.status IN (SELECT status FROM nonterminal_status)
  )
  AND NOT EXISTS (
    SELECT 1
    FROM orchestration_v2_projection_provider_threads AS p
    WHERE p.thread_id = t.thread_id
      AND (
        p.status = 'active'
        OR p.status IN (SELECT status FROM nonterminal_status)
        OR json_array_length(p.payload_json, '$.pendingBackgroundTasks') > 0
      )
  )
  AND NOT EXISTS (
    SELECT 1
    FROM orchestration_v2_projection_provider_sessions AS s
    WHERE s.thread_id = t.thread_id
      AND (
        s.status = 'active'
        OR s.status IN (SELECT status FROM nonterminal_status)
      )
  )
  AND (
    (t.deleted_at IS NOT NULL AND julianday('now') - julianday(t.deleted_at) >= @deleted_days)
    OR (
      t.deleted_at IS NULL
      AND t.archived_at IS NOT NULL
      AND julianday('now') - julianday(t.archived_at) >= @archived_days
    )
    OR (
      t.deleted_at IS NULL
      AND t.archived_at IS NULL
      AND t.settled_at IS NOT NULL
      AND julianday('now') - julianday(t.settled_at) >= @settled_days
      AND julianday('now') - julianday(t.updated_at) >= @settled_days
    )
  )
ORDER BY COALESCE(t.deleted_at, t.archived_at, t.settled_at), t.thread_id;

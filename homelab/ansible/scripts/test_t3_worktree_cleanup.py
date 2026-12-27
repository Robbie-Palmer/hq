import json
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path


SCRIPT = (
    Path(__file__).resolve().parents[1]
    / "roles"
    / "t3_worktree_cleanup"
    / "files"
    / "t3-worktree-cleanup.sh"
)
SQL_DIRECTORY = SCRIPT.parent / "sql"


class T3WorktreeCleanupTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.base = Path(self.temporary_directory.name)
        self.repository = self.base / "repository"
        self.worktree_root = self.base / "home" / ".t3" / "worktrees"
        self.state_directory = self.base / "state"
        self.database = self.base / "statev2.sqlite"
        self.worktree_root.mkdir(parents=True)

        self.git("init", "--initial-branch=main", str(self.repository), cwd=self.base)
        self.git("config", "user.name", "T3 Cleanup Test")
        self.git("config", "user.email", "cleanup@example.invalid")
        (self.repository / "tracked.txt").write_text("original\n")
        self.git("add", "tracked.txt")
        self.git("commit", "-m", "initial")

        with sqlite3.connect(self.database) as connection:
            connection.executescript(
                """
                CREATE TABLE orchestration_v2_projection_threads (
                    thread_id TEXT PRIMARY KEY,
                    updated_at TEXT NOT NULL,
                    deleted_at TEXT,
                    archived_at TEXT,
                    payload_json TEXT NOT NULL
                );
                CREATE TABLE orchestration_v2_projection_nodes (
                    node_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    status TEXT NOT NULL
                );
                CREATE TABLE orchestration_v2_projection_provider_threads (
                    provider_thread_id TEXT PRIMARY KEY,
                    thread_id TEXT,
                    status TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                );
                CREATE TABLE orchestration_v2_projection_provider_sessions (
                    provider_session_id TEXT PRIMARY KEY,
                    thread_id TEXT,
                    status TEXT NOT NULL
                );
                """
            )

    def tearDown(self) -> None:
        self.temporary_directory.cleanup()

    def git(self, *arguments: str, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["/usr/bin/git", *arguments],
            cwd=cwd or self.repository,
            check=True,
            text=True,
            capture_output=True,
        )

    def add_worktree(
        self,
        thread_id: str,
        *,
        lifecycle: str = "settled",
        lifecycle_at: str = "2020-01-01T00:00:00Z",
        session_status: str = "stopped",
        runtime_status: str = "stopped",
        node_status: str | None = None,
        node_kind: str = "root_turn",
        pending_background_tasks: bool = False,
        pinned: bool = False,
        dirty: bool = False,
    ) -> Path:
        filesystem_id = thread_id.replace(":", "-")
        path = self.worktree_root / "project" / f"t3code-{filesystem_id}"
        path.parent.mkdir(parents=True, exist_ok=True)
        self.git("worktree", "add", "-b", f"t3code/{filesystem_id}", str(path))

        lifecycle_values = {"deleted": None, "archived": None, "settled": None}
        lifecycle_values[lifecycle] = lifecycle_at
        with sqlite3.connect(self.database) as connection:
            payload = {
                "worktreePath": str(path),
                "settledAt": lifecycle_values["settled"],
                "pinnedAt": lifecycle_at if pinned else None,
                "pendingApprovalCount": 0,
                "pendingUserInputCount": 0,
            }
            connection.execute(
                """
                INSERT INTO orchestration_v2_projection_threads (
                    thread_id,
                    updated_at,
                    deleted_at,
                    archived_at,
                    payload_json
                ) VALUES (?, ?, ?, ?, ?)
                """,
                (
                    thread_id,
                    lifecycle_at,
                    lifecycle_values["deleted"],
                    lifecycle_values["archived"],
                    json.dumps(payload),
                ),
            )
            connection.execute(
                "INSERT INTO orchestration_v2_projection_provider_sessions VALUES (?, ?, ?)",
                (f"session-{thread_id}", thread_id, session_status),
            )
            connection.execute(
                """
                INSERT INTO orchestration_v2_projection_provider_threads (
                    provider_thread_id,
                    thread_id,
                    status,
                    payload_json
                ) VALUES (?, ?, ?, ?)
                """,
                (
                    f"provider-{thread_id}",
                    thread_id,
                    runtime_status,
                    json.dumps(
                        {
                            "pendingBackgroundTasks": (
                                [{"taskId": "background-task"}]
                                if pending_background_tasks
                                else []
                            )
                        }
                    ),
                ),
            )
            if node_status is not None:
                connection.execute(
                    "INSERT INTO orchestration_v2_projection_nodes VALUES (?, ?, ?, ?)",
                    (f"node-{thread_id}", thread_id, node_kind, node_status),
                )

        if dirty:
            (path / "tracked.txt").write_text("changed\n")
            (path / "untracked.txt").write_text("recover me\n")
        return path

    def run_cleanup(
        self,
        mode: str,
        *,
        check: bool = True,
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [
                "/bin/bash",
                str(SCRIPT),
                mode,
                "--database",
                str(self.database),
                "--worktree-root",
                str(self.worktree_root),
                "--state-dir",
                str(self.state_directory),
                "--sql-dir",
                str(SQL_DIRECTORY),
                "--deleted-days",
                "21",
                "--archived-days",
                "21",
                "--settled-days",
                "21",
            ],
            check=check,
            text=True,
            capture_output=True,
        )

    def test_dry_run_reports_without_changing_dirty_worktree(self) -> None:
        path = self.add_worktree("dry-run", dirty=True)

        result = self.run_cleanup("--dry-run")

        self.assertTrue(path.exists())
        self.assertIn("DRY-RUN remove settled worktree", result.stdout)
        self.assertIn("dirty=true", result.stdout)
        refs = self.git("for-each-ref", "--format=%(refname)", "refs/t3-worktree-archive").stdout
        self.assertEqual("", refs)

    def test_sql_queries_are_kept_out_of_the_shell_script(self) -> None:
        script = SCRIPT.read_text()

        self.assertNotIn("SELECT ", script)
        self.assertEqual(
            {
                "check-column.sql",
                "select-candidates.sql",
            },
            {path.name for path in SQL_DIRECTORY.glob("*.sql")},
        )

    def test_apply_archives_dirty_changes_and_removes_worktree(self) -> None:
        path = self.add_worktree("dirty", dirty=True)

        result = self.run_cleanup("--apply")

        self.assertFalse(path.exists())
        self.assertIn("ARCHIVE dirty dirty changes saved", result.stdout)
        self.assertIn("REMOVE dirty lifecycle=settled", result.stdout)
        refs = self.git(
            "for-each-ref",
            "--format=%(refname)",
            "refs/t3-worktree-archive/dirty",
        ).stdout.splitlines()
        self.assertEqual(1, len(refs))

        restored = self.base / "restored"
        self.git("worktree", "add", str(restored), "t3code/dirty")
        self.git("stash", "apply", refs[0], cwd=restored)
        self.assertEqual("changed\n", (restored / "tracked.txt").read_text())
        self.assertEqual("recover me\n", (restored / "untracked.txt").read_text())

    def test_apply_skips_recent_pinned_and_running_threads(self) -> None:
        recent = self.add_worktree(
            "recent",
            lifecycle_at="2999-01-01T00:00:00Z",
        )
        pinned = self.add_worktree("pinned", pinned=True)
        running = self.add_worktree("running", session_status="running")
        waiting = self.add_worktree("waiting", node_status="waiting")

        result = self.run_cleanup("--apply")

        self.assertTrue(recent.exists())
        self.assertTrue(pinned.exists())
        self.assertTrue(running.exists())
        self.assertTrue(waiting.exists())
        self.assertIn("candidates=0", result.stdout)

    def test_apply_skips_thread_with_pending_background_tasks(self) -> None:
        path = self.add_worktree(
            "background-task",
            runtime_status="idle",
            pending_background_tasks=True,
        )

        result = self.run_cleanup("--apply")

        self.assertTrue(path.exists())
        self.assertIn("candidates=0", result.stdout)

    def test_apply_ignores_stale_todo_list_nodes(self) -> None:
        path = self.add_worktree(
            "stale-todo-list",
            node_kind="todo_list",
            node_status="running",
        )

        result = self.run_cleanup("--apply")

        self.assertFalse(path.exists())
        self.assertIn("REMOVE stale-todo-list lifecycle=settled", result.stdout)

    def test_apply_archives_colon_thread_id_under_hashed_ref(self) -> None:
        path = self.add_worktree("mcp:launch:example", dirty=True)

        result = self.run_cleanup("--apply")

        self.assertFalse(path.exists())
        self.assertIn("REMOVE mcp:launch:example lifecycle=settled", result.stdout)
        refs = self.git(
            "for-each-ref",
            "--format=%(refname)",
            "refs/t3-worktree-archive",
        ).stdout.splitlines()
        self.assertEqual(1, len(refs))
        self.assertIn("/sha256-", refs[0])

    def test_stale_lock_is_recovered(self) -> None:
        path = self.add_worktree("stale-lock")
        lock = self.state_directory / "lock"
        lock.mkdir(parents=True)
        (lock / "pid").write_text("999999\n")

        result = self.run_cleanup("--dry-run")

        self.assertTrue(path.exists())
        self.assertIn("DRY-RUN remove settled worktree", result.stdout)
        self.assertFalse(lock.exists())

    def test_apply_continues_after_worktree_removal_failure(self) -> None:
        blocked = self.add_worktree("blocked")
        later = self.add_worktree("later")
        self.git("worktree", "lock", str(blocked), "--reason", "test fixture")

        result = self.run_cleanup("--apply", check=False)

        self.assertEqual(1, result.returncode)
        self.assertTrue(blocked.exists())
        self.assertFalse(later.exists())
        self.assertIn("Git refused to remove blocked", result.stderr)
        self.assertIn("removed=1 failed=1", result.stdout)


if __name__ == "__main__":
    unittest.main()

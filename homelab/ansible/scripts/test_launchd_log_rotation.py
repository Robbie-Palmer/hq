import os
import subprocess
import tempfile
import unittest
from pathlib import Path


SCRIPT = (
    Path(__file__).resolve().parents[1]
    / "roles"
    / "launchd_log_rotation"
    / "files"
    / "launchd-log-rotate.sh"
)
HANDLERS = SCRIPT.parents[1] / "handlers" / "main.yml"
TASKS = SCRIPT.parents[1] / "tasks" / "main.yml"
REMOVE_PLAYBOOK = SCRIPT.parents[3] / "playbooks" / "remove-adguard-exporter-log-rotation.yml"


class LaunchdLogRotationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.base = Path(self.temporary_directory.name)
        self.state_directory = self.base / "state"
        self.stdout_log = self.base / "exporter.log"
        self.stderr_log = self.base / "exporter.err.log"
        self.launchctl = self.base / "launchctl"
        self.launchctl.write_text(
            "#!/bin/bash\n"
            "printf '%s\\n' \"$*\" >>\"$FAKE_LAUNCHCTL_CALLS\"\n"
            "touch \"$FAKE_STDOUT_LOG\" \"$FAKE_STDERR_LOG\"\n"
        )
        self.launchctl.chmod(0o700)
        self.calls = self.base / "launchctl.calls"

    def tearDown(self) -> None:
        self.temporary_directory.cleanup()

    def run_rotation(
        self,
        *,
        max_bytes: int = 10,
        keep: int = 2,
        check: bool = True,
        environment: dict[str, str] | None = None,
    ) -> subprocess.CompletedProcess[str]:
        command_environment = os.environ.copy()
        command_environment.update(
            {
                "LOG_ROTATION_LAUNCHCTL_BIN": str(self.launchctl),
                "FAKE_LAUNCHCTL_CALLS": str(self.calls),
                "FAKE_STDOUT_LOG": str(self.stdout_log),
                "FAKE_STDERR_LOG": str(self.stderr_log),
            }
        )
        command_environment.update(environment or {})
        return subprocess.run(
            [
                "/bin/bash",
                str(SCRIPT),
                "--log-path",
                str(self.stdout_log),
                "--log-path",
                str(self.stderr_log),
                "--max-bytes",
                str(max_bytes),
                "--keep",
                str(keep),
                "--launchd-label",
                "com.example.exporter",
                "--state-dir",
                str(self.state_directory),
            ],
            check=check,
            text=True,
            capture_output=True,
            env=command_environment,
        )

    def test_logs_below_threshold_are_not_rotated(self) -> None:
        self.stdout_log.write_text("small")

        result = self.run_rotation()

        self.assertEqual("", result.stdout)
        self.assertEqual("small", self.stdout_log.read_text())
        self.assertFalse(self.calls.exists())

    def test_reload_does_not_leave_changed_definition_pending(self) -> None:
        handlers = HANDLERS.read_text()
        tasks = TASKS.read_text()

        self.assertNotIn("Refuse to reload active", handlers)
        self.assertIn("launchctl\n      - bootout", handlers)
        self.assertIn("launchctl\n      - bootstrap", handlers)
        self.assertIn("activated.sha256", handlers)
        self.assertIn("activated.sha256", tasks)
        self.assertIn("activated_fingerprint != launchd_log_rotation_installed_fingerprint", tasks)

    def test_removal_playbook_unloads_job_without_deleting_exporter_logs(self) -> None:
        playbook = REMOVE_PLAYBOOK.read_text()

        self.assertIn("launchctl\n          - bootout", playbook)
        self.assertIn("launchd_log_rotation_script_path", playbook)
        self.assertIn("launchd_log_rotation_state_dir", playbook)
        self.assertNotIn("launchd_log_rotation_log_paths", playbook)

    def test_reused_lock_pid_is_recovered_when_identity_does_not_match(self) -> None:
        lock = self.state_directory / "lock"
        lock.mkdir(parents=True)
        (lock / "pid").write_text(f"{os.getpid()}\n")
        (lock / "started").write_text("old process start\n")
        fake_ps = self.base / "ps"
        fake_ps.write_text(
            "#!/bin/bash\n"
            "case \"$*\" in\n"
            "  *lstart=*) printf 'different process start\\n' ;;\n"
            "  *command=*) printf 'unrelated-process\\n' ;;\n"
            "esac\n"
        )
        fake_ps.chmod(0o700)

        result = self.run_rotation(environment={"LOG_ROTATION_PS_BIN": str(fake_ps)})

        self.assertEqual(0, result.returncode)
        self.assertFalse(lock.exists())

    def test_genuine_lock_owner_is_left_running(self) -> None:
        lock = self.state_directory / "lock"
        lock.mkdir(parents=True)
        (lock / "pid").write_text(f"{os.getpid()}\n")
        (lock / "started").write_text("matching process start\n")
        fake_ps = self.base / "ps"
        fake_ps.write_text(
            "#!/bin/bash\n"
            "case \"$*\" in\n"
            "  *lstart=*) printf 'matching process start\\n' ;;\n"
            f"  *command=*) printf '{SCRIPT.name} --log-path fixture\\n' ;;\n"
            "esac\n"
        )
        fake_ps.chmod(0o700)

        result = self.run_rotation(environment={"LOG_ROTATION_PS_BIN": str(fake_ps)})

        self.assertEqual(0, result.returncode)
        self.assertIn("SKIP rotation already running", result.stdout)
        self.assertTrue(lock.exists())

    def test_stat_fallback_discards_failed_bsd_output(self) -> None:
        self.stdout_log.write_text("stdout is oversized")
        fake_stat = self.base / "stat"
        fake_stat.write_text(
            "#!/bin/bash\n"
            "if [[ \"$1\" == '-f' ]]; then\n"
            "  printf 'File: misleading filesystem output\\n'\n"
            "  exit 1\n"
            "fi\n"
            "printf '19\\n'\n"
        )
        fake_stat.chmod(0o700)

        result = self.run_rotation(environment={"LOG_ROTATION_STAT_BIN": str(fake_stat)})

        self.assertEqual(0, result.returncode)
        self.assertEqual(1, len(list(self.base.glob("exporter.log.*.gz"))))

    def test_signal_after_move_restores_the_staged_log(self) -> None:
        self.stdout_log.write_text("stdout is oversized")
        fake_mv = self.base / "mv"
        signal_marker = self.base / "signal-sent"
        fake_mv.write_text(
            "#!/bin/bash\n"
            "if [[ ! -e \"$FAKE_MV_SIGNAL_MARKER\" ]]; then\n"
            "  touch \"$FAKE_MV_SIGNAL_MARKER\"\n"
            "  /bin/mv \"$@\"\n"
            "  kill -TERM \"$PPID\"\n"
            "  exit 0\n"
            "fi\n"
            "exec /bin/mv \"$@\"\n"
        )
        fake_mv.chmod(0o700)

        result = self.run_rotation(
            check=False,
            environment={
                "LOG_ROTATION_MV_BIN": str(fake_mv),
                "FAKE_MV_SIGNAL_MARKER": str(signal_marker),
            },
        )

        self.assertEqual(130, result.returncode)
        self.assertEqual("stdout is oversized", self.stdout_log.read_text())
        self.assertEqual([], list(self.base.glob("exporter.log.*")))
        self.assertFalse(self.calls.exists())

    def test_oversized_logs_are_rotated_compressed_and_service_restarted(self) -> None:
        self.stdout_log.write_text("stdout is oversized")
        self.stderr_log.write_text("stderr is oversized")

        result = self.run_rotation()

        self.assertTrue(self.stdout_log.exists())
        self.assertTrue(self.stderr_log.exists())
        self.assertEqual(2, len(list(self.base.glob("exporter*.gz"))))
        self.assertIn("kickstart -k gui/", self.calls.read_text())
        self.assertIn("/com.example.exporter", self.calls.read_text())
        self.assertEqual(2, result.stdout.count("COMPRESS "))

    def test_retention_removes_oldest_archives(self) -> None:
        for timestamp in ("20240101T000000Z", "20240102T000000Z", "20240103T000000Z"):
            (self.base / f"exporter.log.{timestamp}.gz").write_text(timestamp)

        self.run_rotation(keep=2)

        archives = sorted(path.name for path in self.base.glob("exporter.log.*.gz"))
        self.assertEqual(
            ["exporter.log.20240102T000000Z.gz", "exporter.log.20240103T000000Z.gz"],
            archives,
        )

    def test_restart_failure_restores_staged_log(self) -> None:
        self.stdout_log.write_text("stdout is oversized")
        self.launchctl.write_text("#!/bin/bash\nexit 1\n")
        self.launchctl.chmod(0o700)

        result = self.run_rotation(check=False)

        self.assertEqual(1, result.returncode)
        self.assertEqual("stdout is oversized", self.stdout_log.read_text())
        self.assertEqual([], list(self.base.glob("exporter.log.*")))
        self.assertIn("could not restart launchd job", result.stderr)

    def test_failed_compression_is_retried_on_the_next_run(self) -> None:
        self.stdout_log.write_text("stdout is oversized")
        failing_gzip = self.base / "failing-gzip"
        failing_gzip.write_text("#!/bin/bash\nexit 1\n")
        failing_gzip.chmod(0o700)

        first_result = self.run_rotation(
            check=False,
            environment={"LOG_ROTATION_GZIP_BIN": str(failing_gzip)},
        )
        second_result = self.run_rotation()

        self.assertEqual(1, first_result.returncode)
        self.assertIn("one or more rotated logs could not be compressed", first_result.stderr)
        self.assertEqual(1, len(list(self.base.glob("exporter.log.*.gz"))))
        self.assertIn("COMPRESS ", second_result.stdout)

    def test_retention_counts_archives_that_could_not_be_compressed(self) -> None:
        failing_gzip = self.base / "failing-gzip"
        failing_gzip.write_text("#!/bin/bash\nexit 1\n")
        failing_gzip.chmod(0o700)
        for timestamp in ("20240101T000000Z", "20240102T000000Z", "20240103T000000Z"):
            (self.base / f"exporter.log.{timestamp}").write_text(timestamp)

        result = self.run_rotation(
            keep=2,
            check=False,
            environment={"LOG_ROTATION_GZIP_BIN": str(failing_gzip)},
        )

        self.assertEqual(1, result.returncode)
        archives = sorted(path.name for path in self.base.glob("exporter.log.*"))
        self.assertEqual(
            ["exporter.log.20240102T000000Z", "exporter.log.20240103T000000Z"],
            archives,
        )

    def test_invalid_relative_log_path_is_rejected(self) -> None:
        result = subprocess.run(
            [
                "/bin/bash",
                str(SCRIPT),
                "--log-path",
                "relative.log",
                "--max-bytes",
                "10",
                "--keep",
                "2",
                "--launchd-label",
                "com.example.exporter",
                "--state-dir",
                str(self.state_directory),
            ],
            check=False,
            text=True,
            capture_output=True,
        )

        self.assertEqual(1, result.returncode)
        self.assertIn("log paths must be absolute", result.stderr)


if __name__ == "__main__":
    unittest.main()

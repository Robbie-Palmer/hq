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

    def test_oversized_logs_are_rotated_compressed_and_service_restarted(self) -> None:
        self.stdout_log.write_text("stdout is oversized")
        self.stderr_log.write_text("stderr is oversized")

        result = self.run_rotation()

        self.assertTrue(self.stdout_log.exists())
        self.assertTrue(self.stderr_log.exists())
        self.assertEqual(2, len(list(self.base.glob("exporter*.gz"))))
        self.assertIn("kickstart -k gui/", self.calls.read_text())
        self.assertIn("/com.example.exporter", self.calls.read_text())
        self.assertEqual(2, result.stdout.count("ROTATE "))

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

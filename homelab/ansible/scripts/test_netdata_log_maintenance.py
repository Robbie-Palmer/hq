import gzip
import os
import subprocess
import tempfile
import unittest
from pathlib import Path


SCRIPT = (
    Path(__file__).parents[1]
    / "roles"
    / "mac_netdata"
    / "files"
    / "netdata-log-maintenance.sh"
)


class NetdataLogMaintenanceTest(unittest.TestCase):
    def make_launchctl(self, directory: Path, exit_code: int) -> Path:
        launchctl = directory / "launchctl"
        launchctl.write_text(
            "#!/usr/bin/env bash\n"
            "printf '%s\\n' \"$*\" > \"${FAKE_LAUNCHCTL_LOG}\"\n"
            f"exit {exit_code}\n"
        )
        launchctl.chmod(0o700)
        return launchctl

    def make_ps(self, directory: Path) -> Path:
        ps = directory / "ps"
        ps.write_text("#!/usr/bin/env bash\nprintf '%s\\n' netdata-log-maintenance\n")
        ps.chmod(0o700)
        return ps

    def run_script(
        self,
        log_dir: Path,
        launchctl: Path,
        launchctl_log: Path,
        *extra_args: str,
        ps_binary: Path | None = None,
    ) -> subprocess.CompletedProcess[str]:
        env = {
            **os.environ,
            "FAKE_LAUNCHCTL_LOG": str(launchctl_log),
            "NETDATA_LAUNCHCTL_BIN": str(launchctl),
        }
        if ps_binary is not None:
            env["NETDATA_PS_BIN"] = str(ps_binary)
        return subprocess.run(
            [
                str(SCRIPT),
                "--log-dir",
                str(log_dir),
                "--max-bytes",
                "16",
                "--keep",
                "2",
                "--launchd-label",
                "sh.brew.netdata",
                *extra_args,
            ],
            check=False,
            capture_output=True,
            env=env,
            text=True,
        )

    def test_rotates_large_logs_and_keeps_small_logs(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            log_dir = directory / "logs"
            log_dir.mkdir()
            (log_dir / "collector.log").write_bytes(b"x" * 32)
            (log_dir / "daemon.log").write_bytes(b"small")
            launchctl_log = directory / "launchctl.log"
            launchctl = self.make_launchctl(directory, 0)

            result = self.run_script(log_dir, launchctl, launchctl_log)

            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse((log_dir / "collector.log").exists())
            self.assertEqual((log_dir / "daemon.log").read_bytes(), b"small")
            archives = list(log_dir.glob("collector.log.*.gz"))
            self.assertEqual(len(archives), 1)
            with gzip.open(archives[0], "rb") as archive:
                self.assertEqual(archive.read(), b"x" * 32)
            self.assertIn(
                "kickstart -k gui/",
                launchctl_log.read_text(),
            )
            self.assertIn("/sh.brew.netdata", launchctl_log.read_text())

    def test_restores_logs_when_netdata_restart_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            log_dir = directory / "logs"
            log_dir.mkdir()
            collector_log = log_dir / "collector.log"
            collector_log.write_bytes(b"x" * 32)
            launchctl_log = directory / "launchctl.log"
            launchctl = self.make_launchctl(directory, 1)

            result = self.run_script(log_dir, launchctl, launchctl_log)

            self.assertEqual(result.returncode, 1)
            self.assertEqual(collector_log.read_bytes(), b"x" * 32)
            self.assertEqual(list(log_dir.glob("collector.log.*")), [])

    def test_recovers_lock_left_by_dead_process(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            log_dir = directory / "logs"
            log_dir.mkdir()
            (log_dir / "collector.log").write_bytes(b"x" * 32)
            lock_dir = log_dir / ".homelab-netdata-log-maintenance.lock"
            lock_dir.mkdir()
            (lock_dir / "pid").write_text("999999\n")
            launchctl_log = directory / "launchctl.log"
            launchctl = self.make_launchctl(directory, 0)

            result = self.run_script(log_dir, launchctl, launchctl_log)

            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(len(list(log_dir.glob("collector.log.*.gz"))), 1)
            self.assertFalse(lock_dir.exists())

    def test_preserves_lock_owned_by_live_maintenance_process(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            log_dir = directory / "logs"
            log_dir.mkdir()
            collector_log = log_dir / "collector.log"
            collector_log.write_bytes(b"x" * 32)
            lock_dir = log_dir / ".homelab-netdata-log-maintenance.lock"
            lock_dir.mkdir()
            (lock_dir / "pid").write_text(f"{os.getpid()}\n")
            launchctl_log = directory / "launchctl.log"
            launchctl = self.make_launchctl(directory, 0)

            result = self.run_script(
                log_dir,
                launchctl,
                launchctl_log,
                ps_binary=self.make_ps(directory),
            )

            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(collector_log.read_bytes(), b"x" * 32)
            self.assertTrue(lock_dir.exists())


if __name__ == "__main__":
    unittest.main()

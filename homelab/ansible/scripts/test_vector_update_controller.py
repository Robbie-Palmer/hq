import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path


ROLE_FILES = (
    Path(__file__).resolve().parents[1]
    / "roles"
    / "vector_update_controller"
    / "files"
)
SCRIPT = ROLE_FILES / "reconcile-vector-development-update.sh"
APPLY_SCRIPT = ROLE_FILES / "apply-vector-development-update.sh"


class VectorUpdateControllerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.base = Path(self.temporary_directory.name)
        self.origin = self.base / "origin.git"
        self.source = self.base / "source"
        self.state = self.base / "state"
        self.apply_log = self.base / "apply.log"
        self.apply_script = self.base / "apply.sh"
        self.bin_directory = self.base / "bin"
        self.bin_directory.mkdir()
        flock = self.bin_directory / "flock"
        flock.write_text("#!/usr/bin/env bash\nexit 0\n")
        flock.chmod(0o700)
        self.apply_script.write_text(
            "#!/usr/bin/env bash\n"
            "set -euo pipefail\n"
            'printf "%s\\n" "$4" >>"$APPLY_LOG"\n'
            '[[ "${APPLY_FAIL:-0}" != 1 ]]\n'
        )
        self.apply_script.chmod(0o700)

        self.git("init", "--bare", str(self.origin), cwd=self.base)
        self.git("init", "--initial-branch=main", str(self.source), cwd=self.base)
        self.git("config", "user.name", "Vector Update Test")
        self.git("config", "user.email", "vector-update@example.invalid")
        (self.source / "README.md").write_text("initial\n")
        self.commit("initial")
        self.git("remote", "add", "origin", str(self.origin))
        self.git("push", "-u", "origin", "main")

    def tearDown(self) -> None:
        self.temporary_directory.cleanup()

    def git(
        self,
        *arguments: str,
        cwd: Path | None = None,
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["git", *arguments],
            cwd=cwd or self.source,
            check=True,
            text=True,
            capture_output=True,
        )

    def commit(self, message: str) -> str:
        self.git("add", ".")
        self.git("commit", "-m", message)
        return self.git("rev-parse", "HEAD").stdout.strip()

    def push(self) -> None:
        self.git("push", "origin", "main")

    def activate(self) -> str:
        manifest = self.source / "homelab" / "vector-development-update-paths.txt"
        manifest.parent.mkdir(parents=True, exist_ok=True)
        manifest.write_text(
            "homelab/vector-development-update-paths.txt\n"
            "homelab/flake.lock\n"
        )
        (self.source / "homelab" / "flake.lock").write_text("first\n")
        revision = self.commit("activate vector updates")
        self.push()
        return revision

    def reconcile(
        self,
        *,
        check: bool = True,
        apply_fail: bool = False,
        source_directory: Path | None = None,
    ) -> subprocess.CompletedProcess[str]:
        environment = os.environ.copy()
        environment["PATH"] = f"{self.bin_directory}:{environment['PATH']}"
        environment["APPLY_LOG"] = str(self.apply_log)
        if apply_fail:
            environment["APPLY_FAIL"] = "1"
        arguments = [
            "/bin/bash",
            str(SCRIPT),
            "--repository-url",
            str(self.origin),
            "--state-directory",
            str(self.state),
            "--apply-script",
            str(self.apply_script),
        ]
        if source_directory is not None:
            arguments.extend(["--source-directory", str(source_directory)])
        return subprocess.run(
            arguments,
            check=check,
            text=True,
            capture_output=True,
            env=environment,
        )

    def state_json(self) -> dict[str, object]:
        return json.loads((self.state / "state.json").read_text())

    def applied_revisions(self) -> list[str]:
        if not self.apply_log.exists():
            return []
        return self.apply_log.read_text().splitlines()

    def test_reconciler_stays_inactive_until_manifest_reaches_main(self) -> None:
        result = self.reconcile()

        self.assertIn("inactive", result.stdout)
        self.assertEqual([], self.applied_revisions())
        self.assertEqual("inactive", self.state_json()["status"])

    def test_reconciler_applies_each_relevant_revision_once(self) -> None:
        activated_revision = self.activate()

        self.reconcile()
        self.reconcile()
        (self.source / "README.md").write_text("irrelevant\n")
        irrelevant_revision = self.commit("irrelevant change")
        self.push()
        self.reconcile()
        (self.source / "homelab" / "flake.lock").write_text("second\n")
        relevant_revision = self.commit("update nixpkgs")
        self.push()
        self.reconcile()

        self.assertEqual(
            [activated_revision, relevant_revision],
            self.applied_revisions(),
        )
        state = self.state_json()
        self.assertEqual("current", state["status"])
        self.assertEqual(relevant_revision, state["lastSuccessfulRelevantRevision"])
        self.assertEqual(relevant_revision, state["lastSuccessfulSourceRevision"])
        self.assertNotEqual(irrelevant_revision, state["lastSuccessfulSourceRevision"])

    def test_failed_apply_does_not_advance_successful_revision(self) -> None:
        revision = self.activate()

        failed = self.reconcile(check=False, apply_fail=True)

        self.assertNotEqual(0, failed.returncode)
        failed_state = self.state_json()
        self.assertEqual("failed", failed_state["status"])
        self.assertEqual("", failed_state["lastSuccessfulRelevantRevision"])

        self.reconcile()
        recovered_state = self.state_json()
        self.assertEqual(revision, recovered_state["lastSuccessfulRelevantRevision"])
        self.assertEqual([revision, revision], self.applied_revisions())

    def test_local_source_rejects_untracked_files(self) -> None:
        self.activate()
        (self.source / "homelab" / "untracked.nix").write_text("unreviewed\n")

        result = self.reconcile(
            check=False,
            source_directory=self.source,
        )

        self.assertNotEqual(0, result.returncode)
        self.assertIn("no tracked or untracked changes", result.stderr)
        self.assertEqual([], self.applied_revisions())


class VectorUpdateApplyTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.base = Path(self.temporary_directory.name)
        self.source = self.base / "source"
        self.scripts = self.source / "homelab" / "scripts"
        self.scripts.mkdir(parents=True)
        self.state = self.base / "state"
        self.state.mkdir()
        self.power_state = self.base / "power-state"
        self.power_state.write_text("closed\n")
        self.probe_count = self.base / "probe-count"
        self.shutdown_log = self.base / "shutdown.log"
        self.credential = self.base / "doppler-token"
        self.identity = self.base / "id_ed25519"
        self.known_hosts = self.base / "known-hosts"
        for path in (self.credential, self.identity, self.known_hosts):
            path.write_text("test\n")
            path.chmod(0o600)

        self.bin_directory = self.base / "bin"
        self.bin_directory.mkdir()
        self.write_program(
            self.bin_directory / "doppler",
            """#!/usr/bin/env bash
set -euo pipefail
if [[ $* == *VECTOR_DEVELOPMENT_LAN_ADDRESS* ]]; then
  printf '%s\n' 192.0.2.10
  exit 0
fi
if [[ $* == *VECTOR_DEVELOPMENT_INITRD_SSH_PORT* ]]; then
  printf '%s\n' 2222
  exit 0
fi
exit 1
""",
        )
        self.write_program(
            self.bin_directory / "python3",
            """#!/usr/bin/env bash
set -euo pipefail
port=${3:?port is required}
state=$(<"${POWER_STATE}")
case ${state} in
  open)
    [[ ${port} == 22 ]]
    ;;
  initrd)
    [[ ${port} == 2222 ]]
    ;;
  booting)
    count=0
    if [[ -e ${PROBE_COUNT} ]]; then
      count=$(<"${PROBE_COUNT}")
    fi
    count=$((count + 1))
    printf '%s\n' "${count}" >"${PROBE_COUNT}"
    if ((count >= 3)); then
      printf '%s\n' open >"${POWER_STATE}"
      [[ ${port} == 22 ]]
    else
      exit 1
    fi
    ;;
  *)
    exit 1
    ;;
esac
""",
        )
        self.write_program(
            self.bin_directory / "sleep",
            """#!/usr/bin/env bash
exit 0
""",
        )
        self.write_program(
            self.bin_directory / "ssh",
            """#!/usr/bin/env bash
set -euo pipefail
case $* in
  *systemd-run*)
    printf '%s\n' closed >"${POWER_STATE}"
    ;;
  *nixos-version*)
    printf '%s\n' "${SOURCE_REVISION}"
    ;;
esac
""",
        )
        self.write_program(
            self.scripts / "wake-vector-development.sh",
            """#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' open >"${POWER_STATE}"
""",
        )
        self.write_program(
            self.scripts / "rebuild-vector-development.sh",
            """#!/usr/bin/env bash
set -euo pipefail
[[ ${REBUILD_FAIL:-0} != 1 ]]
""",
        )
        self.write_program(
            self.scripts / "shutdown-vector-development.sh",
            """#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' attempted >>"${SHUTDOWN_LOG}"
[[ ${SHUTDOWN_FAIL:-0} != 1 ]]
printf '%s\n' closed >"${POWER_STATE}"
""",
        )
        self.write_program(
            self.scripts / "vector-development-ssh.sh",
            """#!/usr/bin/env bash
VECTOR_DEVELOPMENT_SSH_OPTIONS=(-o BatchMode=yes)
vector_development_prepare_ssh() {
  VECTOR_DEVELOPMENT_SSH_OPTIONS=(-o BatchMode=yes)
}
""",
        )

        self.git("init", "--initial-branch=main", str(self.source), cwd=self.base)
        self.git("config", "user.name", "Vector Update Test")
        self.git("config", "user.email", "vector-update@example.invalid")
        self.git("add", ".")
        self.git("commit", "-m", "test source")
        self.source_revision = self.git("rev-parse", "HEAD").stdout.strip()

    def tearDown(self) -> None:
        self.temporary_directory.cleanup()

    def write_program(self, path: Path, content: str) -> None:
        path.write_text(content)
        path.chmod(0o700)

    def git(
        self,
        *arguments: str,
        cwd: Path | None = None,
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["git", *arguments],
            cwd=cwd or self.source,
            check=True,
            text=True,
            capture_output=True,
        )

    def apply(self, **overrides: str) -> subprocess.CompletedProcess[str]:
        environment = os.environ.copy()
        environment.update(
            {
                "PATH": f"{self.bin_directory}:{environment['PATH']}",
                "POWER_STATE": str(self.power_state),
                "PROBE_COUNT": str(self.probe_count),
                "SHUTDOWN_LOG": str(self.shutdown_log),
                "SOURCE_REVISION": self.source_revision,
                "VECTOR_UPDATE_STATE_DIRECTORY": str(self.state),
                "VECTOR_UPDATE_DOPPLER_TOKEN_FILE": str(self.credential),
                "VECTOR_UPDATE_IDENTITY_FILE": str(self.identity),
                "VECTOR_UPDATE_KNOWN_HOSTS_FILE": str(self.known_hosts),
            }
        )
        environment.update(overrides)
        return subprocess.run(
            [
                "/bin/bash",
                str(APPLY_SCRIPT),
                "--source-directory",
                str(self.source),
                "--source-revision",
                self.source_revision,
            ],
            check=False,
            text=True,
            capture_output=True,
            env=environment,
        )

    def test_failure_restores_original_powered_off_state(self) -> None:
        result = self.apply(REBUILD_FAIL="1")

        self.assertNotEqual(0, result.returncode)
        self.assertEqual("closed", self.power_state.read_text().strip())
        self.assertFalse((self.state / "restore-powered-off").exists())
        self.assertEqual(["attempted"], self.shutdown_log.read_text().splitlines())

    def test_shutdown_marker_survives_failure_and_controls_retry(self) -> None:
        failed = self.apply(REBUILD_FAIL="1", SHUTDOWN_FAIL="1")

        self.assertNotEqual(0, failed.returncode)
        self.assertEqual("open", self.power_state.read_text().strip())
        self.assertTrue((self.state / "restore-powered-off").exists())

        recovered = self.apply()

        self.assertEqual(0, recovered.returncode, recovered.stderr)
        self.assertEqual("closed", self.power_state.read_text().strip())
        self.assertFalse((self.state / "restore-powered-off").exists())
        self.assertEqual(
            ["attempted", "attempted"],
            self.shutdown_log.read_text().splitlines(),
        )

    def test_awake_vector_remains_awake(self) -> None:
        self.power_state.write_text("open\n")

        result = self.apply()

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual("open", self.power_state.read_text().strip())
        self.assertFalse((self.state / "restore-powered-off").exists())
        self.assertFalse(self.shutdown_log.exists())

    def test_initrd_vector_remains_awake(self) -> None:
        self.power_state.write_text("initrd\n")

        result = self.apply()

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual("open", self.power_state.read_text().strip())
        self.assertFalse((self.state / "restore-powered-off").exists())
        self.assertFalse(self.shutdown_log.exists())

    def test_booting_vector_remains_awake(self) -> None:
        self.power_state.write_text("booting\n")

        result = self.apply()

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual("open", self.power_state.read_text().strip())
        self.assertFalse((self.state / "restore-powered-off").exists())
        self.assertFalse(self.shutdown_log.exists())


if __name__ == "__main__":
    unittest.main()

import json
import os
import signal
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROLE_FILES = (
    Path(__file__).resolve().parents[1] / "roles" / "vector_update_controller" / "files"
)
SCRIPT = ROLE_FILES / "reconcile_vector_development_update.py"
APPLY_SCRIPT = ROLE_FILES / "apply-vector-development-update.sh"
ROLE_DIRECTORY = ROLE_FILES.parent
HOMELAB_DIRECTORY = ROLE_DIRECTORY.parents[2]


class VectorUpdateControllerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.base = Path(self.temporary_directory.name)
        self.origin = self.base / "origin.git"
        self.source = self.base / "source"
        self.state = self.base / "state"
        self.apply_log = self.base / "apply.log"
        self.verify_only_log = self.base / "verify-only.log"
        self.apply_script = self.base / "apply.sh"
        self.bin_directory = self.base / "bin"
        self.bin_directory.mkdir()
        self.apply_script.write_text(
            "#!/usr/bin/env bash\n"
            "set -euo pipefail\n"
            'printf "%s\\n" "$4" >>"$APPLY_LOG"\n'
            'printf "%s\\n" "${VECTOR_UPDATE_VERIFY_ONLY_IF_CURRENT:-0}" '
            '>>"$VERIFY_ONLY_LOG"\n'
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
            "homelab/vector-development-update-paths.txt\nhomelab/flake.lock\n"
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
        force: bool = False,
        source_directory: Path | None = None,
    ) -> subprocess.CompletedProcess[str]:
        environment = os.environ.copy()
        environment["PATH"] = f"{self.bin_directory}:{environment['PATH']}"
        environment["APPLY_LOG"] = str(self.apply_log)
        environment["VERIFY_ONLY_LOG"] = str(self.verify_only_log)
        if apply_fail:
            environment["APPLY_FAIL"] = "1"
        arguments = [
            "python3",
            str(SCRIPT),
            "reconcile",
            "--repository-url",
            str(self.origin),
            "--state-directory",
            str(self.state),
            "--apply-script",
            str(self.apply_script),
        ]
        if source_directory is not None:
            arguments.extend(["--source-directory", str(source_directory)])
        if force:
            arguments.append("--force")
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

    def verify_only_attempts(self) -> list[str]:
        if not self.verify_only_log.exists():
            return []
        return self.verify_only_log.read_text().splitlines()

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
        self.assertEqual(["0", "1"], self.verify_only_attempts())

    def test_failed_forced_apply_retries_the_last_successful_revision(self) -> None:
        revision = self.activate()
        self.reconcile()

        failed = self.reconcile(check=False, apply_fail=True, force=True)
        recovered = self.reconcile()

        self.assertNotEqual(0, failed.returncode)
        self.assertEqual(0, recovered.returncode, recovered.stderr)
        self.assertEqual([revision, revision, revision], self.applied_revisions())
        self.assertEqual("current", self.state_json()["status"])

    def test_force_after_failure_runs_the_full_apply(self) -> None:
        revision = self.activate()
        failed = self.reconcile(check=False, apply_fail=True)

        recovered = self.reconcile(force=True)

        self.assertNotEqual(0, failed.returncode)
        self.assertEqual(0, recovered.returncode, recovered.stderr)
        self.assertEqual([revision, revision], self.applied_revisions())
        self.assertEqual(["0", "0"], self.verify_only_attempts())

    def test_shutdown_recovery_marker_bypasses_same_revision_noop(self) -> None:
        revision = self.activate()
        self.reconcile()
        (self.state / "restore-powered-off").touch()

        recovered = self.reconcile()

        self.assertEqual(0, recovered.returncode, recovered.stderr)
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


class VectorUpdateControllerConfigurationTest(unittest.TestCase):
    def test_service_passes_the_configured_apply_script_path(self) -> None:
        service = (
            ROLE_DIRECTORY / "templates" / "vector-update-controller.service.j2"
        ).read_text()

        self.assertIn(
            "--apply-script="
            "{{ vector_update_controller_runtime_directory }}/"
            "apply-vector-development-update",
            service,
        )
        self.assertIn(
            "ExecStart={{ vector_update_controller_runtime_directory }}/"
            "reconcile-vector-development-update reconcile ",
            service,
        )
        self.assertIn(
            "Environment=VECTOR_DEVELOPMENT_TAILNET_TARGET=root@"
            "{{ vector_update_controller_vector_host }}",
            service,
        )

    def test_credential_rotation_locks_against_reconciliation(self) -> None:
        installer = (
            HOMELAB_DIRECTORY
            / "scripts"
            / "install-vector-update-controller-credentials.sh"
        ).read_text()

        self.assertIn("sudo -n flock '${lock_path}' install", installer)

    def test_vector_package_directory_is_watched(self) -> None:
        manifest = (
            (HOMELAB_DIRECTORY / "vector-development-update-paths.txt")
            .read_text()
            .splitlines()
        )

        self.assertIn("homelab/packages", manifest)

    def test_ansible_identity_pin_matches_vector_operator_key(self) -> None:
        defaults = (ROLE_DIRECTORY / "defaults" / "main.yml").read_text().splitlines()
        key_lines = [
            line.strip() for line in defaults if line.strip().startswith("ssh-ed25519 ")
        ]
        vector_configuration = (
            HOMELAB_DIRECTORY / "hosts" / "vector-development" / "default.nix"
        ).read_text()

        self.assertGreaterEqual(len(key_lines), 2)
        self.assertIn(key_lines[-1], vector_configuration)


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
        self.rebooted = self.base / "rebooted"
        self.wake_log = self.base / "wake.log"
        self.probe_count = self.base / "probe-count"
        self.probe_log = self.base / "probe.log"
        self.rebuild_target_log = self.base / "rebuild-target.log"
        self.ssh_target_log = self.base / "ssh-target.log"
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
host=
port=
while (($# > 0)); do
  case $1 in
    --host)
      host=${2:?host is required}
      shift 2
      ;;
    --port)
      port=${2:?port is required}
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
[[ -n ${host} && -n ${port} ]]
printf '%s:%s\n' "${host}" "${port}" >>"${PROBE_LOG}"
if [[ ${host} == 192.0.2.10 ]]; then
  if [[ ${LAN_UNREACHABLE:-0} == 1 ]]; then
    exit 1
  fi
  if [[ ${LAN_UNREACHABLE_AFTER_REBOOT:-0} == 1 && -e ${REBOOTED} ]]; then
    exit 1
  fi
fi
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
        (self.scripts / "vector_network.py").write_text("# test helper\n")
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
for argument in "$@"; do
  if [[ ${argument} == root@* ]]; then
    printf '%s\n' "${argument}" >>"${SSH_TARGET_LOG}"
    break
  fi
done
case $* in
  *systemd-run*)
    printf '%s\n' closed >"${POWER_STATE}"
    : >"${REBOOTED}"
    ;;
  *nixos-version*)
    if [[ ${RUNNING_SOURCE_REVISION:-0} == 1 || -e ${REBOOTED} ]]; then
      printf '%s\n' "${SOURCE_REVISION}"
    else
      printf '%040d\n' 0
    fi
    ;;
esac
""",
        )
        self.write_program(
            self.scripts / "wake-vector-development.sh",
            """#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "${VECTOR_DEVELOPMENT_SKIP_HEALTH:-0}" >>"${WAKE_LOG}"
printf '%s\n' open >"${POWER_STATE}"
""",
        )
        self.write_program(
            self.scripts / "rebuild-vector-development.sh",
            """#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "${VECTOR_DEVELOPMENT_TAILNET_TARGET:?}" >>"${REBUILD_TARGET_LOG}"
if [[ ${REBUILD_BLOCK:-0} == 1 ]]; then
  : >"${REBUILD_STARTED}"
  /bin/sleep 30
fi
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
        return subprocess.run(
            self.apply_command(),
            check=False,
            text=True,
            capture_output=True,
            env=self.apply_environment(**overrides),
        )

    def apply_environment(self, **overrides: str) -> dict[str, str]:
        environment = os.environ.copy()
        environment.update(
            {
                "PATH": f"{self.bin_directory}:{environment['PATH']}",
                "POWER_STATE": str(self.power_state),
                "PROBE_COUNT": str(self.probe_count),
                "PROBE_LOG": str(self.probe_log),
                "REBOOTED": str(self.rebooted),
                "REBUILD_TARGET_LOG": str(self.rebuild_target_log),
                "SHUTDOWN_LOG": str(self.shutdown_log),
                "SOURCE_REVISION": self.source_revision,
                "SSH_TARGET_LOG": str(self.ssh_target_log),
                "WAKE_LOG": str(self.wake_log),
                "VECTOR_UPDATE_STATE_DIRECTORY": str(self.state),
                "VECTOR_UPDATE_DOPPLER_TOKEN_FILE": str(self.credential),
                "VECTOR_UPDATE_IDENTITY_FILE": str(self.identity),
                "VECTOR_UPDATE_KNOWN_HOSTS_FILE": str(self.known_hosts),
            }
        )
        environment.update(overrides)
        return environment

    def apply_command(self) -> list[str]:
        return [
            "/bin/bash",
            str(APPLY_SCRIPT),
            "--source-directory",
            str(self.source),
            "--source-revision",
            self.source_revision,
        ]

    def test_failure_leaves_unknown_initial_state_awake(self) -> None:
        result = self.apply(REBUILD_FAIL="1")

        self.assertNotEqual(0, result.returncode)
        self.assertEqual("open", self.power_state.read_text().strip())
        self.assertFalse((self.state / "restore-powered-off").exists())
        self.assertFalse(self.shutdown_log.exists())
        self.assertEqual(
            "192.0.2.10:22",
            self.probe_log.read_text().splitlines()[0],
        )

    def test_legacy_shutdown_marker_is_discarded(self) -> None:
        (self.state / "restore-powered-off").touch()

        result = self.apply()

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual("open", self.power_state.read_text().strip())
        self.assertFalse((self.state / "restore-powered-off").exists())
        self.assertFalse(self.shutdown_log.exists())
        self.assertIn("Discarded a legacy inferred-power-state marker", result.stdout)

    def test_unknown_unreachable_vector_remains_awake(self) -> None:
        result = self.apply()

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual("open", self.power_state.read_text().strip())
        self.assertFalse((self.state / "restore-powered-off").exists())
        self.assertFalse(self.shutdown_log.exists())
        self.assertIn("initial power state was unknown", result.stdout)

    def test_termination_has_an_explicit_failure_status(self) -> None:
        rebuild_started = self.base / "rebuild-started"
        process = subprocess.Popen(
            self.apply_command(),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
            env=self.apply_environment(
                REBUILD_BLOCK="1",
                REBUILD_STARTED=str(rebuild_started),
            ),
        )
        try:
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline and not rebuild_started.exists():
                time.sleep(0.01)
            self.assertTrue(rebuild_started.exists())

            os.killpg(process.pid, signal.SIGTERM)
            _, stderr = process.communicate(timeout=5)
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
                process.communicate(timeout=5)

        self.assertEqual(143, process.returncode, stderr)
        self.assertEqual("open", self.power_state.read_text().strip())
        self.assertFalse((self.state / "restore-powered-off").exists())
        self.assertFalse(self.shutdown_log.exists())

    def test_awake_vector_remains_awake(self) -> None:
        self.power_state.write_text("open\n")

        result = self.apply()

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual("open", self.power_state.read_text().strip())
        self.assertFalse((self.state / "restore-powered-off").exists())
        self.assertFalse(self.shutdown_log.exists())

    def test_failed_revision_retry_verifies_health_without_rebooting(self) -> None:
        self.power_state.write_text("open\n")

        result = self.apply(
            RUNNING_SOURCE_REVISION="1",
            VECTOR_UPDATE_VERIFY_ONLY_IF_CURRENT="1",
        )

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertFalse(self.rebuild_target_log.exists())
        self.assertFalse(self.rebooted.exists())
        self.assertEqual(["1", "0"], self.wake_log.read_text().splitlines())
        self.assertIn("its health check now passes", result.stdout)

    def test_tailnet_is_the_fallback_when_lan_ssh_is_unreachable(self) -> None:
        self.power_state.write_text("open\n")

        result = self.apply(LAN_UNREACHABLE="1")

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(
            [
                "192.0.2.10:22",
                "vector-development.tailaa0e46.ts.net:22",
            ],
            self.probe_log.read_text().splitlines()[:2],
        )
        self.assertEqual(
            ["root@vector-development.tailaa0e46.ts.net"],
            self.rebuild_target_log.read_text().splitlines(),
        )
        self.assertEqual(
            [
                "root@vector-development.tailaa0e46.ts.net",
                "root@vector-development.tailaa0e46.ts.net",
            ],
            self.ssh_target_log.read_text().splitlines(),
        )

    def test_target_is_reselected_when_lan_fails_after_reboot(self) -> None:
        self.power_state.write_text("open\n")

        result = self.apply(LAN_UNREACHABLE_AFTER_REBOOT="1")

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(
            ["root@192.0.2.10"],
            self.rebuild_target_log.read_text().splitlines(),
        )
        self.assertEqual(
            [
                "root@192.0.2.10",
                "root@vector-development.tailaa0e46.ts.net",
            ],
            self.ssh_target_log.read_text().splitlines(),
        )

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

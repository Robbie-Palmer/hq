#!/usr/bin/python3
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "fire==0.7.1",
#   "pydantic==2.13.5",
# ]
# ///
from __future__ import annotations

import errno
import fcntl
import os
import re
import shutil
import subprocess
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

import fire  # type: ignore[import-untyped]
from pydantic import BaseModel, ConfigDict, ValidationError, field_validator

COMMIT_PATTERN = re.compile(r"^[0-9a-f]{40}$")
BRANCH_PATTERN = re.compile(r"^[A-Za-z0-9._/-]+$")
WATCHED_PATH_PATTERN = re.compile(r"^[A-Za-z0-9._/-]+$")
DEFAULT_REPOSITORY_URL = "https://github.com/Robbie-Palmer/hq.git"
DEFAULT_STATE_DIRECTORY = Path("/var/lib/vector-update-controller")
DEFAULT_APPLY_SCRIPT = Path(
    "/usr/local/lib/vector-update-controller/apply-vector-development-update"
)
DEFERRED_APPLY_STATUS = 75


def camel_alias(field_name: str) -> str:
    first, *rest = field_name.split("_")
    return first + "".join(part.capitalize() for part in rest)


class ControllerState(BaseModel):
    model_config = ConfigDict(
        alias_generator=camel_alias,
        extra="forbid",
        populate_by_name=True,
    )

    schema_version: Literal[1] = 1
    status: Literal["inactive", "pending", "applying", "current", "failed"] = "inactive"
    observed_source_revision: str = ""
    observed_relevant_revision: str = ""
    last_attempted_source_revision: str = ""
    last_attempted_at: str = ""
    last_successful_relevant_revision: str = ""
    last_successful_source_revision: str = ""
    last_successful_at: str = ""
    reconciled_at: str = ""
    message: str = ""

    @classmethod
    def read(cls, path: Path) -> ControllerState:
        if not path.exists():
            return cls()
        return cls.model_validate_json(path.read_text())

    def write(self, path: Path) -> None:
        descriptor, temporary_name = tempfile.mkstemp(
            dir=path.parent,
            prefix="state.json.",
        )
        temporary_path = Path(temporary_name)
        try:
            os.fchmod(descriptor, 0o600)
            with os.fdopen(descriptor, "w") as temporary_file:
                temporary_file.write(self.model_dump_json(by_alias=True, indent=2))
                temporary_file.write("\n")
            temporary_path.replace(path)
        except Exception:
            temporary_path.unlink(missing_ok=True)
            raise


class ReconcileSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    repository_url: str = DEFAULT_REPOSITORY_URL
    branch: str = "main"
    state_directory: Path = DEFAULT_STATE_DIRECTORY
    apply_script: Path = DEFAULT_APPLY_SCRIPT
    source_directory: Path | None = None
    force: bool = False
    dry_run: bool = False

    @field_validator("repository_url")
    @classmethod
    def repository_url_is_not_empty(cls, value: str) -> str:
        if not value:
            raise ValueError("repository_url must not be empty")
        return value

    @field_validator("branch")
    @classmethod
    def branch_is_safe(cls, value: str) -> str:
        if (
            not BRANCH_PATTERN.fullmatch(value)
            or value.startswith("/")
            or ".." in value
        ):
            raise ValueError("branch contains unsupported characters")
        return value


def now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def run_git(
    *arguments: str,
    cwd: Path | None = None,
    check: bool = True,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *arguments],
        cwd=cwd,
        check=check,
        text=True,
        capture_output=True,
    )


def require_command(name: str) -> None:
    if shutil.which(name) is None:
        raise RuntimeError(f"{name} is required by the Vector update reconciler")


def read_watched_paths(manifest: Path) -> list[str]:
    watched_paths: list[str] = []
    for raw_line in manifest.read_text().splitlines():
        path = raw_line.strip()
        if not path or path.startswith("#"):
            continue
        if (
            path.startswith("/")
            or ".." in path
            or not WATCHED_PATH_PATTERN.fullmatch(path)
        ):
            raise ValueError(f"invalid watched path in {manifest}: {path}")
        watched_paths.append(path)
    if not watched_paths:
        raise ValueError(
            "the Vector update activation manifest contains no watched paths"
        )
    return watched_paths


def updated_state(
    state: ControllerState,
    *,
    status: Literal["inactive", "pending", "applying", "current", "failed"],
    source_revision: str,
    relevant_revision: str,
    message: str,
) -> ControllerState:
    return state.model_copy(
        update={
            "status": status,
            "observed_source_revision": source_revision,
            "observed_relevant_revision": relevant_revision,
            "reconciled_at": now_iso(),
            "message": message,
        }
    )


class Reconciler:
    def __init__(self, settings: ReconcileSettings) -> None:
        self.settings = settings
        self.settings.state_directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.settings.state_directory.chmod(0o700)
        self.state_path = self.settings.state_directory / "state.json"
        self.bare_repository = self.settings.state_directory / "repository.git"
        self.managed_checkout: Path | None = None

    def reconcile(self) -> None:
        require_command("git")
        if not os.access(self.settings.apply_script, os.X_OK):
            raise RuntimeError(
                f"the Vector update apply script is not executable: {self.settings.apply_script}"
            )

        lock_path = self.settings.state_directory / "reconcile.lock"
        with lock_path.open("a+") as lock_file:
            lock_path.chmod(0o600)
            try:
                fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as error:
                if error.errno not in (errno.EACCES, errno.EAGAIN):
                    raise
                print("another Vector update reconciliation is running")
                return
            self._reconcile_locked()

    def _reconcile_locked(self) -> None:
        try:
            state = ControllerState.read(self.state_path)
        except (OSError, ValidationError) as error:
            raise RuntimeError("the Vector update state file is invalid") from error

        try:
            checkout, source_revision = self._checkout()
            manifest = checkout / "homelab" / "vector-development-update-paths.txt"
            if not manifest.is_file():
                state = updated_state(
                    state,
                    status="inactive",
                    source_revision=source_revision,
                    relevant_revision="",
                    message=f"activation manifest is not present on {self.settings.branch}",
                )
                state.write(self.state_path)
                print(
                    "Vector update reconciliation is inactive until the activation "
                    f"manifest reaches {self.settings.branch}"
                )
                return

            watched_paths = read_watched_paths(manifest)
            relevant_revision = run_git(
                "log",
                "-1",
                "--format=%H",
                "--",
                *watched_paths,
                cwd=checkout,
            ).stdout.strip()
            if not COMMIT_PATTERN.fullmatch(relevant_revision):
                raise RuntimeError(
                    "could not resolve the latest Vector-relevant revision"
                )

            recovery_marker = self.settings.state_directory / "restore-powered-off"
            if (
                not self.settings.force
                and relevant_revision == state.last_successful_relevant_revision
                and state.status not in ("failed", "applying")
                and not recovery_marker.exists()
            ):
                state = updated_state(
                    state,
                    status="current",
                    source_revision=source_revision,
                    relevant_revision=relevant_revision,
                    message="no Vector-relevant change",
                )
                state.write(self.state_path)
                print(
                    f"Vector already has the latest relevant revision {relevant_revision}"
                )
                return

            if self.settings.dry_run:
                state = updated_state(
                    state,
                    status="pending",
                    source_revision=source_revision,
                    relevant_revision=relevant_revision,
                    message="a Vector update would run",
                )
                state.write(self.state_path)
                print(
                    f"Vector would update to source {source_revision} for relevant "
                    f"revision {relevant_revision}"
                )
                return

            verify_only_if_current = (
                not self.settings.force
                and state.status == "failed"
                and source_revision == state.last_attempted_source_revision
            )
            deferred_status: Literal["pending", "failed"] = (
                "failed" if state.status in ("failed", "applying") else "pending"
            )
            state = state.model_copy(
                update={
                    "last_attempted_source_revision": source_revision,
                    "last_attempted_at": now_iso(),
                }
            )
            state = updated_state(
                state,
                status="applying",
                source_revision=source_revision,
                relevant_revision=relevant_revision,
                message="Vector update started",
            )
            state.write(self.state_path)

            apply_environment = os.environ.copy()
            apply_environment.pop("VECTOR_UPDATE_VERIFY_ONLY_IF_CURRENT", None)
            if verify_only_if_current:
                apply_environment["VECTOR_UPDATE_VERIFY_ONLY_IF_CURRENT"] = "1"

            result = subprocess.run(
                [
                    str(self.settings.apply_script),
                    "--source-directory",
                    str(checkout),
                    "--source-revision",
                    source_revision,
                ],
                check=False,
                env=apply_environment,
            )
            if result.returncode == DEFERRED_APPLY_STATUS:
                state = updated_state(
                    state,
                    status=deferred_status,
                    source_revision=source_revision,
                    relevant_revision=relevant_revision,
                    message="Vector update deferred while a game is running",
                )
                state.write(self.state_path)
                print("Vector update deferred while a game is running")
                return
            if result.returncode != 0:
                state = updated_state(
                    state,
                    status="failed",
                    source_revision=source_revision,
                    relevant_revision=relevant_revision,
                    message=f"Vector update failed with status {result.returncode}",
                )
                state.write(self.state_path)
                raise SystemExit(result.returncode)

            completed_at = now_iso()
            state = state.model_copy(
                update={
                    "last_successful_relevant_revision": relevant_revision,
                    "last_successful_source_revision": source_revision,
                    "last_successful_at": completed_at,
                }
            )
            state = updated_state(
                state,
                status="current",
                source_revision=source_revision,
                relevant_revision=relevant_revision,
                message="Vector update passed its health check",
            )
            state.write(self.state_path)
            print(f"Vector updated successfully to {source_revision}")
        finally:
            self._remove_managed_checkout()

    def _checkout(self) -> tuple[Path, str]:
        if self.settings.source_directory is not None:
            checkout = self.settings.source_directory.resolve()
            inside = run_git(
                "rev-parse",
                "--is-inside-work-tree",
                cwd=checkout,
                check=False,
            )
            if inside.returncode != 0 or inside.stdout.strip() != "true":
                raise ValueError("the supplied source directory is not a Git worktree")
            if run_git("status", "--porcelain", cwd=checkout).stdout:
                raise ValueError(
                    "the supplied source directory must have no tracked or untracked changes"
                )
            source_revision = run_git(
                "rev-parse", "--verify", "HEAD", cwd=checkout
            ).stdout.strip()
            return checkout, source_revision

        if not self.bare_repository.exists():
            run_git(
                "clone",
                "--bare",
                "--filter=blob:none",
                self.settings.repository_url,
                str(self.bare_repository),
            )
        configured_url = run_git(
            "--git-dir",
            str(self.bare_repository),
            "remote",
            "get-url",
            "origin",
        ).stdout.strip()
        if configured_url != self.settings.repository_url:
            raise ValueError(
                "the cached repository origin does not match the configured URL"
            )
        run_git(
            "--git-dir",
            str(self.bare_repository),
            "fetch",
            "--prune",
            "origin",
            f"+refs/heads/{self.settings.branch}:refs/remotes/origin/{self.settings.branch}",
        )
        source_revision = run_git(
            "--git-dir",
            str(self.bare_repository),
            "rev-parse",
            "--verify",
            f"refs/remotes/origin/{self.settings.branch}^{{commit}}",
        ).stdout.strip()
        checkout = Path(
            tempfile.mkdtemp(prefix="checkout.", dir=self.settings.state_directory)
        )
        checkout.rmdir()
        self.managed_checkout = checkout
        run_git(
            "--git-dir",
            str(self.bare_repository),
            "worktree",
            "add",
            "--detach",
            str(checkout),
            source_revision,
        )
        return checkout, source_revision

    def _remove_managed_checkout(self) -> None:
        if self.managed_checkout is None:
            return
        run_git(
            "--git-dir",
            str(self.bare_repository),
            "worktree",
            "remove",
            "--force",
            str(self.managed_checkout),
            check=False,
        )
        self.managed_checkout = None


def reconcile(
    repository_url: str = DEFAULT_REPOSITORY_URL,
    branch: str = "main",
    state_directory: str = str(DEFAULT_STATE_DIRECTORY),
    apply_script: str = str(DEFAULT_APPLY_SCRIPT),
    source_directory: str | None = None,
    force: bool = False,
    dry_run: bool = False,
) -> None:
    try:
        settings = ReconcileSettings(
            repository_url=repository_url,
            branch=branch,
            state_directory=Path(state_directory),
            apply_script=Path(apply_script),
            source_directory=Path(source_directory) if source_directory else None,
            force=force,
            dry_run=dry_run,
        )
        Reconciler(settings).reconcile()
    except ValidationError as error:
        raise SystemExit(str(error)) from error


if __name__ == "__main__":
    fire.Fire({"reconcile": reconcile})

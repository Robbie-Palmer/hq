# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = [
#   "pydantic==2.13.5",
#   "pydantic-settings==2.15.0",
# ]
# ///
from __future__ import annotations

import fcntl
import shutil
import subprocess
import time
from collections import Counter
from collections.abc import Callable
from datetime import datetime
from enum import IntEnum, StrEnum
from pathlib import Path
from types import TracebackType
from typing import Annotated, BinaryIO, Final, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    RootModel,
    TypeAdapter,
    ValidationError,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

KIBIBYTE: Final = 1024
MEBIBYTE: Final = KIBIBYTE**2
PROGRESS_THRESHOLD_BYTES: Final = MEBIBYTE
SLOW_DOWNLOAD_BYTES_PER_SECOND: Final = 64 * KIBIBYTE
MAX_KNOWN_DURATION_SECONDS: Final = 8_640_000
MAX_VISIBLE_DOWNLOADS: Final = 15
MAX_VISIBLE_QUEUED: Final = 8
MAX_VISIBLE_ARR_ISSUES: Final = 12
KUBECTL_TIMEOUT_SECONDS: Final = 30
BINARY_UNITS: Final = (
    (KIBIBYTE**4, "T"),
    (KIBIBYTE**3, "G"),
    (KIBIBYTE**2, "M"),
    (KIBIBYTE, "K"),
    (1, ""),
)
SCRIPT_DIRECTORY: Final = Path(__file__).resolve().parent
ARR_QUERY_SCRIPT: Final = SCRIPT_DIRECTORY / "scripts/read-arr-queue.sh"
ARR_REMOVE_SCRIPT: Final = SCRIPT_DIRECTORY / "scripts/remove-arr-queue.sh"
CommandRunner = Callable[..., subprocess.CompletedProcess[str]]


class ImmutableModel(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True, populate_by_name=True)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        extra="ignore",
        frozen=True,
        populate_by_name=True,
        validate_default=True,
    )

    kube_context: str = Field(
        default="colima-homelab-k3s",
        validation_alias="MEDIA_KUBE_CONTEXT",
    )
    namespace: str = Field(default="media", validation_alias="MEDIA_NAMESPACE")
    stall_seconds: Annotated[int, Field(gt=0)] = Field(
        default=1800,
        validation_alias="DOWNLOAD_STALL_SECONDS",
    )
    state_path: Path = Field(
        default_factory=lambda: (
            Path.home() / ".local/share/homelab/media-download-health/state.json"
        ),
        validation_alias="DOWNLOAD_HEALTH_STATE_PATH",
    )
    kubectl_path: Path | None = Field(
        default=None, validation_alias="MEDIA_KUBECTL_PATH"
    )


class TorrentBucket(StrEnum):
    DOWNLOADING = "downloading"
    QUEUED = "queued"
    STALLED = "stalled"
    FAILED = "failed"
    SEEDING = "seeding"
    OTHER = "other"


class TorrentState(StrEnum):
    ERROR = "error"
    MISSING_FILES = "missingFiles"
    UPLOADING = "uploading"
    STOPPED_UPLOAD = "stoppedUP"
    PAUSED_UPLOAD = "pausedUP"
    QUEUED_UPLOAD = "queuedUP"
    STALLED_UPLOAD = "stalledUP"
    CHECKING_UPLOAD = "checkingUP"
    FORCED_UPLOAD = "forcedUP"
    ALLOCATING = "allocating"
    DOWNLOADING = "downloading"
    METADATA_DOWNLOAD = "metaDL"
    STOPPED_DOWNLOAD = "stoppedDL"
    PAUSED_DOWNLOAD = "pausedDL"
    QUEUED_DOWNLOAD = "queuedDL"
    STALLED_DOWNLOAD = "stalledDL"
    CHECKING_DOWNLOAD = "checkingDL"
    FORCED_DOWNLOAD = "forcedDL"
    FORCED_METADATA_DOWNLOAD = "forcedMetaDL"
    CHECKING_RESUME_DATA = "checkingResumeData"
    MOVING = "moving"
    UNKNOWN = "unknown"

    @property
    def bucket(self) -> TorrentBucket:
        match self:
            case TorrentState.DOWNLOADING | TorrentState.FORCED_DOWNLOAD:
                return TorrentBucket.DOWNLOADING
            case TorrentState.QUEUED_DOWNLOAD:
                return TorrentBucket.QUEUED
            case (
                TorrentState.UPLOADING
                | TorrentState.STALLED_UPLOAD
                | TorrentState.FORCED_UPLOAD
                | TorrentState.QUEUED_UPLOAD
            ):
                return TorrentBucket.SEEDING
            case (
                TorrentState.STALLED_DOWNLOAD
                | TorrentState.METADATA_DOWNLOAD
                | TorrentState.FORCED_METADATA_DOWNLOAD
            ):
                return TorrentBucket.STALLED
            case TorrentState.ERROR | TorrentState.MISSING_FILES:
                return TorrentBucket.FAILED
            case _:
                return TorrentBucket.OTHER

    @property
    def contributes_download_speed(self) -> bool:
        return self.bucket in (TorrentBucket.DOWNLOADING, TorrentBucket.STALLED)

    @property
    def can_finish_seeding(self) -> bool:
        return self in (
            TorrentState.UPLOADING,
            TorrentState.STOPPED_UPLOAD,
            TorrentState.PAUSED_UPLOAD,
            TorrentState.QUEUED_UPLOAD,
            TorrentState.STALLED_UPLOAD,
            TorrentState.FORCED_UPLOAD,
        )


class ArrApplication(StrEnum):
    RADARR = "radarr"
    SONARR = "sonarr"

    @property
    def display_name(self) -> str:
        return self.value.capitalize()

    @property
    def port(self) -> int:
        return 7878 if self is ArrApplication.RADARR else 8989

    @property
    def unknown_items_parameter(self) -> str:
        if self is ArrApplication.RADARR:
            return "includeUnknownMovieItems"
        return "includeUnknownSeriesItems"


class ArrQueueStatus(StrEnum):
    COMPLETED = "completed"
    DELAY = "delay"
    DOWNLOADING = "downloading"
    DOWNLOAD_CLIENT_UNAVAILABLE = "downloadClientUnavailable"
    FAILED = "failed"
    FALLBACK = "fallback"
    PAUSED = "paused"
    QUEUED = "queued"
    WARNING = "warning"


class TrackedDownloadStatus(StrEnum):
    OK = "ok"
    WARNING = "warning"
    ERROR = "error"


class ByteSize(ImmutableModel):
    value: int | None

    def __str__(self) -> str:
        if self.value is None or self.value < 0:
            return "?"
        for scale, suffix in BINARY_UNITS:
            if self.value >= scale or scale == 1:
                return f"{self.value / scale:.1f}{suffix}"
        raise AssertionError("binary units must include a unit scale")


class TransferRate(ByteSize):
    def __str__(self) -> str:
        return f"{super().__str__()}/s"


class Duration(ImmutableModel):
    seconds: float | None

    def __str__(self) -> str:
        if (
            self.seconds is None
            or self.seconds < 0
            or self.seconds >= MAX_KNOWN_DURATION_SECONDS
        ):
            return "?"
        seconds = int(self.seconds)
        if seconds < 60:
            return f"{seconds}s"
        if seconds < 3600:
            return f"{seconds // 60}m"
        return f"{seconds // 3600}h{(seconds % 3600) // 60:02d}m"


class TorrentHistory(ImmutableModel):
    downloaded: int = 0
    last_progress: float = 0
    active_download: bool = False


class DownloadStateLock:
    def __init__(self, state_path: Path) -> None:
        self.path = state_path.with_suffix(f"{state_path.suffix}.lock")
        self._handle: BinaryIO | None = None

    def __enter__(self) -> Self:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle: BinaryIO = self.path.open("a+b")
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        self._handle = handle
        return self

    def __exit__(
        self,
        exception_type: type[BaseException] | None,
        exception: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        del exception_type, exception, traceback
        if self._handle is None:
            return
        try:
            fcntl.flock(self._handle.fileno(), fcntl.LOCK_UN)
        finally:
            self._handle.close()
            self._handle = None


class DownloadState(RootModel[dict[str, TorrentHistory]]):
    root: dict[str, TorrentHistory]

    @classmethod
    def from_path(cls, path: Path) -> DownloadState:
        try:
            return cls.model_validate_json(path.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValidationError):
            return cls({})

    def history_for(self, torrent_hash: str) -> TorrentHistory | None:
        return self.root.get(torrent_hash.lower())

    def write_to(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(f"{path.suffix}.tmp")
        temporary.write_text(self.model_dump_json(), encoding="utf-8")
        temporary.replace(path)


class Torrent(ImmutableModel):
    info_hash: str = Field(default="", validation_alias="hash")
    name: str = ""
    state: TorrentState = TorrentState.UNKNOWN
    progress: Annotated[float, Field(ge=0, le=1)] = 0
    size: int = -1
    downloaded: int = 0
    dlspeed: int = 0
    upspeed: int = 0
    num_seeds: int = 0
    num_leechs: int = 0
    eta: int = -1
    ratio: float = 0
    seeding_time: int = 0

    def is_stalled(
        self,
        previous: TorrentHistory | None,
        *,
        now: float,
        stall_seconds: int,
    ) -> bool:
        if self.progress >= 1 or not self.state.contributes_download_speed:
            return False
        if (
            previous is None
            or not previous.active_download
            or now - previous.last_progress < stall_seconds
        ):
            return False
        delta = self.downloaded - previous.downloaded
        peers = self.num_seeds + self.num_leechs
        return delta < PROGRESS_THRESHOLD_BYTES and (
            peers == 0 or self.dlspeed < SLOW_DOWNLOAD_BYTES_PER_SECOND
        )

    def next_history(
        self,
        previous: TorrentHistory | None,
        *,
        now: float,
    ) -> TorrentHistory:
        active_download = (
            self.progress < 1 and self.state.contributes_download_speed
        )
        if not active_download:
            return TorrentHistory(
                downloaded=self.downloaded,
                last_progress=now,
                active_download=False,
            )
        if (
            previous is None
            or not previous.active_download
            or self.downloaded < previous.downloaded
            or self.downloaded - previous.downloaded >= PROGRESS_THRESHOLD_BYTES
        ):
            return TorrentHistory(
                downloaded=self.downloaded,
                last_progress=now,
                active_download=True,
            )
        return TorrentHistory(
            downloaded=previous.downloaded,
            last_progress=previous.last_progress,
            active_download=True,
        )

    def has_finished_seeding(self, *, ratio: float, seconds: int) -> bool:
        return (
            self.progress >= 1
            and self.state.can_finish_seeding
            and (self.ratio >= ratio or self.seeding_time >= seconds)
        )

    def attention_note(
        self,
        previous: TorrentHistory | None,
        *,
        now: float,
        stall_seconds: int,
    ) -> str | None:
        if self.state is TorrentState.ERROR:
            return "qB error"
        if self.state is TorrentState.MISSING_FILES:
            return "missing files"
        if self.progress >= 1 or not self.state.contributes_download_speed:
            return None
        if self.is_stalled(previous, now=now, stall_seconds=stall_seconds):
            assert previous is not None
            return f"no progress {Duration(seconds=now - previous.last_progress)}"
        if self.state.bucket is TorrentBucket.STALLED:
            return "qB stalled"
        return None


class TorrentView(ImmutableModel):
    torrent: Torrent
    note: str | None = None

    def __str__(self) -> str:
        progress = self.torrent.progress * 100
        name = self.torrent.name[:62]
        if self.note:
            return f"  [{self.note}] {name} ({progress:.0f}%)"
        return (
            f"  {progress:5.1f}% {ByteSize(value=self.torrent.size)!s:>5} "
            f"{TransferRate(value=self.torrent.dlspeed)!s:>9} "
            f"{self.torrent.num_seeds:>4}s  "
            f"eta {Duration(seconds=self.torrent.eta)!s:>6}  {name}"
        )


class ArrStatusMessage(ImmutableModel):
    title: str | None = None
    messages: tuple[str, ...] = ()

    def __str__(self) -> str:
        message = "; ".join(self.messages)
        if self.title and message:
            return f"{self.title}: {message}"
        return self.title or message


class ArrQueueRecord(ImmutableModel):
    queue_id: int = Field(default=0, validation_alias="id")
    download_id: str = Field(default="", validation_alias="downloadId")
    status: ArrQueueStatus
    title: str = ""
    error_message: str | None = Field(default=None, validation_alias="errorMessage")
    status_messages: tuple[ArrStatusMessage, ...] = Field(
        default=(),
        validation_alias="statusMessages",
    )
    tracked_download_status: TrackedDownloadStatus | None = Field(
        default=None,
        validation_alias="trackedDownloadStatus",
    )

    @property
    def diagnostics(self) -> tuple[str, ...]:
        messages = tuple(str(status) for status in self.status_messages if str(status))
        if self.error_message:
            return (self.error_message, *messages)
        return messages

    @property
    def needs_attention(self) -> bool:
        return (
            self.status not in (ArrQueueStatus.DOWNLOADING, ArrQueueStatus.QUEUED)
            or bool(self.diagnostics)
            or self.tracked_download_status
            in (TrackedDownloadStatus.WARNING, TrackedDownloadStatus.ERROR)
        )


class ArrQueueResponse(ImmutableModel):
    records: tuple[ArrQueueRecord, ...] = ()


class QbittorrentSeedLimitAction(IntEnum):
    PAUSE_TORRENT = 0
    REMOVE_TORRENT = 1


class QbittorrentPreferences(ImmutableModel):
    max_ratio_enabled: bool = False
    max_ratio: float = 0
    max_ratio_act: QbittorrentSeedLimitAction = (
        QbittorrentSeedLimitAction.PAUSE_TORRENT
    )
    max_seeding_time_enabled: bool = False
    max_seeding_time: int = 0
    dont_count_slow_torrents: bool = False
    slow_torrent_inactive_timer: int = 0


class QbittorrentPreferenceUpdate(ImmutableModel):
    max_ratio_enabled: bool | None = None
    max_ratio: float | None = None
    max_ratio_act: QbittorrentSeedLimitAction | None = None
    max_seeding_time_enabled: bool | None = None
    max_seeding_time: int | None = None
    dont_count_slow_torrents: bool | None = None
    slow_torrent_inactive_timer: int | None = None

    def __str__(self) -> str:
        values = self.model_dump(mode="json", exclude_none=True)
        return ", ".join(f"{name}={value}" for name, value in values.items())


class PipelineSnapshot(ImmutableModel):
    torrents: tuple[Torrent, ...]
    radarr: tuple[ArrQueueRecord, ...]
    sonarr: tuple[ArrQueueRecord, ...]

    @classmethod
    def fetch(cls, client: KubectlClient) -> PipelineSnapshot:
        return cls(
            torrents=client.qbittorrent_torrents(),
            radarr=client.arr_queue(ArrApplication.RADARR),
            sonarr=client.arr_queue(ArrApplication.SONARR),
        )

    def arr_records(
        self,
    ) -> tuple[
        tuple[ArrApplication, tuple[ArrQueueRecord, ...]],
        tuple[ArrApplication, tuple[ArrQueueRecord, ...]],
    ]:
        return (
            (ArrApplication.RADARR, self.radarr),
            (ArrApplication.SONARR, self.sonarr),
        )


class TorrentSummary(ImmutableModel):
    downloading: int
    queued: int
    stalled: int
    failed: int
    seeding: int
    other: int
    download_speed: int
    upload_speed: int
    attention: tuple[TorrentView, ...]

    @classmethod
    def build(
        cls,
        torrents: tuple[Torrent, ...],
        state: DownloadState,
        *,
        now: float,
        stall_seconds: int,
    ) -> TorrentSummary:
        counts: Counter[TorrentBucket] = Counter(
            torrent.state.bucket for torrent in torrents
        )
        attention = tuple(
            TorrentView(torrent=torrent, note=note)
            for torrent in torrents
            if (
                note := torrent.attention_note(
                    state.history_for(torrent.info_hash),
                    now=now,
                    stall_seconds=stall_seconds,
                )
            )
        )
        return cls(
            downloading=counts[TorrentBucket.DOWNLOADING],
            queued=counts[TorrentBucket.QUEUED],
            stalled=counts[TorrentBucket.STALLED],
            failed=counts[TorrentBucket.FAILED],
            seeding=counts[TorrentBucket.SEEDING],
            other=counts[TorrentBucket.OTHER],
            download_speed=sum(
                torrent.dlspeed
                for torrent in torrents
                if torrent.state.contributes_download_speed
            ),
            upload_speed=sum(torrent.upspeed for torrent in torrents),
            attention=attention,
        )


class MediaPipelineReport(ImmutableModel):
    snapshot: PipelineSnapshot
    summary: TorrentSummary
    generated_at: datetime

    @classmethod
    def build(
        cls,
        snapshot: PipelineSnapshot,
        state: DownloadState,
        *,
        now: float,
        stall_seconds: int,
    ) -> MediaPipelineReport:
        return cls(
            snapshot=snapshot,
            summary=TorrentSummary.build(
                snapshot.torrents,
                state,
                now=now,
                stall_seconds=stall_seconds,
            ),
            generated_at=datetime.fromtimestamp(now),
        )

    def _summary_lines(self) -> list[str]:
        lines = [
            f"Media pipeline — {self.generated_at:%F %T}",
            (
                f"  qB: {self.summary.downloading} downloading | "
                f"{self.summary.queued} queued | {self.summary.stalled} stalled | "
                f"{self.summary.failed} failed | {self.summary.seeding} seeding | "
                f"{self.summary.other} other | "
                f"down {TransferRate(value=self.summary.download_speed)} | "
                f"up {TransferRate(value=self.summary.upload_speed)}"
            ),
        ]
        for app, records in self.snapshot.arr_records():
            statuses = Counter(record.status for record in records)
            detail = ", ".join(
                f"{count} {status.value}" for status, count in sorted(statuses.items())
            )
            suffix = f" ({detail})" if detail else ""
            lines.append(f"  {app.display_name}: {len(records)} in queue{suffix}")
        return lines

    def _attention_lines(self) -> list[str]:
        if not self.summary.attention:
            return []
        return ["Needs attention", *(str(view) for view in self.summary.attention), ""]

    def _download_lines(self) -> list[str]:
        active = sorted(
            (
                torrent
                for torrent in self.snapshot.torrents
                if torrent.state.bucket is TorrentBucket.DOWNLOADING
            ),
            key=lambda torrent: torrent.dlspeed,
            reverse=True,
        )
        lines = [f"Downloading ({len(active)})"]
        lines.extend(
            str(TorrentView(torrent=torrent))
            for torrent in active[:MAX_VISIBLE_DOWNLOADS]
        )
        if len(active) > MAX_VISIBLE_DOWNLOADS:
            lines.append(f"  ... and {len(active) - MAX_VISIBLE_DOWNLOADS} more")
        return [*lines, ""]

    def _queued_lines(self) -> list[str]:
        queued = [
            torrent
            for torrent in self.snapshot.torrents
            if torrent.state.bucket is TorrentBucket.QUEUED
        ]
        lines = [f"Queued ({len(queued)})"]
        lines.extend(
            f"  {torrent.name[:76]}" for torrent in queued[:MAX_VISIBLE_QUEUED]
        )
        if len(queued) > MAX_VISIBLE_QUEUED:
            lines.append(f"  ... and {len(queued) - MAX_VISIBLE_QUEUED} more")
        return lines

    def _arr_issue_lines(self) -> list[str]:
        issues = [
            (app, record)
            for app, records in self.snapshot.arr_records()
            for record in records
            if record.needs_attention
        ]
        if not issues:
            return []
        lines = ["", "Arr items outside normal download/queue states"]
        for app, record in issues[:MAX_VISIBLE_ARR_ISSUES]:
            detail = (
                f" — {' | '.join(record.diagnostics)}" if record.diagnostics else ""
            )
            lines.append(
                f"  {app.display_name}: [{record.status.value}] {record.title[:65]}{detail}"
            )
        return lines

    def __str__(self) -> str:
        lines = [
            *self._summary_lines(),
            "",
            *self._attention_lines(),
            *self._download_lines(),
            *self._queued_lines(),
            *self._arr_issue_lines(),
        ]
        return "\n".join(lines)


class KubectlClient:
    def __init__(
        self,
        settings: Settings,
        kubectl: Path | None = None,
        runner: CommandRunner = subprocess.run,
    ) -> None:
        self.settings = settings
        self.kubectl = kubectl or find_kubectl(settings)
        self.runner = runner

    def _exec(
        self,
        app: str,
        command: tuple[str, ...],
        *,
        stdin: str | None = None,
    ) -> str:
        interactive = ("-i",) if stdin is not None else ()
        completed = self.runner(
            (
                str(self.kubectl),
                "--context",
                self.settings.kube_context,
                "--namespace",
                self.settings.namespace,
                "exec",
                *interactive,
                f"deployment/{app}",
                "-c",
                app,
                "--",
                *command,
            ),
            check=True,
            capture_output=True,
            text=True,
            timeout=KUBECTL_TIMEOUT_SECONDS,
            input=stdin,
        )
        return completed.stdout

    def qbittorrent_torrents(self) -> tuple[Torrent, ...]:
        response = self._exec(
            "qbittorrent",
            (
                "curl",
                "--fail",
                "--silent",
                "--show-error",
                "--connect-timeout",
                "5",
                "--max-time",
                "20",
                "--noproxy",
                "*",
                "http://127.0.0.1:8080/api/v2/torrents/info",
            ),
        )
        return TypeAdapter(tuple[Torrent, ...]).validate_json(response)

    def qbittorrent_preferences(self) -> QbittorrentPreferences:
        response = self._exec(
            "qbittorrent",
            (
                "curl",
                "--fail",
                "--silent",
                "--show-error",
                "--connect-timeout",
                "5",
                "--max-time",
                "20",
                "--noproxy",
                "*",
                "http://127.0.0.1:8080/api/v2/app/preferences",
            ),
        )
        return QbittorrentPreferences.model_validate_json(response)

    def set_qbittorrent_preferences(
        self,
        update: QbittorrentPreferenceUpdate,
    ) -> None:
        self._exec(
            "qbittorrent",
            (
                "curl",
                "--fail",
                "--silent",
                "--show-error",
                "--connect-timeout",
                "5",
                "--max-time",
                "20",
                "--noproxy",
                "*",
                "--request",
                "POST",
                "--data-urlencode",
                f"json={update.model_dump_json(exclude_none=True)}",
                "http://127.0.0.1:8080/api/v2/app/setPreferences",
            ),
        )

    def delete_qbittorrent_torrent(
        self,
        torrent_hash: str,
        *,
        delete_files: bool,
    ) -> None:
        self._exec(
            "qbittorrent",
            (
                "curl",
                "--fail",
                "--silent",
                "--show-error",
                "--connect-timeout",
                "5",
                "--max-time",
                "20",
                "--noproxy",
                "*",
                "--request",
                "POST",
                "--data-urlencode",
                f"hashes={torrent_hash}",
                "--data-urlencode",
                f"deleteFiles={str(delete_files).lower()}",
                "http://127.0.0.1:8080/api/v2/torrents/delete",
            ),
        )

    def arr_queue(self, app: ArrApplication) -> tuple[ArrQueueRecord, ...]:
        response = self._exec(
            app.value,
            ("sh", "-s", "--", str(app.port), app.unknown_items_parameter),
            stdin=ARR_QUERY_SCRIPT.read_text(encoding="utf-8"),
        )
        return ArrQueueResponse.model_validate_json(response).records

    def remove_arr_queue(self, app: ArrApplication, queue_id: int) -> None:
        self._exec(
            app.value,
            ("sh", "-s", "--", str(app.port), str(queue_id)),
            stdin=ARR_REMOVE_SCRIPT.read_text(encoding="utf-8"),
        )


def find_kubectl(settings: Settings) -> Path:
    if settings.kubectl_path is not None:
        return settings.kubectl_path
    if binary := shutil.which("kubectl"):
        return Path(binary)
    candidates = sorted(
        Path.home().glob(
            ".local/share/mise/installs/aqua-kubernetes-kubernetes-kubectl/*/kubectl"
        )
    )
    if candidates:
        return candidates[-1]
    raise FileNotFoundError("kubectl not found")


def main() -> None:
    settings = Settings()
    now = time.time()
    snapshot = PipelineSnapshot.fetch(KubectlClient(settings))
    state = DownloadState.from_path(settings.state_path)
    report = MediaPipelineReport.build(
        snapshot,
        state,
        now=now,
        stall_seconds=settings.stall_seconds,
    )
    print(report)


if __name__ == "__main__":
    main()

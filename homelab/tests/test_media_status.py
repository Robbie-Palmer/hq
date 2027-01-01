from __future__ import annotations

import subprocess
from datetime import datetime
from pathlib import Path
from typing import Any

import media_status
import pytest
from media_status import (
    ArrApplication,
    ArrQueueRecord,
    ArrQueueStatus,
    ArrStatusMessage,
    ByteSize,
    DownloadState,
    Duration,
    KubectlClient,
    MediaPipelineReport,
    PipelineSnapshot,
    QbittorrentPreferences,
    QbittorrentPreferenceUpdate,
    QbittorrentSeedLimitAction,
    Settings,
    Torrent,
    TorrentBucket,
    TorrentHistory,
    TorrentState,
    TorrentSummary,
    TorrentView,
    TrackedDownloadStatus,
    TransferRate,
)
from pydantic import TypeAdapter

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def completed(stdout: str) -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess(args=(), returncode=0, stdout=stdout, stderr="")


def test_qbittorrent_is_read_inside_its_pod() -> None:
    calls: list[tuple[tuple[str, ...], dict[str, Any]]] = []

    def run(
        command: tuple[str, ...], **kwargs: Any
    ) -> subprocess.CompletedProcess[str]:
        calls.append((command, kwargs))
        return completed('[{"name":"torrent","state":"unknown"}]')

    client = KubectlClient(Settings(), kubectl=Path("kubectl"), runner=run)

    torrents = client.qbittorrent_torrents()

    assert torrents == (Torrent(name="torrent"),)
    command, kwargs = calls[0]
    assert "exec" in command
    assert "deployment/qbittorrent" in command
    assert "http://127.0.0.1:8080/api/v2/torrents/info" in command
    assert command[command.index("--noproxy") + 1] == "*"
    assert "port-forward" not in command
    assert kwargs["input"] is None


def test_qbittorrent_5_stopped_states_are_deserialized() -> None:
    torrents = TypeAdapter(tuple[Torrent, ...]).validate_json(
        '[{"state":"stoppedDL"},{"state":"stoppedUP"}]'
    )

    assert tuple(torrent.state for torrent in torrents) == (
        TorrentState.STOPPED_DOWNLOAD,
        TorrentState.STOPPED_UPLOAD,
    )
    assert all(torrent.state.bucket is TorrentBucket.OTHER for torrent in torrents)


def test_arr_queue_uses_the_checked_in_pod_script() -> None:
    calls: list[tuple[tuple[str, ...], dict[str, Any]]] = []

    def run(
        command: tuple[str, ...], **kwargs: Any
    ) -> subprocess.CompletedProcess[str]:
        calls.append((command, kwargs))
        return completed('{"records":[{"status":"queued","title":"Episode"}]}')

    client = KubectlClient(Settings(), kubectl=Path("kubectl"), runner=run)

    records = client.arr_queue(ArrApplication.SONARR)

    assert records == (ArrQueueRecord(status=ArrQueueStatus.QUEUED, title="Episode"),)
    command, kwargs = calls[0]
    assert "deployment/sonarr" in command
    assert command[-5:] == (
        "sh",
        "-s",
        "--",
        "8989",
        "includeUnknownSeriesItems",
    )
    script = media_status.ARR_QUERY_SCRIPT.read_text(encoding="utf-8")
    assert kwargs["input"] == script
    assert "--noproxy '*'" in script
    assert "port-forward" not in command


def test_settings_read_environment_without_direct_environment_access(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    state_path = tmp_path / "state.json"
    monkeypatch.setenv("MEDIA_KUBE_CONTEXT", "test-cluster")
    monkeypatch.setenv("MEDIA_NAMESPACE", "test-media")
    monkeypatch.setenv("DOWNLOAD_STALL_SECONDS", "600")
    monkeypatch.setenv("DOWNLOAD_HEALTH_STATE_PATH", str(state_path))

    settings = Settings()

    assert settings.kube_context == "test-cluster"
    assert settings.namespace == "test-media"
    assert settings.stall_seconds == 600
    assert settings.state_path == state_path


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (ByteSize(value=None), "?"),
        (ByteSize(value=1536), "1.5K"),
        (TransferRate(value=1024 * 1024), "1.0M/s"),
        (Duration(seconds=-1), "?"),
        (Duration(seconds=59), "59s"),
        (Duration(seconds=90), "1m"),
        (Duration(seconds=3660), "1h01m"),
    ],
)
def test_value_objects_render_units(value: object, expected: str) -> None:
    assert str(value) == expected


@pytest.mark.parametrize(
    ("state", "expected"),
    [
        (TorrentState.DOWNLOADING, TorrentBucket.DOWNLOADING),
        (TorrentState.QUEUED_DOWNLOAD, TorrentBucket.QUEUED),
        (TorrentState.STALLED_UPLOAD, TorrentBucket.SEEDING),
        (TorrentState.METADATA_DOWNLOAD, TorrentBucket.STALLED),
        (TorrentState.FORCED_METADATA_DOWNLOAD, TorrentBucket.STALLED),
        (TorrentState.ERROR, TorrentBucket.FAILED),
        (TorrentState.MISSING_FILES, TorrentBucket.FAILED),
        (TorrentState.CHECKING_DOWNLOAD, TorrentBucket.OTHER),
    ],
)
def test_torrent_state_classifies_pipeline_bucket(
    state: TorrentState,
    expected: TorrentBucket,
) -> None:
    assert state.bucket is expected


@pytest.mark.parametrize(
    ("state", "expected"),
    [
        (TorrentState.STALLED_DOWNLOAD, "qB stalled"),
        (TorrentState.FORCED_METADATA_DOWNLOAD, "qB stalled"),
        (TorrentState.ERROR, "qB error"),
        (TorrentState.MISSING_FILES, "missing files"),
    ],
)
def test_attention_notes_cover_terminal_and_stalled_states(
    state: TorrentState,
    expected: str,
) -> None:
    torrent = Torrent(state=state, progress=0.4)
    assert torrent.attention_note(None, now=10_000, stall_seconds=1800) == expected


def test_attention_detects_stalled_progress_and_forced_downloads() -> None:
    previous = TorrentHistory(
        downloaded=100,
        last_progress=8200,
        active_download=True,
    )
    stalled = Torrent(
        state=TorrentState.DOWNLOADING,
        progress=0.5,
        downloaded=100,
    )
    forced = stalled.model_copy(update={"state": TorrentState.FORCED_DOWNLOAD})
    progressing = stalled.model_copy(
        update={"downloaded": media_status.PROGRESS_THRESHOLD_BYTES + 100}
    )

    assert (
        stalled.attention_note(previous, now=10_000, stall_seconds=1800)
        == "no progress 30m"
    )
    assert (
        forced.attention_note(previous, now=10_000, stall_seconds=1800)
        == "no progress 30m"
    )
    assert progressing.attention_note(previous, now=10_000, stall_seconds=1800) is None


def test_download_history_accumulates_small_gains_until_meaningful_progress() -> None:
    checkpoint = TorrentHistory(
        downloaded=0,
        last_progress=0,
        active_download=True,
    )
    first_poll = Torrent(
        state=TorrentState.DOWNLOADING,
        progress=0.1,
        downloaded=700 * 1024,
    )

    after_first_poll = first_poll.next_history(checkpoint, now=900)

    assert after_first_poll == checkpoint

    second_poll = first_poll.model_copy(update={"downloaded": 1400 * 1024})

    assert not second_poll.is_stalled(
        after_first_poll,
        now=1800,
        stall_seconds=1800,
    )
    assert second_poll.next_history(after_first_poll, now=1800) == TorrentHistory(
        downloaded=1400 * 1024,
        last_progress=1800,
        active_download=True,
    )


def test_download_history_gives_resumed_downloads_a_fresh_window() -> None:
    active_checkpoint = TorrentHistory(
        downloaded=100,
        last_progress=0,
        active_download=True,
    )
    paused = Torrent(
        state=TorrentState.QUEUED_DOWNLOAD,
        progress=0.2,
        downloaded=100,
    )

    paused_checkpoint = paused.next_history(active_checkpoint, now=1800)

    assert paused_checkpoint == TorrentHistory(
        downloaded=100,
        last_progress=1800,
        active_download=False,
    )

    resumed = paused.model_copy(
        update={
            "state": TorrentState.DOWNLOADING,
            "downloaded": 200,
        }
    )

    assert not resumed.is_stalled(
        paused_checkpoint,
        now=1900,
        stall_seconds=1800,
    )
    assert resumed.next_history(paused_checkpoint, now=1900) == TorrentHistory(
        downloaded=200,
        last_progress=1900,
        active_download=True,
    )


def test_download_state_uses_pydantic_json_deserialization(tmp_path: Path) -> None:
    state_path = tmp_path / "state.json"
    state_path.write_text(
        '{"abc":{"downloaded":42,"last_progress":99}}', encoding="utf-8"
    )

    state = DownloadState.from_path(state_path)

    assert state.history_for("ABC") == TorrentHistory(downloaded=42, last_progress=99)

    copied_path = tmp_path / "copied.json"
    state.write_to(copied_path)
    assert DownloadState.from_path(copied_path) == state


def test_qbittorrent_mutations_use_typed_serialization_inside_the_pod() -> None:
    calls: list[tuple[tuple[str, ...], dict[str, Any]]] = []

    def run(
        command: tuple[str, ...], **kwargs: Any
    ) -> subprocess.CompletedProcess[str]:
        calls.append((command, kwargs))
        if command[-1].endswith("/app/preferences"):
            return completed(
                '{"max_ratio_enabled":true,"max_ratio":1.5,"max_ratio_act":1}'
            )
        return completed("")

    client = KubectlClient(Settings(), kubectl=Path("kubectl"), runner=run)

    assert client.qbittorrent_preferences() == QbittorrentPreferences(
        max_ratio_enabled=True,
        max_ratio=1.5,
        max_ratio_act=QbittorrentSeedLimitAction.REMOVE_TORRENT,
    )
    update = QbittorrentPreferenceUpdate(
        max_ratio=2,
        max_ratio_enabled=True,
        max_ratio_act=QbittorrentSeedLimitAction.PAUSE_TORRENT,
    )
    client.set_qbittorrent_preferences(update)
    client.delete_qbittorrent_torrent("ABC", delete_files=True)

    assert all("deployment/qbittorrent" in call[0] for call in calls)
    preference_command = calls[1][0]
    assert (
        'json={"max_ratio_enabled":true,"max_ratio":2.0,"max_ratio_act":0}'
        in preference_command
    )
    assert str(update) == "max_ratio_enabled=True, max_ratio=2.0, max_ratio_act=0"
    delete_command = calls[2][0]
    assert "hashes=ABC" in delete_command
    assert "deleteFiles=true" in delete_command


def test_arr_removal_uses_checked_in_pod_script() -> None:
    calls: list[tuple[tuple[str, ...], dict[str, Any]]] = []

    def run(
        command: tuple[str, ...], **kwargs: Any
    ) -> subprocess.CompletedProcess[str]:
        calls.append((command, kwargs))
        return completed("")

    client = KubectlClient(Settings(), kubectl=Path("kubectl"), runner=run)

    client.remove_arr_queue(ArrApplication.RADARR, 42)

    command, kwargs = calls[0]
    assert "deployment/radarr" in command
    assert command[-5:] == ("sh", "-s", "--", "7878", "42")
    assert kwargs["input"] == media_status.ARR_REMOVE_SCRIPT.read_text(encoding="utf-8")
    assert "removeFromDownloadClient=true&blocklist=true" in kwargs["input"]


def test_status_task_uses_uv_for_runtime_and_pytest() -> None:
    tasks = (PROJECT_ROOT / "mise.toml").read_text(encoding="utf-8")
    test_task = tasks[tasks.index("[tasks.k3s-test-home-media]") :]
    status_task = tasks[
        tasks.index("[tasks.media-pipeline-status]") : tasks.index(
            "[tasks.media-k3s-backup]"
        )
    ]

    assert "pytest tests/test_media_status.py" in test_task
    assert "uv run --script ../kubernetes/apps/k3s/overlays/home-media/media_status.py" in status_task


def test_report_renders_pipeline_summary_and_diagnostics() -> None:
    torrents = TypeAdapter(tuple[Torrent, ...]).validate_python(
        [
            {
                "hash": "ABC",
                "name": "Fast download",
                "state": "downloading",
                "progress": 0.25,
                "size": 2 * 1024 * 1024,
                "downloaded": 512 * 1024,
                "dlspeed": 1024 * 1024,
                "upspeed": 1024,
                "num_seeds": 4,
                "num_leechs": 2,
                "eta": 90,
            },
            {"hash": "DEF", "name": "Waiting", "state": "queuedDL"},
            {"hash": "GHI", "name": "Seeding", "state": "uploading", "upspeed": 2048},
            {
                "hash": "JKL",
                "name": "Broken download",
                "state": "error",
                "progress": 0.4,
            },
        ]
    )
    snapshot = PipelineSnapshot(
        torrents=torrents,
        radarr=(ArrQueueRecord(status=ArrQueueStatus.DOWNLOADING, title="Film"),),
        sonarr=(
            ArrQueueRecord(
                status=ArrQueueStatus.WARNING,
                title="Episode",
                error_message="No peers",
            ),
            ArrQueueRecord(
                status=ArrQueueStatus.DOWNLOADING,
                title="Still downloading",
                tracked_download_status=TrackedDownloadStatus.WARNING,
                status_messages=(
                    ArrStatusMessage(
                        title="Tracked warning",
                        messages=("Import blocked",),
                    ),
                ),
            ),
            ArrQueueRecord(
                status=ArrQueueStatus.COMPLETED,
                title="Blocked import",
                status_messages=(
                    ArrStatusMessage(
                        title="Import failed",
                        messages=("No eligible files",),
                    ),
                ),
            ),
        ),
    )
    summary = TorrentSummary.build(
        torrents, DownloadState({}), now=10_000, stall_seconds=1800
    )
    report = MediaPipelineReport(
        snapshot=snapshot,
        summary=summary,
        generated_at=datetime(2026, 12, 19, 22),
    )

    rendered = str(report)

    assert "Media pipeline — 2026-12-19 22:00:00" in rendered
    assert "1 downloading | 1 queued | 0 stalled | 1 failed | 1 seeding" in rendered
    assert "down 1.0M/s | up 3.0K/s" in rendered
    assert str(TorrentView(torrent=torrents[3], note="qB error")) in rendered
    assert "Radarr: 1 in queue (1 downloading)" in rendered
    assert "Sonarr: [warning] Episode — No peers" in rendered
    assert (
        "Sonarr: [downloading] Still downloading — Tracked warning: Import blocked"
        in rendered
    )
    assert (
        "Sonarr: [completed] Blocked import — Import failed: No eligible files"
        in rendered
    )
    assert "Fast download" in rendered
    assert "Waiting" in rendered

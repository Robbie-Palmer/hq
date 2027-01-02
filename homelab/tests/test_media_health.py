from __future__ import annotations

from pathlib import Path
from types import TracebackType
from typing import Self

import media_health
import pytest
from media_health import (
    HealthActionKind,
    HealthSettings,
    MediaHealthReconciler,
)
from media_status import (
    ArrApplication,
    ArrQueueRecord,
    ArrQueueStatus,
    DownloadState,
    KubectlClient,
    QbittorrentPreferences,
    QbittorrentPreferenceUpdate,
    QbittorrentSeedLimitAction,
    Torrent,
    TorrentHistory,
    TorrentState,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent


class FakeClient(KubectlClient):
    def __init__(
        self,
        *,
        preferences: QbittorrentPreferences,
        torrents: tuple[Torrent, ...],
        radarr: tuple[ArrQueueRecord, ...] = (),
        sonarr: tuple[ArrQueueRecord, ...] = (),
    ) -> None:
        self.preferences = preferences
        self.torrents = torrents
        self.radarr = radarr
        self.sonarr = sonarr
        self.preference_updates: list[QbittorrentPreferenceUpdate] = []
        self.deleted_torrents: list[tuple[str, bool]] = []
        self.removed_queue_items: list[tuple[ArrApplication, int]] = []

    def qbittorrent_preferences(self) -> QbittorrentPreferences:
        return self.preferences

    def set_qbittorrent_preferences(
        self,
        update: QbittorrentPreferenceUpdate,
    ) -> None:
        self.preference_updates.append(update)

    def qbittorrent_torrents(self) -> tuple[Torrent, ...]:
        return self.torrents

    def arr_queue(self, app: ArrApplication) -> tuple[ArrQueueRecord, ...]:
        return self.radarr if app is ArrApplication.RADARR else self.sonarr

    def delete_qbittorrent_torrent(
        self,
        torrent_hash: str,
        *,
        delete_files: bool,
    ) -> None:
        self.deleted_torrents.append((torrent_hash, delete_files))

    def remove_arr_queue(self, app: ArrApplication, queue_id: int) -> None:
        self.removed_queue_items.append((app, queue_id))


def desired_preferences() -> QbittorrentPreferences:
    return QbittorrentPreferences(
        max_ratio_enabled=True,
        max_ratio=1,
        max_ratio_act=QbittorrentSeedLimitAction.PAUSE_TORRENT,
        max_seeding_time_enabled=True,
        max_seeding_time=7 * 24 * 60,
        dont_count_slow_torrents=True,
        slow_torrent_inactive_timer=5 * 60,
    )


def test_health_settings_use_pydantic_environment_parsing(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    state_path = tmp_path / "health.json"
    monkeypatch.setenv("DOWNLOAD_SEED_DAYS", "3")
    monkeypatch.setenv("DOWNLOAD_SEED_RATIO", "1.5")
    monkeypatch.setenv("DOWNLOAD_HEALTH_DRY_RUN", "true")
    monkeypatch.setenv("DOWNLOAD_HEALTH_STATE_PATH", str(state_path))

    settings = HealthSettings()

    assert settings.seed_days == 3
    assert settings.seed_ratio == 1.5
    assert settings.dry_run is True
    assert settings.state_path == state_path


def test_health_runtime_follows_script_and_launchd_conventions() -> None:
    health_script = (
        PROJECT_ROOT / "../kubernetes/overlays/home-media/media_health.py"
    ).read_text(encoding="utf-8")
    tasks = (PROJECT_ROOT / "../ansible/roles/colima_k3s/tasks/main.yml").read_text(
        encoding="utf-8"
    )
    template = (
        PROJECT_ROOT
        / "../ansible/roles/colima_k3s/templates/homelab.media-download-health.plist.j2"
    ).read_text(encoding="utf-8")
    mise = (PROJECT_ROOT / "mise.toml").read_text(encoding="utf-8")
    inventory = (
        PROJECT_ROOT / "../ansible/inventories/homelab/group_vars/macos_hosts.yml"
    ).read_text(encoding="utf-8")

    assert health_script.startswith("# /// script\n")
    assert '"pydantic==2.13.5"' in health_script
    assert '"pydantic-settings==2.15.0"' in health_script
    assert "os.environ" not in health_script
    assert "os.path" not in health_script
    assert "media_health.py" in tasks
    assert "media_status.py" in tasks
    assert "scripts/remove-arr-queue.sh" in tasks
    assert "register: colima_k3s_uv_binary" in tasks
    assert "{{ colima_k3s_uv_binary.stdout }}" in template
    assert "/opt/homebrew/bin/uv" not in inventory
    assert "<string>run</string>" in template
    assert "<string>--script</string>" in template
    assert "DOWNLOAD_HEALTH_STATE_PATH" in template
    assert "pytest tests/test_media_status.py tests/test_media_health.py" in mise


def test_reconcile_applies_preferences_and_removes_unhealthy_downloads(
    tmp_path: Path,
) -> None:
    state_path = tmp_path / "state.json"
    DownloadState(
        {
            "stalled": TorrentHistory(
                downloaded=100,
                last_progress=100,
                active_download=True,
            ),
            "moving": TorrentHistory(
                downloaded=100,
                last_progress=100,
                active_download=True,
            ),
        }
    ).write_to(state_path)
    client = FakeClient(
        preferences=QbittorrentPreferences(),
        torrents=(
            Torrent(
                info_hash="STALLED",
                name="Stalled film",
                state=TorrentState.DOWNLOADING,
                progress=0.5,
                downloaded=100,
            ),
            Torrent(
                info_hash="SEEDED",
                name="Imported episode",
                state=TorrentState.STOPPED_UPLOAD,
                progress=1,
                ratio=1.2,
            ),
            Torrent(
                info_hash="TRACKED",
                name="Still importing",
                state=TorrentState.UPLOADING,
                progress=1,
                ratio=2,
            ),
            Torrent(
                info_hash="MOVING",
                name="Making progress",
                state=TorrentState.DOWNLOADING,
                progress=0.5,
                downloaded=2_000_000,
            ),
        ),
        radarr=(
            ArrQueueRecord(
                queue_id=42,
                download_id="STALLED",
                status=ArrQueueStatus.DOWNLOADING,
                title="Stalled film",
            ),
        ),
        sonarr=(
            ArrQueueRecord(
                queue_id=43,
                download_id="TRACKED",
                status=ArrQueueStatus.COMPLETED,
                title="Still importing",
            ),
        ),
    )
    settings = HealthSettings(
        state_path=state_path,
        stall_seconds=1800,
    )

    report = MediaHealthReconciler(settings, client).reconcile(now=2000)

    assert client.preference_updates == [
        QbittorrentPreferenceUpdate(
            max_ratio_enabled=True,
            max_ratio=1,
            max_seeding_time_enabled=True,
            max_seeding_time=7 * 24 * 60,
            dont_count_slow_torrents=True,
            slow_torrent_inactive_timer=5 * 60,
        )
    ]
    assert client.removed_queue_items == [(ArrApplication.RADARR, 42)]
    assert client.deleted_torrents == [("SEEDED", True)]
    assert tuple(action.kind for action in report.actions) == (
        HealthActionKind.PREFERENCES,
        HealthActionKind.STALLED_DOWNLOAD,
        HealthActionKind.FINISHED_SEED,
    )
    assert "stalled download: Stalled film from Radarr" in str(report)
    assert "finished seed: Imported episode" in str(report)
    saved = DownloadState.from_path(state_path)
    assert saved.history_for("moving") == TorrentHistory(
        downloaded=2_000_000,
        last_progress=2000,
        active_download=True,
    )
    assert set(saved.root) == {"stalled", "seeded", "tracked", "moving"}


def test_reconcile_dry_run_reports_without_mutating_or_saving(tmp_path: Path) -> None:
    state_path = tmp_path / "state.json"
    client = FakeClient(
        preferences=QbittorrentPreferences(),
        torrents=(
            Torrent(
                info_hash="SEEDED",
                name="Finished",
                state=TorrentState.UPLOADING,
                progress=1,
                seeding_time=8 * 24 * 60 * 60,
            ),
        ),
    )
    settings = HealthSettings(state_path=state_path, dry_run=True)

    report = MediaHealthReconciler(settings, client).reconcile(now=2000)

    assert client.preference_updates == []
    assert client.deleted_torrents == []
    assert client.removed_queue_items == []
    assert not state_path.exists()
    assert report.dry_run is True
    assert str(report).startswith("dry run: checked 1 torrents")


def test_reconcile_replaces_unsafe_automatic_removal_with_pause(tmp_path: Path) -> None:
    client = FakeClient(
        preferences=desired_preferences().model_copy(
            update={
                "max_ratio_act": QbittorrentSeedLimitAction.REMOVE_TORRENT,
            }
        ),
        torrents=(),
    )

    MediaHealthReconciler(
        HealthSettings(state_path=tmp_path / "state.json"),
        client,
    ).reconcile(now=2000)

    assert client.preference_updates == [
        QbittorrentPreferenceUpdate(
            max_ratio_act=QbittorrentSeedLimitAction.PAUSE_TORRENT
        )
    ]


def test_reconcile_holds_state_lock_around_remote_mutations(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    state_path = tmp_path / "state.json"
    events: list[str] = []

    class RecordingLock:
        def __init__(self, path: Path) -> None:
            assert path == state_path
            events.append("created")

        def __enter__(self) -> Self:
            events.append("entered")
            return self

        def __exit__(
            self,
            exception_type: type[BaseException] | None,
            exception: BaseException | None,
            traceback: TracebackType | None,
        ) -> None:
            del exception_type, exception, traceback
            events.append("exited")

    class LockAwareClient(FakeClient):
        def qbittorrent_preferences(self) -> QbittorrentPreferences:
            assert events == ["created", "entered"]
            return super().qbittorrent_preferences()

    monkeypatch.setattr(media_health, "DownloadStateLock", RecordingLock)
    client = LockAwareClient(
        preferences=desired_preferences(),
        torrents=(),
    )

    MediaHealthReconciler(
        HealthSettings(state_path=state_path),
        client,
    ).reconcile(now=2000)

    assert events == ["created", "entered", "exited"]


def test_reconcile_deletes_untracked_stall_directly(tmp_path: Path) -> None:
    state_path = tmp_path / "state.json"
    DownloadState(
        {
            "stalled": TorrentHistory(
                downloaded=0,
                last_progress=0,
                active_download=True,
            )
        }
    ).write_to(state_path)
    client = FakeClient(
        preferences=desired_preferences(),
        torrents=(
            Torrent(
                info_hash="STALLED",
                name="Orphaned download",
                state=TorrentState.STALLED_DOWNLOAD,
                progress=0.2,
            ),
        ),
    )

    report = MediaHealthReconciler(
        HealthSettings(state_path=state_path, stall_seconds=60),
        client,
    ).reconcile(now=100)

    assert client.preference_updates == []
    assert client.deleted_torrents == [("STALLED", True)]
    assert report.actions[0].application is None


def test_reconcile_rejects_matched_arr_record_without_queue_id(tmp_path: Path) -> None:
    state_path = tmp_path / "state.json"
    DownloadState(
        {
            "stalled": TorrentHistory(
                downloaded=0,
                last_progress=0,
                active_download=True,
            )
        }
    ).write_to(state_path)
    client = FakeClient(
        preferences=desired_preferences(),
        torrents=(
            Torrent(
                info_hash="STALLED",
                name="Broken queue record",
                state=TorrentState.DOWNLOADING,
                progress=0.2,
            ),
        ),
        sonarr=(
            ArrQueueRecord(
                download_id="STALLED",
                status=ArrQueueStatus.DOWNLOADING,
            ),
        ),
    )

    reconciler = MediaHealthReconciler(
        HealthSettings(state_path=state_path, stall_seconds=60),
        client,
    )

    with pytest.raises(ValueError, match="Sonarr queue item.*has no ID"):
        reconciler.reconcile(now=100)

# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = [
#   "pydantic==2.13.5",
#   "pydantic-settings==2.15.0",
# ]
# ///
from __future__ import annotations

import time
from enum import StrEnum
from typing import Annotated, Final

from media_status import (
    ArrApplication,
    ArrQueueRecord,
    DownloadState,
    DownloadStateLock,
    ImmutableModel,
    KubectlClient,
    PipelineSnapshot,
    QbittorrentPreferences,
    QbittorrentPreferenceUpdate,
    QbittorrentSeedLimitAction,
    Settings,
    Torrent,
)
from pydantic import Field

MINUTES_PER_DAY: Final = 24 * 60
SECONDS_PER_DAY: Final = 24 * 60 * 60
SLOW_TORRENT_INACTIVE_SECONDS: Final = 5 * 60


class HealthSettings(Settings):
    seed_days: Annotated[int, Field(gt=0)] = Field(
        default=7,
        validation_alias="DOWNLOAD_SEED_DAYS",
    )
    seed_ratio: Annotated[float, Field(ge=0)] = Field(
        default=1.0,
        validation_alias="DOWNLOAD_SEED_RATIO",
    )
    dry_run: bool = Field(
        default=False,
        validation_alias="DOWNLOAD_HEALTH_DRY_RUN",
    )


class HealthActionKind(StrEnum):
    PREFERENCES = "preferences"
    STALLED_DOWNLOAD = "stalled download"
    FINISHED_SEED = "finished seed"


class HealthAction(ImmutableModel):
    kind: HealthActionKind
    subject: str
    application: ArrApplication | None = None

    def __str__(self) -> str:
        target = f" from {self.application.display_name}" if self.application else ""
        return f"{self.kind.value}: {self.subject}{target}"


class HealthReport(ImmutableModel):
    torrent_count: int
    actions: tuple[HealthAction, ...]
    dry_run: bool

    def __str__(self) -> str:
        prefix = "dry run: " if self.dry_run else ""
        verb = "planned" if self.dry_run else "executed"
        lines = [
            (
                f"{prefix}checked {self.torrent_count} torrents; "
                f"{verb} {len(self.actions)} action(s)"
            )
        ]
        lines.extend(f"  {action}" for action in self.actions)
        return "\n".join(lines)


class MediaHealthReconciler:
    def __init__(self, settings: HealthSettings, client: KubectlClient) -> None:
        self.settings = settings
        self.client = client

    def _desired_preferences(self) -> QbittorrentPreferences:
        return QbittorrentPreferences(
            max_ratio_enabled=True,
            max_ratio=self.settings.seed_ratio,
            max_ratio_act=QbittorrentSeedLimitAction.PAUSE_TORRENT,
            max_seeding_time_enabled=True,
            max_seeding_time=self.settings.seed_days * MINUTES_PER_DAY,
            dont_count_slow_torrents=True,
            slow_torrent_inactive_timer=SLOW_TORRENT_INACTIVE_SECONDS,
        )

    def _preference_update(self) -> QbittorrentPreferenceUpdate:
        current = self.client.qbittorrent_preferences()
        desired = self._desired_preferences()
        changed: dict[str, bool | float | int] = {
            name: value
            for name, value in desired.model_dump().items()
            if getattr(current, name) != value
        }
        return QbittorrentPreferenceUpdate.model_validate(changed)

    @staticmethod
    def _queue_by_hash(
        snapshot: PipelineSnapshot,
    ) -> dict[str, tuple[ArrApplication, ArrQueueRecord]]:
        return {
            record.download_id.lower(): (application, record)
            for application, records in snapshot.arr_records()
            for record in records
            if record.download_id
        }

    def _remove_stalled(
        self,
        torrent: Torrent,
        matched_queue: tuple[ArrApplication, ArrQueueRecord] | None,
    ) -> HealthAction:
        if matched_queue is None:
            if not self.settings.dry_run:
                self.client.delete_qbittorrent_torrent(
                    torrent.info_hash,
                    delete_files=True,
                )
            return HealthAction(
                kind=HealthActionKind.STALLED_DOWNLOAD,
                subject=torrent.name,
            )

        application, record = matched_queue
        if record.queue_id < 1:
            raise ValueError(
                f"{application.display_name} queue item for {torrent.name} has no ID"
            )
        if not self.settings.dry_run:
            self.client.remove_arr_queue(application, record.queue_id)
        return HealthAction(
            kind=HealthActionKind.STALLED_DOWNLOAD,
            subject=torrent.name,
            application=application,
        )

    def _remove_finished_seed(self, torrent: Torrent) -> HealthAction:
        if not self.settings.dry_run:
            self.client.delete_qbittorrent_torrent(
                torrent.info_hash,
                delete_files=True,
            )
        return HealthAction(
            kind=HealthActionKind.FINISHED_SEED,
            subject=torrent.name,
        )

    def _reconcile(self, *, now: float) -> HealthReport:
        actions: list[HealthAction] = []
        preference_update = self._preference_update()
        if preference_update.model_dump(exclude_none=True):
            if not self.settings.dry_run:
                self.client.set_qbittorrent_preferences(preference_update)
            actions.append(
                HealthAction(
                    kind=HealthActionKind.PREFERENCES,
                    subject=f"qBittorrent {preference_update}",
                )
            )

        snapshot = PipelineSnapshot.fetch(self.client)
        queue_by_hash = self._queue_by_hash(snapshot)
        previous_state = DownloadState.from_path(self.settings.state_path)
        current_history = {}
        seed_seconds = self.settings.seed_days * SECONDS_PER_DAY

        for torrent in snapshot.torrents:
            if not torrent.info_hash:
                continue
            digest = torrent.info_hash.lower()
            previous = previous_state.history_for(digest)
            current_history[digest] = torrent.next_history(previous, now=now)
            matched_queue = queue_by_hash.get(digest)
            if torrent.is_stalled(
                previous,
                now=now,
                stall_seconds=self.settings.stall_seconds,
            ):
                actions.append(self._remove_stalled(torrent, matched_queue))
            elif matched_queue is None and torrent.has_finished_seeding(
                ratio=self.settings.seed_ratio,
                seconds=seed_seconds,
            ):
                actions.append(self._remove_finished_seed(torrent))

        if not self.settings.dry_run:
            DownloadState(current_history).write_to(self.settings.state_path)

        return HealthReport(
            torrent_count=len(snapshot.torrents),
            actions=tuple(actions),
            dry_run=self.settings.dry_run,
        )

    def reconcile(self, *, now: float) -> HealthReport:
        if self.settings.dry_run:
            return self._reconcile(now=now)
        with DownloadStateLock(self.settings.state_path):
            return self._reconcile(now=now)


def main() -> None:
    settings = HealthSettings()
    report = MediaHealthReconciler(
        settings,
        KubectlClient(settings),
    ).reconcile(now=time.time())
    print(report)


if __name__ == "__main__":
    main()

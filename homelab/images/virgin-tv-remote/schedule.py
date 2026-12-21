# ruff: noqa: TRY004
from __future__ import annotations

import json
import os
import tempfile
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

DAY_NAMES = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


@dataclass(frozen=True)
class ScheduleEntry:
    id: str
    programme: str
    channel_number: str
    days: tuple[int, ...]
    enabled: bool

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "programme": self.programme,
            "channel_number": self.channel_number,
            "days": [DAY_NAMES[day] for day in self.days],
            "enabled": self.enabled,
        }


@dataclass(frozen=True)
class ScheduleConfig:
    timezone_name: str
    timezone: ZoneInfo
    guide_refresh_minutes: int
    grace_minutes: int
    entries: tuple[ScheduleEntry, ...]


@dataclass(frozen=True)
class ResolvedOccurrence:
    key: str
    entry: ScheduleEntry
    scheduled_for: datetime
    event_id: str


def normalized_title(value: str) -> str:
    return " ".join(value.casefold().split())


def load_schedule(path: str | Path) -> ScheduleConfig:
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError("schedule must be a JSON object")

    timezone_name = raw.get("timezone", "Europe/London")
    if not isinstance(timezone_name, str) or not timezone_name:
        raise ValueError("schedule timezone must be a non-empty string")
    try:
        timezone = ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError as error:
        raise ValueError(f"unknown schedule timezone: {timezone_name}") from error

    guide_refresh_minutes = raw.get("guide_refresh_minutes", 180)
    if (
        not isinstance(guide_refresh_minutes, int)
        or not 15 <= guide_refresh_minutes <= 720
    ):
        raise ValueError("schedule guide_refresh_minutes must be between 15 and 720")

    grace_minutes = raw.get("grace_minutes", 10)
    if not isinstance(grace_minutes, int) or not 1 <= grace_minutes <= 60:
        raise ValueError("schedule grace_minutes must be between 1 and 60")

    raw_entries = raw.get("entries", [])
    if not isinstance(raw_entries, list):
        raise ValueError("schedule entries must be a list")

    entries: list[ScheduleEntry] = []
    seen_ids: set[str] = set()
    for raw_entry in raw_entries:
        if not isinstance(raw_entry, dict):
            raise ValueError("each schedule entry must be a JSON object")
        entry_id = raw_entry.get("id")
        programme = raw_entry.get("programme")
        channel_number = str(raw_entry.get("channel_number", "")).strip()
        enabled = raw_entry.get("enabled", True)
        if not isinstance(entry_id, str) or not entry_id.strip():
            raise ValueError("each schedule entry needs an id")
        entry_id = entry_id.strip()
        if entry_id in seen_ids:
            raise ValueError(f"duplicate schedule id: {entry_id}")
        if not isinstance(programme, str) or not programme.strip():
            raise ValueError(f"schedule {entry_id} needs a programme title")
        if not channel_number.isdigit() or not 1 <= len(channel_number) <= 4:
            raise ValueError(f"schedule {entry_id} has an invalid channel number")
        if not isinstance(enabled, bool):
            raise ValueError(f"schedule {entry_id} enabled must be true or false")

        raw_days = raw_entry.get("days", list(DAY_NAMES))
        if not isinstance(raw_days, list) or not raw_days:
            raise ValueError(f"schedule {entry_id} needs at least one day")
        days: list[int] = []
        for raw_day in raw_days:
            if not isinstance(raw_day, str) or raw_day.lower() not in DAY_NAMES:
                raise ValueError(f"schedule {entry_id} has an invalid day")
            day = DAY_NAMES.index(raw_day.lower())
            if day not in days:
                days.append(day)

        seen_ids.add(entry_id)
        entries.append(
            ScheduleEntry(
                id=entry_id,
                programme=programme.strip(),
                channel_number=channel_number,
                days=tuple(sorted(days)),
                enabled=enabled,
            )
        )

    return ScheduleConfig(
        timezone_name=timezone_name,
        timezone=timezone,
        guide_refresh_minutes=guide_refresh_minutes,
        grace_minutes=grace_minutes,
        entries=tuple(entries),
    )


def resolve_guide_occurrences(
    config: ScheduleConfig,
    guides: Iterable[Any],
    channels: dict[str, Any],
) -> list[ResolvedOccurrence]:
    guide_list = tuple(guides)
    channel_ids = {
        str(channel.channel_number): channel.id for channel in channels.values()
    }
    resolved: list[ResolvedOccurrence] = []
    seen: set[str] = set()
    for entry in config.entries:
        if not entry.enabled:
            continue
        channel_id = channel_ids.get(entry.channel_number)
        if channel_id is None:
            continue
        for occurrence in _entry_occurrences(config, entry, guide_list, channel_id):
            if occurrence.key in seen:
                continue
            seen.add(occurrence.key)
            resolved.append(occurrence)
    return sorted(resolved, key=lambda occurrence: occurrence.scheduled_for)


def _entry_occurrences(
    config: ScheduleConfig,
    entry: ScheduleEntry,
    guides: Iterable[Any],
    channel_id: str,
) -> list[ResolvedOccurrence]:
    occurrences: list[ResolvedOccurrence] = []
    for guide in guides:
        for event in guide.get_channel_events(channel_id):
            occurrence = _event_occurrence(config, entry, event)
            if occurrence is not None:
                occurrences.append(occurrence)
    return occurrences


def _event_occurrence(
    config: ScheduleConfig,
    entry: ScheduleEntry,
    event: Any,
) -> ResolvedOccurrence | None:
    if event.is_placeholder or event.start_time is None:
        return None
    if normalized_title(event.title) != normalized_title(entry.programme):
        return None

    scheduled_for = datetime.fromtimestamp(event.start_time, UTC)
    if scheduled_for.astimezone(config.timezone).weekday() not in entry.days:
        return None

    event_id = event.event_id or str(int(event.start_time))
    return ResolvedOccurrence(
        key=f"{entry.id}:{event_id}",
        entry=entry,
        scheduled_for=scheduled_for,
        event_id=event_id,
    )


def due_occurrences(
    config: ScheduleConfig,
    occurrences: Iterable[ResolvedOccurrence],
    now: datetime,
    completed: set[str],
) -> list[ResolvedOccurrence]:
    deadline_offset = timedelta(minutes=config.grace_minutes)
    return [
        occurrence
        for occurrence in occurrences
        if occurrence.key not in completed
        and occurrence.scheduled_for <= now < occurrence.scheduled_for + deadline_offset
    ]


def next_occurrence(
    occurrences: Iterable[ResolvedOccurrence],
    entry_id: str,
    now: datetime,
) -> ResolvedOccurrence | None:
    return next(
        (
            occurrence
            for occurrence in occurrences
            if occurrence.entry.id == entry_id and occurrence.scheduled_for >= now
        ),
        None,
    )


class ScheduleHistory:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self._records = self._load()
        if self._mark_interrupted_records():
            self._save(self._records)

    def _load(self) -> dict[str, dict[str, Any]]:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        except json.JSONDecodeError as error:
            raise ValueError("schedule history is not valid JSON") from error
        if not isinstance(raw, dict):
            raise ValueError("schedule history must be a JSON object")
        records = raw.get("records")
        if not isinstance(records, dict):
            raise ValueError("schedule history records must be a JSON object")
        return {
            key: value
            for key, value in records.items()
            if isinstance(key, str) and isinstance(value, dict)
        }

    def keys(self) -> set[str]:
        return set(self._records)

    def record(self, key: str, value: dict[str, Any]) -> None:
        candidate = {**self._records, key: value}
        ordered = sorted(
            candidate.items(),
            key=lambda item: str(item[1].get("attempted_at", "")),
            reverse=True,
        )[:100]
        candidate = dict(ordered)
        self._save(candidate)
        self._records = candidate

    def recent(self, limit: int = 10) -> list[dict[str, Any]]:
        return list(self._records.values())[:limit]

    def _mark_interrupted_records(self) -> bool:
        changed = False
        for key, record in self._records.items():
            if record.get("status") not in {"checking", "accepted"}:
                continue
            self._records[key] = {**record, "status": "interrupted_unknown"}
            changed = True
        return changed

    def _save(self, records: dict[str, dict[str, Any]]) -> None:
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        descriptor, temporary_path = tempfile.mkstemp(
            dir=self.path.parent,
            prefix=f".{self.path.name}.",
        )
        try:
            os.fchmod(descriptor, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump({"records": records}, handle, separators=(",", ":"))
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary_path, self.path)
            parent_descriptor = os.open(self.path.parent, os.O_RDONLY)
            try:
                os.fsync(parent_descriptor)
            finally:
                os.close(parent_descriptor)
        except Exception:
            try:
                os.unlink(temporary_path)
            except FileNotFoundError:
                pass
            raise

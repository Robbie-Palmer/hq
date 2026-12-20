"""Safe, persisted programme schedules for the Virgin TV controller."""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass
from datetime import datetime, time, timedelta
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
    at: time
    enabled: bool

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "programme": self.programme,
            "channel_number": self.channel_number,
            "days": [DAY_NAMES[day] for day in self.days],
            "time": self.at.strftime("%H:%M"),
            "enabled": self.enabled,
        }


@dataclass(frozen=True)
class ScheduleConfig:
    timezone_name: str
    timezone: ZoneInfo
    grace_minutes: int
    entries: tuple[ScheduleEntry, ...]


@dataclass(frozen=True)
class DueOccurrence:
    key: str
    entry: ScheduleEntry
    scheduled_for: datetime


def _load_time(value: Any) -> time:
    if not isinstance(value, str) or len(value) != 5:
        raise ValueError("schedule time must use HH:MM")
    try:
        parsed = time.fromisoformat(value)
    except ValueError as error:
        raise ValueError("schedule time must use HH:MM") from error
    if parsed.second or parsed.microsecond:
        raise ValueError("schedule time must use HH:MM")
    return parsed


def load_schedule(path: str | Path) -> ScheduleConfig:
    """Read and validate the tracked programme schedule."""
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

    grace_minutes = raw.get("grace_minutes", 10)
    if not isinstance(grace_minutes, int) or not 1 <= grace_minutes <= 60:
        raise ValueError("schedule grace_minutes must be between 1 and 60")

    raw_entries = raw.get("entries", [])
    if not isinstance(raw_entries, list):
        raise ValueError("schedule entries must be a list")

    entries: list[ScheduleEntry] = []
    seen_ids: set[str] = set()
    occupied_slots: set[tuple[int, time]] = set()
    for raw_entry in raw_entries:
        if not isinstance(raw_entry, dict):
            raise ValueError("each schedule entry must be a JSON object")
        entry_id = raw_entry.get("id")
        programme = raw_entry.get("programme")
        channel_number = str(raw_entry.get("channel_number", "")).strip()
        raw_days = raw_entry.get("days")
        enabled = raw_entry.get("enabled", True)
        if not isinstance(entry_id, str) or not entry_id.strip():
            raise ValueError("each schedule entry needs an id")
        entry_id = entry_id.strip()
        if entry_id in seen_ids:
            raise ValueError(f"duplicate schedule id: {entry_id}")
        if not isinstance(programme, str) or not programme.strip():
            raise ValueError(f"schedule {entry_id} needs a programme label")
        if not channel_number.isdigit() or not 1 <= len(channel_number) <= 4:
            raise ValueError(f"schedule {entry_id} has an invalid channel number")
        if not isinstance(raw_days, list) or not raw_days:
            raise ValueError(f"schedule {entry_id} needs at least one day")
        if not isinstance(enabled, bool):
            raise ValueError(f"schedule {entry_id} enabled must be true or false")

        days: list[int] = []
        for raw_day in raw_days:
            if not isinstance(raw_day, str) or raw_day.lower() not in DAY_NAMES:
                raise ValueError(f"schedule {entry_id} has an invalid day")
            day = DAY_NAMES.index(raw_day.lower())
            if day not in days:
                days.append(day)
        at = _load_time(raw_entry.get("time"))
        if enabled:
            for day in days:
                slot = (day, at)
                if slot in occupied_slots:
                    raise ValueError(
                        f"schedule {entry_id} conflicts with another enabled entry"
                    )
                occupied_slots.add(slot)

        seen_ids.add(entry_id)
        entries.append(
            ScheduleEntry(
                id=entry_id,
                programme=programme.strip(),
                channel_number=channel_number,
                days=tuple(sorted(days)),
                at=at,
                enabled=enabled,
            )
        )

    return ScheduleConfig(
        timezone_name=timezone_name,
        timezone=timezone,
        grace_minutes=grace_minutes,
        entries=tuple(entries),
    )


def occurrence_key(entry: ScheduleEntry, scheduled_for: datetime) -> str:
    return f"{entry.id}:{scheduled_for.date().isoformat()}:{entry.at.strftime('%H:%M')}"


def due_occurrences(
    config: ScheduleConfig,
    now: datetime,
    completed: set[str],
) -> list[DueOccurrence]:
    local_now = now.astimezone(config.timezone)
    due: list[DueOccurrence] = []
    for entry in config.entries:
        if not entry.enabled or local_now.weekday() not in entry.days:
            continue
        scheduled_for = datetime.combine(
            local_now.date(),
            entry.at,
            tzinfo=config.timezone,
        )
        key = occurrence_key(entry, scheduled_for)
        if key in completed:
            continue
        deadline = scheduled_for + timedelta(minutes=config.grace_minutes)
        if scheduled_for <= local_now < deadline:
            due.append(DueOccurrence(key, entry, scheduled_for))
    return due


def next_occurrence(
    entry: ScheduleEntry,
    now: datetime,
    timezone: ZoneInfo,
) -> datetime | None:
    if not entry.enabled:
        return None
    local_now = now.astimezone(timezone)
    for offset in range(8):
        candidate_date = local_now.date() + timedelta(days=offset)
        if candidate_date.weekday() not in entry.days:
            continue
        candidate = datetime.combine(candidate_date, entry.at, tzinfo=timezone)
        if candidate >= local_now:
            return candidate
    return None


class ScheduleHistory:
    """Persist attempted occurrences so restarts never repeat a channel change."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self._records = self._load()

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
        self._records[key] = value
        ordered = sorted(
            self._records.items(),
            key=lambda item: str(item[1].get("attempted_at", "")),
            reverse=True,
        )[:100]
        self._records = dict(ordered)
        self._save()

    def recent(self, limit: int = 10) -> list[dict[str, Any]]:
        return list(self._records.values())[:limit]

    def _save(self) -> None:
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        descriptor, temporary_path = tempfile.mkstemp(
            dir=self.path.parent,
            prefix=f".{self.path.name}.",
        )
        try:
            os.fchmod(descriptor, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump({"records": self._records}, handle, separators=(",", ":"))
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary_path, self.path)
        except Exception:
            try:
                os.unlink(temporary_path)
            except FileNotFoundError:
                pass
            raise

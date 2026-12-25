from __future__ import annotations

import os
import tempfile
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Any, Final, Self
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    ValidationError,
    field_validator,
    model_validator,
)

MAX_HISTORY_RECORDS: Final = 100
DEFAULT_TIMEZONE: Final = "Europe/London"
DEFAULT_GUIDE_REFRESH_MINUTES: Final = 180
DEFAULT_GRACE_MINUTES: Final = 10


class DayName(StrEnum):
    MONDAY = "mon"
    TUESDAY = "tue"
    WEDNESDAY = "wed"
    THURSDAY = "thu"
    FRIDAY = "fri"
    SATURDAY = "sat"
    SUNDAY = "sun"


DAY_INDEX: Final = {day: index for index, day in enumerate(DayName)}


class ScheduleEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    id: Annotated[str, Field(min_length=1)]
    programme: Annotated[str, Field(min_length=1)]
    channel_number: Annotated[str, Field(pattern=r"^\d{1,4}$")]
    days: tuple[DayName, ...] = tuple(DayName)
    enabled: StrictBool = True

    @field_validator("days")
    @classmethod
    def validate_days(cls, value: tuple[DayName, ...]) -> tuple[DayName, ...]:
        if not value:
            raise ValueError("needs at least one day")
        return tuple(sorted(set(value), key=DAY_INDEX.__getitem__))

    @property
    def weekdays(self) -> tuple[int, ...]:
        return tuple(DAY_INDEX[day] for day in self.days)


class ScheduleConfig(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        frozen=True,
        populate_by_name=True,
    )

    timezone_name: str = Field(default=DEFAULT_TIMEZONE, alias="timezone")
    guide_refresh_minutes: Annotated[int, Field(ge=15, le=720)] = (
        DEFAULT_GUIDE_REFRESH_MINUTES
    )
    grace_minutes: Annotated[int, Field(ge=1, le=60)] = DEFAULT_GRACE_MINUTES
    entries: tuple[ScheduleEntry, ...] = ()

    @field_validator("timezone_name")
    @classmethod
    def validate_timezone(cls, value: str) -> str:
        if not value:
            raise ValueError("timezone must be a non-empty string")
        try:
            ZoneInfo(value)
        except ZoneInfoNotFoundError as error:
            raise ValueError(f"unknown schedule timezone: {value}") from error
        return value

    @model_validator(mode="after")
    def unique_entry_ids(self) -> Self:
        entry_ids = [entry.id for entry in self.entries]
        if len(set(entry_ids)) != len(entry_ids):
            duplicate_id = next(
                entry_id for entry_id in entry_ids if entry_ids.count(entry_id) > 1
            )
            raise ValueError(f"duplicate schedule id: {duplicate_id}")
        return self

    @property
    def timezone(self) -> ZoneInfo:
        return ZoneInfo(self.timezone_name)


@dataclass(frozen=True)
class ResolvedOccurrence:
    key: str
    entry: ScheduleEntry
    scheduled_for: datetime
    event_id: str


class ScheduleStatus(StrEnum):
    ACCEPTED = "accepted"
    ACCEPTED_UNCONFIRMED = "accepted_unconfirmed"
    ALREADY_ON_CHANNEL = "already_on_channel"
    CHECKING = "checking"
    CONFIRMED = "confirmed"
    FAILED = "failed"
    INTERRUPTED_UNKNOWN = "interrupted_unknown"
    SKIPPED_BOX_NOT_RUNNING = "skipped_box_not_running"


class ScheduleRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str | None = None
    programme: str | None = None
    channel_number: str | None = None
    scheduled_for: datetime | None = None
    attempted_at: datetime
    status: ScheduleStatus
    error: str | None = None


class ScheduleHistoryDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")

    records: dict[str, ScheduleRecord]
    completed_keys: tuple[str, ...] = ()


def normalized_title(value: str) -> str:
    return " ".join(value.casefold().split())


def load_schedule(path: str | Path) -> ScheduleConfig:
    return ScheduleConfig.model_validate_json(Path(path).read_text(encoding="utf-8"))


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
            occurrence = _event_occurrence(config, entry, event, channel_id)
            if occurrence is not None:
                occurrences.append(occurrence)
    return occurrences


def _event_occurrence(
    config: ScheduleConfig,
    entry: ScheduleEntry,
    event: Any,
    channel_id: str,
) -> ResolvedOccurrence | None:
    if event.is_placeholder or event.start_time is None:
        return None
    if normalized_title(event.title) != normalized_title(entry.programme):
        return None

    scheduled_for = datetime.fromtimestamp(event.start_time, UTC)
    if scheduled_for.astimezone(config.timezone).weekday() not in entry.weekdays:
        return None

    event_id = event.event_id or str(int(event.start_time))
    return ResolvedOccurrence(
        key=f"{channel_id}:{event_id}",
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
        self._records, self._completed_keys = self._load()
        if self._mark_interrupted_records():
            self._save(self._records, self._completed_keys)

    def _load(self) -> tuple[dict[str, ScheduleRecord], set[str]]:
        try:
            document = ScheduleHistoryDocument.model_validate_json(
                self.path.read_text(encoding="utf-8")
            )
        except FileNotFoundError:
            return {}, set()
        except ValidationError as error:
            if any(detail["type"] == "json_invalid" for detail in error.errors()):
                raise ValueError("schedule history is not valid JSON") from error
            raise ValueError(f"invalid schedule history: {error}") from error
        completed_keys = set(document.completed_keys)
        completed_keys.update(document.records)
        return document.records, completed_keys

    def keys(self) -> set[str]:
        return set(self._completed_keys)

    def __contains__(self, key: str) -> bool:
        return key in self._completed_keys

    def record(self, key: str, value: ScheduleRecord) -> None:
        candidate = {**self._records, key: value}
        ordered = sorted(
            candidate.items(),
            key=lambda item: item[1].attempted_at,
            reverse=True,
        )[:MAX_HISTORY_RECORDS]
        candidate = dict(ordered)
        completed_keys = self._completed_keys | {key}
        self._save(candidate, completed_keys)
        self._records = candidate
        self._completed_keys = completed_keys

    def recent(self, limit: int = 10) -> list[ScheduleRecord]:
        return list(self._records.values())[:limit]

    def _mark_interrupted_records(self) -> bool:
        changed = False
        interrupted = {ScheduleStatus.CHECKING, ScheduleStatus.ACCEPTED}
        for key, record in self._records.items():
            if record.status not in interrupted:
                continue
            self._records[key] = record.model_copy(
                update={"status": ScheduleStatus.INTERRUPTED_UNKNOWN}
            )
            changed = True
        return changed

    def _save(
        self,
        records: dict[str, ScheduleRecord],
        completed_keys: set[str],
    ) -> None:
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        descriptor, temporary_name = tempfile.mkstemp(
            dir=self.path.parent,
            prefix=f".{self.path.name}.",
        )
        temporary_path = Path(temporary_name)
        document = ScheduleHistoryDocument(
            records=records,
            completed_keys=tuple(sorted(completed_keys)),
        )
        try:
            os.fchmod(descriptor, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                handle.write(document.model_dump_json(exclude_none=True))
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
            temporary_path.unlink(missing_ok=True)
            raise

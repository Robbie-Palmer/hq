from __future__ import annotations

import asyncio
import json
import os
import tempfile
from datetime import UTC, datetime, timedelta
from logging import WARNING
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import aiohttp
import app as app_module
import pytest
from app import (
    CommandPayload,
    Controller,
    CredentialSource,
    RemoteAction,
    execute_command,
    get_intent_artwork_url,
    safe_artwork_url,
    serialize_device,
    tv_go_channel_url,
)
from lghorizon import LGHorizonApiConnectionError
from pydantic import SecretStr
from schedule import (
    ResolvedOccurrence,
    ScheduleConfig,
    ScheduleHistory,
    ScheduleHistoryDocument,
    ScheduleRecord,
    ScheduleStatus,
    due_occurrences,
    load_schedule,
    next_occurrence,
    resolve_guide_occurrences,
)
from settings import LogLevel, Settings
from token_store import TokenStore


class FakeDevice:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str | None]] = []
        self.device_state = SimpleNamespace()
        self.is_available = False

    async def turn_on(self) -> None:
        self.calls.append(("turn_on", None))

    async def turn_off(self) -> None:
        self.calls.append(("turn_off", None))

    async def set_channel_by_number(self, number: str) -> None:
        self.calls.append(("set_channel", number))

    async def send_key_to_box(self, key: str) -> None:
        self.calls.append(("key", key))


def controller_settings(
    directory: Path,
    *,
    schedule_file: Path | None = None,
    refresh_token: str = "",
) -> Settings:
    resolved_schedule = schedule_file or directory / "schedule.json"
    if not resolved_schedule.exists():
        resolved_schedule.write_text('{"entries": []}', encoding="utf-8")
    return Settings(
        refresh_token=SecretStr(refresh_token),
        token_file=directory / "refresh-token",
        schedule_file=resolved_schedule,
        schedule_state_file=directory / "schedule-state.json",
    )


def schedule_record(status: ScheduleStatus) -> ScheduleRecord:
    return ScheduleRecord(
        programme="Morning Live",
        attempted_at=datetime(2026, 12, 21, 9, 30, tzinfo=UTC),
        status=status,
    )


class TestSettings:
    def test_production_log_levels_exclude_debug(self) -> None:
        assert Settings.model_validate({"log_level": "INFO"}).log_level is LogLevel.INFO

        with pytest.raises(ValueError, match="Input should be 'INFO'"):
            Settings.model_validate({"log_level": "DEBUG"})


class TestTokenStore:
    def test_round_trip_and_replacement(self, tmp_path: Path) -> None:
        path = tmp_path / "state" / "refresh-token"
        store = TokenStore(path)
        assert store.load() is None
        store.save("first")
        store.save("second")
        assert store.load() == "second"
        assert path.stat().st_mode & 0o777 == 0o600

    def test_empty_token_is_rejected(self, tmp_path: Path) -> None:
        store = TokenStore(tmp_path / "refresh-token")
        with pytest.raises(ValueError):
            store.save("   ")

    def test_failed_replacement_removes_temporary_file(
        self,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
    ) -> None:
        def fail_replace(*_args: object) -> None:
            raise OSError("disk error")

        monkeypatch.setattr(os, "replace", fail_replace)
        store = TokenStore(tmp_path / "refresh-token")

        with pytest.raises(OSError, match="disk error"):
            store.save("token")

        assert list(tmp_path.iterdir()) == []

    def test_parent_directory_is_synchronised(
        self,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
    ) -> None:
        calls = 0
        real_fsync = os.fsync

        def count_fsync(descriptor: int) -> None:
            nonlocal calls
            calls += 1
            real_fsync(descriptor)

        monkeypatch.setattr(os, "fsync", count_fsync)
        TokenStore(tmp_path / "refresh-token").save("token")

        assert calls == 2


class TestCommand:
    def test_channel_number_is_validated(self) -> None:
        device = FakeDevice()
        asyncio.run(
            execute_command(
                device,
                CommandPayload(
                    action=RemoteAction.SET_CHANNEL,
                    channel_number="101",
                ),
            )
        )
        assert device.calls == [("set_channel", "101")]
        with pytest.raises(ValueError):
            CommandPayload(
                action=RemoteAction.SET_CHANNEL,
                channel_number="BBC One",
            )

    def test_keys_are_allowlisted(self) -> None:
        device = FakeDevice()
        asyncio.run(execute_command(device, CommandPayload(action=RemoteAction.GUIDE)))
        assert device.calls == [("key", "Guide")]
        with pytest.raises(ValueError):
            CommandPayload.model_validate({"action": "display_message"})


class TestTvGoLink:
    def test_channel_identifier_is_encoded(self) -> None:
        assert (
            tv_go_channel_url("bbc/one hd")
            == "https://virgintvgo.virginmedia.com/en/details/channel/bbc%2Fone%20hd"
        )


class TestDeviceSerialization:
    def test_playback_metadata_and_artwork_are_exposed(self) -> None:
        state = SimpleNamespace(
            state=SimpleNamespace(value="ONLINE_RUNNING"),
            source_type=SimpleNamespace(value="linear"),
            channel_id="bbc-one",
            channel_name="BBC One Northern Ireland HD",
            show_title="Breakfast",
            episode_title=None,
            app_name=None,
            image="https://images.example.test/breakfast.jpg",
            position=10_200,
            duration=12_600,
            start_time=1_796_112_000,
            end_time=1_796_124_600,
            last_position_update=1_796_122_200,
            speed=1,
            paused=False,
        )
        device = SimpleNamespace(
            device_id="box-1",
            device_friendly_name="Virgin TV",
            manufacturer="Arris",
            model="DCX960",
            platform_type="HORIZON",
            is_available=True,
            device_state=state,
        )
        channel = SimpleNamespace(id="bbc-one", channel_number="101")

        result = serialize_device(
            device,
            {"bbc-one": channel},
            datetime(2026, 12, 1, 8, 50, tzinfo=UTC),
        )

        assert result.artwork_url == state.image
        assert result.artwork_kind == "channel"
        assert result.position == 10_200
        assert result.duration == 12_600
        assert result.start_time == 1_796_112_000
        assert result.end_time == 1_796_124_600
        assert result.speed == 1

    def test_only_https_artwork_is_allowed(self) -> None:
        assert (
            safe_artwork_url("https://images.example.test/programme.jpg")
            == "https://images.example.test/programme.jpg"
        )
        assert safe_artwork_url("http://images.example.test/programme.jpg") is None
        assert safe_artwork_url("javascript:alert(1)") is None
        assert safe_artwork_url("https://[broken") is None

    def test_programme_artwork_takes_priority_over_the_channel_preview(self) -> None:
        state = SimpleNamespace(
            state=SimpleNamespace(value="ONLINE_RUNNING"),
            source_type=SimpleNamespace(value="linear"),
            channel_id=None,
            channel_name="BBC ONE NI HD",
            show_title="Morning Live",
            episode_title=None,
            app_name=None,
            image="https://images.example.test/channel.jpg",
            position=None,
            duration=None,
            start_time=None,
            end_time=None,
            last_position_update=None,
            speed=1,
            paused=False,
        )
        device = SimpleNamespace(
            device_id="box-1",
            device_friendly_name="Virgin TV",
            manufacturer="Arris",
            model="DCX960",
            platform_type="HORIZON",
            is_available=True,
            device_state=state,
        )

        result = serialize_device(
            device,
            {},
            None,
            "https://images.example.test/morning-live.jpg",
        )

        assert result.artwork_url == "https://images.example.test/morning-live.jpg"
        assert result.artwork_kind == "programme"


class TestIntentArtwork:
    def test_event_specific_artwork_is_requested(self) -> None:
        class ServiceConfig:
            def get_service_url(self, service: str) -> str:
                self.service = service
                return "https://images.example.test"

        class Auth:
            def __init__(self) -> None:
                self.config = ServiceConfig()
                self.requested: tuple[str, str] | None = None

            async def get_service_config(self) -> ServiceConfig:
                return self.config

            async def request(self, host: str, path: str) -> list[dict[str, Any]]:
                self.requested = (host, path)
                return [
                    {
                        "intents": [
                            {
                                "url": "https://images.example.test/morning-live.jpg",
                            }
                        ]
                    }
                ]

        auth = Auth()
        result = asyncio.run(get_intent_artwork_url(auth, "event-123"))

        assert result == "https://images.example.test/morning-live.jpg"
        assert auth.config.service == "imageService"
        assert auth.requested is not None
        assert auth.requested[0] == "https://images.example.test"
        assert "/intent?jsonBody=" in auth.requested[1]
        assert "event-123" in auth.requested[1]


class TestConnectionLifecycle:
    def test_cancelled_initialisation_closes_local_resources(
        self,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
    ) -> None:
        class Session:
            def __init__(self) -> None:
                self.closed = False

            async def close(self) -> None:
                self.closed = True

        class Api:
            def __init__(self) -> None:
                self.disconnected = False

            async def initialize(self) -> None:
                raise asyncio.CancelledError

            async def disconnect(self) -> None:
                self.disconnected = True

        session = Session()
        api = Api()
        monkeypatch.setattr(aiohttp, "ClientSession", lambda: session)
        monkeypatch.setattr(
            app_module, "LGHorizonAuth", lambda *_args, **_kwargs: object()
        )
        monkeypatch.setattr(app_module, "LGHorizonApi", lambda *_args, **_kwargs: api)
        controller = Controller(controller_settings(tmp_path))
        connection = controller._connect("token", CredentialSource.SEED)

        with pytest.raises(asyncio.CancelledError):
            asyncio.run(connection)

        assert api.disconnected
        assert session.closed

    def test_volume_token_is_preferred_and_reported(self, tmp_path: Path) -> None:
        controller = Controller(
            controller_settings(tmp_path, refresh_token="seed-token")
        )
        controller.token_store.save("rotated-token")
        controller.credential_source = CredentialSource.VOLUME

        assert controller._token_candidates() == [
            (CredentialSource.VOLUME, "rotated-token"),
            (CredentialSource.SEED, "seed-token"),
        ]
        assert controller.state().credential_source is CredentialSource.VOLUME


class TestProgrammeSchedule:
    def write_schedule(
        self,
        directory: str | Path,
        entries: list[dict[str, object]],
    ) -> Path:
        path = Path(directory) / "schedule.json"
        path.write_text(
            json.dumps(
                {
                    "timezone": "Europe/London",
                    "guide_refresh_minutes": 180,
                    "grace_minutes": 10,
                    "entries": entries,
                }
            ),
            encoding="utf-8",
        )
        return path

    def load_one_entry(self, directory: str | Path) -> ScheduleConfig:
        return load_schedule(
            self.write_schedule(
                directory,
                [
                    {
                        "id": "morning-live",
                        "programme": "Morning Live",
                        "channel_number": "101",
                        "days": ["mon", "tue", "wed", "thu", "fri"],
                    }
                ],
            )
        )

    def make_occurrence(
        self,
        config: ScheduleConfig,
        scheduled_for: datetime,
    ) -> ResolvedOccurrence:
        return ResolvedOccurrence(
            key="morning-live:event-1",
            entry=config.entries[0],
            scheduled_for=scheduled_for,
            event_id="event-1",
        )

    def test_guide_resolves_actual_start_time_for_exact_title(self) -> None:
        class Guide:
            def get_channel_events(self, channel_id: str) -> list[SimpleNamespace]:
                self.channel_id = channel_id
                return [
                    SimpleNamespace(
                        event_id="event-1",
                        title="  MORNING   live ",
                        start_time=datetime(
                            2026, 12, 21, 9, 45, tzinfo=UTC
                        ).timestamp(),
                        is_placeholder=False,
                    ),
                    SimpleNamespace(
                        event_id="event-2",
                        title="Morning Live Special",
                        start_time=datetime(
                            2026, 12, 21, 11, 0, tzinfo=UTC
                        ).timestamp(),
                        is_placeholder=False,
                    ),
                ]

        with tempfile.TemporaryDirectory() as directory:
            config = self.load_one_entry(directory)
            guide = Guide()
            channels = {"bbc-one": SimpleNamespace(id="bbc-one", channel_number="101")}

            result = resolve_guide_occurrences(config, [guide], channels)

            assert guide.channel_id == "bbc-one"
            assert len(result) == 1
            assert result[0].event_id == "event-1"
            assert result[0].scheduled_for.isoformat() == "2026-12-21T09:45:00+00:00"

    def test_due_occurrence_is_returned_once_inside_grace_period(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.load_one_entry(directory)
            scheduled_for = datetime(2026, 12, 21, 9, 30, tzinfo=UTC)
            occurrence = self.make_occurrence(config, scheduled_for)
            now = scheduled_for + timedelta(minutes=5)

            due = due_occurrences(config, [occurrence], now, set())

            assert len(due) == 1
            assert due[0].entry.channel_number == "101"
            assert due_occurrences(config, [occurrence], now, {due[0].key}) == []
            assert (
                due_occurrences(
                    config,
                    [occurrence],
                    scheduled_for + timedelta(minutes=10),
                    set(),
                )
                == []
            )

    def test_next_occurrence_uses_resolved_guide_events(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.load_one_entry(directory)
            first = self.make_occurrence(
                config,
                datetime(2026, 12, 21, 9, 45, tzinfo=UTC),
            )
            second = ResolvedOccurrence(
                key="morning-live:event-2",
                entry=config.entries[0],
                scheduled_for=datetime(2026, 12, 22, 9, 30, tzinfo=UTC),
                event_id="event-2",
            )

            result = next_occurrence(
                [first, second],
                "morning-live",
                datetime(2026, 12, 21, 10, 0, tzinfo=UTC),
            )

            assert result == second

    def test_invalid_guide_refresh_interval_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schedule.json"
            path.write_text(
                json.dumps({"guide_refresh_minutes": 5, "entries": []}),
                encoding="utf-8",
            )

            with pytest.raises(ValueError, match="greater than or equal to 15"):
                load_schedule(path)

    def test_invalid_schedule_fields_are_rejected(self) -> None:
        valid_entry = {
            "id": "morning-live",
            "programme": "Morning Live",
            "channel_number": "101",
        }
        invalid_cases = [
            ([], "Input should be an object"),
            ({"timezone": "Mars/Olympus", "entries": []}, "unknown schedule timezone"),
            ({"grace_minutes": 0, "entries": []}, "grace_minutes"),
            ({"entries": {}}, "Input should be a valid array"),
            ({"entries": ["bad"]}, "Input should be an object"),
            (
                {"entries": [{**valid_entry, "id": ""}]},
                "String should have at least 1 character",
            ),
            (
                {"entries": [valid_entry, valid_entry]},
                "duplicate schedule id",
            ),
            (
                {"entries": [{**valid_entry, "programme": ""}]},
                "String should have at least 1 character",
            ),
            (
                {"entries": [{**valid_entry, "channel_number": "BBC"}]},
                "String should match pattern",
            ),
            (
                {"entries": [{**valid_entry, "enabled": "yes"}]},
                "Input should be a valid boolean",
            ),
            (
                {"entries": [{**valid_entry, "days": []}]},
                "at least one day",
            ),
            (
                {"entries": [{**valid_entry, "days": ["funday"]}]},
                "Input should be 'mon'",
            ),
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schedule.json"
            for raw, message in invalid_cases:
                path.write_text(json.dumps(raw), encoding="utf-8")
                with pytest.raises(ValueError, match=message):
                    load_schedule(path)

    def test_guide_ignores_disabled_missing_placeholder_and_wrong_day_events(
        self,
    ) -> None:
        class Guide:
            def get_channel_events(self, _channel_id: str) -> list[SimpleNamespace]:
                return [
                    SimpleNamespace(
                        event_id="placeholder",
                        title="Morning Live",
                        start_time=datetime(
                            2026, 12, 21, 9, 30, tzinfo=UTC
                        ).timestamp(),
                        is_placeholder=True,
                    ),
                    SimpleNamespace(
                        event_id="missing-time",
                        title="Morning Live",
                        start_time=None,
                        is_placeholder=False,
                    ),
                    SimpleNamespace(
                        event_id="weekend",
                        title="Morning Live",
                        start_time=datetime(
                            2026, 12, 20, 9, 30, tzinfo=UTC
                        ).timestamp(),
                        is_placeholder=False,
                    ),
                ]

        with tempfile.TemporaryDirectory() as directory:
            config = self.load_one_entry(directory)
            channels = {"bbc-one": SimpleNamespace(id="bbc-one", channel_number="101")}

            assert resolve_guide_occurrences(config, [Guide()], channels) == []
            assert resolve_guide_occurrences(config, [Guide()], {}) == []

            disabled_path = self.write_schedule(
                directory,
                [
                    {
                        "id": "morning-live",
                        "programme": "Morning Live",
                        "channel_number": "101",
                        "enabled": False,
                    }
                ],
            )
            disabled = load_schedule(disabled_path)
            assert resolve_guide_occurrences(disabled, [Guide()], channels) == []

    def test_guide_falls_back_to_start_time_when_event_id_is_missing(self) -> None:
        start = datetime(2026, 12, 21, 9, 30, tzinfo=UTC)

        class Guide:
            def get_channel_events(self, _channel_id: str) -> list[SimpleNamespace]:
                event = SimpleNamespace(
                    event_id="",
                    title="Morning Live",
                    start_time=start.timestamp(),
                    is_placeholder=False,
                )
                return [event, event]

        with tempfile.TemporaryDirectory() as directory:
            config = self.load_one_entry(directory)
            channels = {"bbc-one": SimpleNamespace(id="bbc-one", channel_number="101")}

            result = resolve_guide_occurrences(config, [Guide()], channels)

            assert len(result) == 1
            assert result[0].event_id == str(int(start.timestamp()))
            assert result[0].key == f"bbc-one:{int(start.timestamp())}"
            assert next_occurrence(result, "other-programme", start) is None

    def test_overlapping_entries_share_one_broadcast_occurrence(self) -> None:
        class Guide:
            def get_channel_events(self, _channel_id: str) -> list[SimpleNamespace]:
                return [
                    SimpleNamespace(
                        event_id="event-1",
                        title="Morning Live",
                        start_time=datetime(
                            2026, 12, 21, 9, 30, tzinfo=UTC
                        ).timestamp(),
                        is_placeholder=False,
                    )
                ]

        with tempfile.TemporaryDirectory() as directory:
            config = load_schedule(
                self.write_schedule(
                    directory,
                    [
                        {
                            "id": "morning-live-primary",
                            "programme": "Morning Live",
                            "channel_number": "101",
                        },
                        {
                            "id": "morning-live-overlap",
                            "programme": "Morning Live",
                            "channel_number": "101",
                        },
                    ],
                )
            )
            channels = {"bbc-one": SimpleNamespace(id="bbc-one", channel_number="101")}

            result = resolve_guide_occurrences(config, [Guide()], channels)

            assert len(result) == 1
            assert result[0].key == "bbc-one:event-1"
            assert result[0].entry.id == "morning-live-primary"

    def test_guide_event_key_survives_start_time_change(self) -> None:
        class Guide:
            def __init__(self, start_time: datetime) -> None:
                self.start_time = start_time

            def get_channel_events(self, _channel_id: str) -> list[SimpleNamespace]:
                return [
                    SimpleNamespace(
                        event_id="stable-event-id",
                        title="Morning Live",
                        start_time=self.start_time.timestamp(),
                        is_placeholder=False,
                    )
                ]

        with tempfile.TemporaryDirectory() as directory:
            config = self.load_one_entry(directory)
            channels = {"bbc-one": SimpleNamespace(id="bbc-one", channel_number="101")}
            first = resolve_guide_occurrences(
                config,
                [Guide(datetime(2026, 12, 21, 9, 30, tzinfo=UTC))],
                channels,
            )[0]
            moved = resolve_guide_occurrences(
                config,
                [Guide(datetime(2026, 12, 21, 9, 45, tzinfo=UTC))],
                channels,
            )[0]

            assert first.key == "bbc-one:stable-event-id"
            assert moved.key == first.key

    def test_history_survives_restart_and_is_private(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state" / "schedule-state.json"
            history = ScheduleHistory(path)
            history.record(
                "morning-live:event-1",
                schedule_record(ScheduleStatus.CONFIRMED),
            )

            reloaded = ScheduleHistory(path)

            assert "morning-live:event-1" in reloaded
            assert reloaded.recent()[0].status is ScheduleStatus.CONFIRMED
            assert path.stat().st_mode & 0o777 == 0o600

    def test_interrupted_history_is_reported_as_unknown_after_restart(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schedule-state.json"
            path.write_text(
                json.dumps(
                    {
                        "records": {
                            "morning-live:event-1": {
                                "attempted_at": "2026-12-21T09:30:00+00:00",
                                "status": "checking",
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )

            history = ScheduleHistory(path)

            assert history.recent()[0].status is ScheduleStatus.INTERRUPTED_UNKNOWN
            persisted = ScheduleHistoryDocument.model_validate_json(
                path.read_text(encoding="utf-8")
            )
            assert (
                persisted.records["morning-live:event-1"].status
                is ScheduleStatus.INTERRUPTED_UNKNOWN
            )

    def test_display_history_limit_does_not_forget_completed_keys(
        self,
        tmp_path: Path,
    ) -> None:
        path = tmp_path / "schedule-state.json"
        history = ScheduleHistory(path)
        attempted_at = datetime(2026, 12, 21, 9, 30, tzinfo=UTC)
        for index in range(101):
            history.record(
                f"bbc-one:event-{index}",
                ScheduleRecord(
                    attempted_at=attempted_at + timedelta(seconds=index),
                    status=ScheduleStatus.CONFIRMED,
                ),
            )

        reloaded = ScheduleHistory(path)

        assert len(reloaded.recent(limit=200)) == 100
        assert len(reloaded.keys()) == 101
        assert "bbc-one:event-0" in reloaded
        persisted = ScheduleHistoryDocument.model_validate_json(
            path.read_text(encoding="utf-8")
        )
        assert len(persisted.completed_keys) == 101

    def test_corrupt_history_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schedule-state.json"
            path.write_text("not json", encoding="utf-8")

            with pytest.raises(ValueError, match="not valid JSON"):
                ScheduleHistory(path)

    def test_invalid_history_shapes_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schedule-state.json"
            for raw, message in [
                ([], "Input should be an object"),
                ({"records": []}, "Input should be an object"),
            ]:
                path.write_text(json.dumps(raw), encoding="utf-8")
                with pytest.raises(ValueError, match=message):
                    ScheduleHistory(path)

    def test_failed_history_replacement_removes_temporary_file(
        self,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
    ) -> None:
        def fail_replace(*_args: object) -> None:
            raise OSError("disk error")

        monkeypatch.setattr(os, "replace", fail_replace)
        history = ScheduleHistory(tmp_path / "schedule-state.json")

        with pytest.raises(OSError, match="disk error"):
            history.record(
                "morning-live:event-1",
                schedule_record(ScheduleStatus.CONFIRMED),
            )

        assert list(tmp_path.iterdir()) == []
        assert history.keys() == set()

    def test_history_parent_directory_is_synchronised(
        self,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
    ) -> None:
        calls = 0
        real_fsync = os.fsync

        def count_fsync(descriptor: int) -> None:
            nonlocal calls
            calls += 1
            real_fsync(descriptor)

        monkeypatch.setattr(os, "fsync", count_fsync)
        history = ScheduleHistory(tmp_path / "schedule-state.json")
        history.record(
            "morning-live:event-1",
            schedule_record(ScheduleStatus.CONFIRMED),
        )

        assert calls == 2

    def test_controller_refreshes_today_and_tomorrow_from_guide(self) -> None:
        class Auth:
            country_code = "gb"

            def __init__(self) -> None:
                self.paths: list[str] = []

            async def request(self, _host: str, path: str) -> dict[str, Any]:
                self.paths.append(path)
                return {
                    "entries": [
                        {
                            "channelId": "bbc-one",
                            "events": [
                                {
                                    "id": "event-1",
                                    "title": "Morning Live",
                                    "startTime": (
                                        datetime.now(UTC) + timedelta(hours=1)
                                    ).timestamp(),
                                }
                            ],
                        }
                    ]
                }

        class Api:
            def __init__(self) -> None:
                self.auth = Auth()
                self._profile_id = "profile-1"
                self._customer = SimpleNamespace(
                    get_profile_lang=lambda _profile_id: "en"
                )
                self._service_config = SimpleNamespace(
                    get_service_url=lambda _service: "https://epg.example.test"
                )

        with tempfile.TemporaryDirectory() as directory:
            schedule_path = self.write_schedule(
                directory,
                [
                    {
                        "id": "morning-live",
                        "programme": "Morning Live",
                        "channel_number": "101",
                    }
                ],
            )
            controller = Controller(
                controller_settings(Path(directory), schedule_file=schedule_path)
            )
            api = Api()
            controller.api = cast(Any, api)
            controller.channels = {
                "bbc-one": SimpleNamespace(id="bbc-one", channel_number="101")
            }

            asyncio.run(controller._refresh_guide())

            assert len(api.auth.paths) == 8
            first_date = api.auth.paths[0].split("/")[-1][:8]
            second_date = api.auth.paths[4].split("/")[-1][:8]
            assert datetime.strptime(second_date, "%Y%m%d").date() - datetime.strptime(
                first_date, "%Y%m%d"
            ).date() == timedelta(days=1)
            assert len(controller.guide_occurrences) == 1
            assert controller.guide_error is None

    def test_controller_keeps_cached_guide_when_refresh_fails(
        self,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        class Api:
            auth = SimpleNamespace(country_code="gb")
            _profile_id = "profile-1"
            _customer = SimpleNamespace(get_profile_lang=lambda _profile_id: "en")
            _service_config = SimpleNamespace(
                get_service_url=lambda _service: "https://epg.example.test"
            )

            async def failed_request(self, _host: str, _path: str) -> None:
                raise LGHorizonApiConnectionError("guide unavailable")

        with tempfile.TemporaryDirectory() as directory:
            config = self.load_one_entry(directory)
            controller = Controller(controller_settings(Path(directory)))
            cached = self.make_occurrence(config, datetime.now(UTC))
            controller.guide_occurrences = [cached]
            api = Api()
            cast(Any, api.auth).request = api.failed_request
            controller.api = cast(Any, api)

            with caplog.at_level(WARNING, logger="virgin_tv_remote"):
                asyncio.run(controller._refresh_guide())

            assert controller.guide_occurrences == [cached]
            assert controller.guide_error == "Virgin TV guide refresh failed"

    def test_scheduled_change_is_sent_once_and_confirmed(self) -> None:
        class Device(FakeDevice):
            def __init__(self) -> None:
                super().__init__()
                self.device_state = SimpleNamespace(
                    channel_id="old-channel",
                    source_type=SimpleNamespace(value="linear"),
                    state=SimpleNamespace(value="ONLINE_RUNNING"),
                )
                self.is_available = True

            async def set_channel_by_number(self, number: str) -> None:
                await super().set_channel_by_number(number)
                self.device_state.channel_id = "target-channel"

        with tempfile.TemporaryDirectory() as directory:
            schedule_path = self.write_schedule(
                directory,
                [
                    {
                        "id": "morning-live",
                        "programme": "Morning Live",
                        "channel_number": "101",
                        "days": ["mon"],
                    }
                ],
            )
            controller = Controller(
                controller_settings(Path(directory), schedule_file=schedule_path)
            )
            controller.channels = {
                "old-channel": SimpleNamespace(channel_number="102"),
                "target-channel": SimpleNamespace(channel_number="101"),
            }
            device = Device()
            occurrence = self.make_occurrence(
                controller.schedule,
                datetime(2026, 12, 21, 9, 30, tzinfo=UTC),
            )

            asyncio.run(controller._run_scheduled_change("box-1", device, occurrence))

            assert device.calls == [("set_channel", "101")]
            assert (
                controller.schedule_history.recent()[0].status
                is ScheduleStatus.CONFIRMED
            )

    def test_scheduled_change_leaves_replay_for_live_channel(self) -> None:
        class Device(FakeDevice):
            def __init__(self) -> None:
                super().__init__()
                self.device_state = SimpleNamespace(
                    channel_id="target-channel",
                    source_type=SimpleNamespace(value="replay"),
                    state=SimpleNamespace(value="ONLINE_RUNNING"),
                )
                self.is_available = True

            async def set_channel_by_number(self, number: str) -> None:
                await super().set_channel_by_number(number)
                self.device_state.source_type.value = "linear"

        with tempfile.TemporaryDirectory() as directory:
            config = self.load_one_entry(directory)
            controller = Controller(controller_settings(Path(directory)))
            controller.channels = {
                "target-channel": SimpleNamespace(channel_number="101")
            }
            device = Device()
            occurrence = self.make_occurrence(
                config,
                datetime(2026, 12, 21, 9, 30, tzinfo=UTC),
            )

            asyncio.run(controller._run_scheduled_change("box-1", device, occurrence))

            assert device.calls == [("set_channel", "101")]
            assert (
                controller.schedule_history.recent()[0].status
                is ScheduleStatus.CONFIRMED
            )

    def test_scheduled_change_does_not_wake_a_standby_box(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            schedule_path = self.write_schedule(
                directory,
                [
                    {
                        "id": "morning-live",
                        "programme": "Morning Live",
                        "channel_number": "101",
                        "days": ["mon"],
                    }
                ],
            )
            controller = Controller(
                controller_settings(Path(directory), schedule_file=schedule_path)
            )
            device = FakeDevice()
            device.device_state = SimpleNamespace(
                channel_id=None,
                state=SimpleNamespace(value="ONLINE_STANDBY"),
            )
            device.is_available = True
            occurrence = self.make_occurrence(
                controller.schedule,
                datetime(2026, 12, 21, 9, 30, tzinfo=UTC),
            )

            asyncio.run(controller._run_scheduled_change("box-1", device, occurrence))

            assert device.calls == []
            assert (
                controller.schedule_history.recent()[0].status
                is ScheduleStatus.SKIPPED_BOX_NOT_RUNNING
            )

    def test_scheduled_change_rechecks_standby_after_waiting_for_command(
        self,
    ) -> None:
        async def run_scenario(
            controller: Controller,
            device: FakeDevice,
            occurrence: ResolvedOccurrence,
        ) -> None:
            await controller._command_lock.acquire()
            task = asyncio.create_task(
                controller._run_scheduled_change("box-1", device, occurrence)
            )
            await asyncio.sleep(0)
            device.device_state.state.value = "ONLINE_STANDBY"
            controller._command_lock.release()
            await task

        with tempfile.TemporaryDirectory() as directory:
            schedule_path = self.write_schedule(
                directory,
                [
                    {
                        "id": "morning-live",
                        "programme": "Morning Live",
                        "channel_number": "101",
                        "days": ["mon"],
                    }
                ],
            )
            controller = Controller(
                controller_settings(Path(directory), schedule_file=schedule_path)
            )
            controller.channels = {"old-channel": SimpleNamespace(channel_number="102")}
            device = FakeDevice()
            device.device_state = SimpleNamespace(
                channel_id="old-channel",
                state=SimpleNamespace(value="ONLINE_RUNNING"),
            )
            device.is_available = True
            occurrence = self.make_occurrence(
                controller.schedule,
                datetime(2026, 12, 21, 9, 30, tzinfo=UTC),
            )

            asyncio.run(run_scenario(controller, device, occurrence))

            assert device.calls == []
            assert (
                controller.schedule_history.recent()[0].status
                is ScheduleStatus.SKIPPED_BOX_NOT_RUNNING
            )

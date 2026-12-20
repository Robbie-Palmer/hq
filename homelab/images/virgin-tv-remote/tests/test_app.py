from __future__ import annotations

import asyncio
import json
import os
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from app import (
    Controller,
    execute_command,
    get_intent_artwork_url,
    safe_artwork_url,
    serialize_device,
    tv_go_channel_url,
)
from schedule import (
    ResolvedOccurrence,
    ScheduleHistory,
    due_occurrences,
    load_schedule,
    next_occurrence,
    resolve_guide_occurrences,
)
from token_store import TokenStore


class FakeDevice:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str | None]] = []

    async def turn_on(self) -> None:
        self.calls.append(("turn_on", None))

    async def turn_off(self) -> None:
        self.calls.append(("turn_off", None))

    async def set_channel_by_number(self, number: str) -> None:
        self.calls.append(("set_channel", number))

    async def send_key_to_box(self, key: str) -> None:
        self.calls.append(("key", key))


class TokenStoreTest(unittest.TestCase):
    def test_round_trip_and_replacement(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state" / "refresh-token"
            store = TokenStore(path)
            self.assertIsNone(store.load())
            store.save("first")
            store.save("second")
            self.assertEqual(store.load(), "second")
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_empty_token_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            store = TokenStore(Path(directory) / "refresh-token")
            with self.assertRaises(ValueError):
                store.save("   ")

    def test_failed_replacement_removes_temporary_file(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "refresh-token"
            store = TokenStore(path)
            with (
                patch("token_store.os.replace", side_effect=OSError("disk error")),
                self.assertRaisesRegex(OSError, "disk error"),
            ):
                store.save("token")

            self.assertEqual(list(Path(directory).iterdir()), [])


class CommandTest(unittest.TestCase):
    def test_channel_number_is_validated(self) -> None:
        device = FakeDevice()
        asyncio.run(execute_command(device, "set_channel", {"channel_number": "101"}))
        self.assertEqual(device.calls, [("set_channel", "101")])
        with self.assertRaises(ValueError):
            asyncio.run(
                execute_command(device, "set_channel", {"channel_number": "BBC One"})
            )

    def test_keys_are_allowlisted(self) -> None:
        device = FakeDevice()
        asyncio.run(execute_command(device, "guide", {}))
        self.assertEqual(device.calls, [("key", "Guide")])
        with self.assertRaises(ValueError):
            asyncio.run(execute_command(device, "display_message", {}))


class TvGoLinkTest(unittest.TestCase):
    def test_channel_identifier_is_encoded(self) -> None:
        self.assertEqual(
            tv_go_channel_url("bbc/one hd"),
            "https://virgintvgo.virginmedia.com/en/details/channel/bbc%2Fone%20hd",
        )


class DeviceSerializationTest(unittest.TestCase):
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
            device, {"bbc-one": channel}, "2026-12-01T08:50:00+00:00"
        )

        self.assertEqual(result["artwork_url"], state.image)
        self.assertEqual(result["artwork_kind"], "channel")
        self.assertEqual(result["position"], 10_200)
        self.assertEqual(result["duration"], 12_600)
        self.assertEqual(result["start_time"], 1_796_112_000)
        self.assertEqual(result["end_time"], 1_796_124_600)
        self.assertEqual(result["speed"], 1)

    def test_only_https_artwork_is_allowed(self) -> None:
        self.assertEqual(
            safe_artwork_url("https://images.example.test/programme.jpg"),
            "https://images.example.test/programme.jpg",
        )
        self.assertIsNone(safe_artwork_url("http://images.example.test/programme.jpg"))
        self.assertIsNone(safe_artwork_url("javascript:alert(1)"))
        self.assertIsNone(safe_artwork_url("https://[broken"))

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

        self.assertEqual(
            result["artwork_url"],
            "https://images.example.test/morning-live.jpg",
        )
        self.assertEqual(result["artwork_kind"], "programme")


class IntentArtworkTest(unittest.TestCase):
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

            async def request(self, host: str, path: str):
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

        self.assertEqual(result, "https://images.example.test/morning-live.jpg")
        self.assertEqual(auth.config.service, "imageService")
        self.assertEqual(auth.requested[0], "https://images.example.test")
        self.assertIn("/intent?jsonBody=", auth.requested[1])
        self.assertIn("event-123", auth.requested[1])


class ProgrammeScheduleTest(unittest.TestCase):
    def write_schedule(self, directory: str, entries: list[dict]) -> Path:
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

    def load_one_entry(self, directory: str):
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

    def make_occurrence(self, config, scheduled_for: datetime) -> ResolvedOccurrence:
        return ResolvedOccurrence(
            key="morning-live:event-1",
            entry=config.entries[0],
            scheduled_for=scheduled_for,
            event_id="event-1",
        )

    def test_guide_resolves_actual_start_time_for_exact_title(self) -> None:
        class Guide:
            def get_channel_events(self, channel_id: str):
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

            self.assertEqual(guide.channel_id, "bbc-one")
            self.assertEqual(len(result), 1)
            self.assertEqual(result[0].event_id, "event-1")
            self.assertEqual(
                result[0].scheduled_for.isoformat(), "2026-12-21T09:45:00+00:00"
            )

    def test_due_occurrence_is_returned_once_inside_grace_period(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.load_one_entry(directory)
            scheduled_for = datetime(2026, 12, 21, 9, 30, tzinfo=UTC)
            occurrence = self.make_occurrence(config, scheduled_for)
            now = scheduled_for + timedelta(minutes=5)

            due = due_occurrences(config, [occurrence], now, set())

            self.assertEqual(len(due), 1)
            self.assertEqual(due[0].entry.channel_number, "101")
            self.assertEqual(
                due_occurrences(config, [occurrence], now, {due[0].key}),
                [],
            )
            self.assertEqual(
                due_occurrences(
                    config,
                    [occurrence],
                    scheduled_for + timedelta(minutes=10),
                    set(),
                ),
                [],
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

            self.assertEqual(result, second)

    def test_invalid_guide_refresh_interval_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schedule.json"
            path.write_text(
                json.dumps({"guide_refresh_minutes": 5, "entries": []}),
                encoding="utf-8",
            )

            with self.assertRaisesRegex(ValueError, "between 15 and 720"):
                load_schedule(path)

    def test_invalid_schedule_fields_are_rejected(self) -> None:
        valid_entry = {
            "id": "morning-live",
            "programme": "Morning Live",
            "channel_number": "101",
        }
        invalid_cases = [
            ([], "JSON object"),
            ({"timezone": "Mars/Olympus", "entries": []}, "unknown schedule timezone"),
            ({"grace_minutes": 0, "entries": []}, "grace_minutes"),
            ({"entries": {}}, "entries must be a list"),
            ({"entries": ["bad"]}, "entry must be a JSON object"),
            ({"entries": [{**valid_entry, "id": ""}]}, "needs an id"),
            (
                {"entries": [valid_entry, valid_entry]},
                "duplicate schedule id",
            ),
            (
                {"entries": [{**valid_entry, "programme": ""}]},
                "programme title",
            ),
            (
                {"entries": [{**valid_entry, "channel_number": "BBC"}]},
                "invalid channel number",
            ),
            (
                {"entries": [{**valid_entry, "enabled": "yes"}]},
                "enabled must be true or false",
            ),
            (
                {"entries": [{**valid_entry, "days": []}]},
                "at least one day",
            ),
            (
                {"entries": [{**valid_entry, "days": ["funday"]}]},
                "invalid day",
            ),
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schedule.json"
            for raw, message in invalid_cases:
                with self.subTest(message=message):
                    path.write_text(json.dumps(raw), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, message):
                        load_schedule(path)

    def test_guide_ignores_disabled_missing_placeholder_and_wrong_day_events(
        self,
    ) -> None:
        class Guide:
            def get_channel_events(self, _channel_id: str):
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

            self.assertEqual(resolve_guide_occurrences(config, [Guide()], channels), [])
            self.assertEqual(resolve_guide_occurrences(config, [Guide()], {}), [])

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
            self.assertEqual(
                resolve_guide_occurrences(disabled, [Guide()], channels),
                [],
            )

    def test_guide_falls_back_to_start_time_when_event_id_is_missing(self) -> None:
        start = datetime(2026, 12, 21, 9, 30, tzinfo=UTC)

        class Guide:
            def get_channel_events(self, _channel_id: str):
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

            self.assertEqual(len(result), 1)
            self.assertEqual(result[0].event_id, str(int(start.timestamp())))
            self.assertEqual(
                result[0].key,
                f"morning-live:{int(start.timestamp())}",
            )
            self.assertIsNone(next_occurrence(result, "other-programme", start))

    def test_guide_event_key_survives_start_time_change(self) -> None:
        class Guide:
            def __init__(self, start_time: datetime) -> None:
                self.start_time = start_time

            def get_channel_events(self, _channel_id: str):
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

            self.assertEqual(first.key, "morning-live:stable-event-id")
            self.assertEqual(moved.key, first.key)

    def test_history_survives_restart_and_is_private(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state" / "schedule-state.json"
            history = ScheduleHistory(path)
            history.record(
                "morning-live:event-1",
                {
                    "programme": "Morning Live",
                    "attempted_at": "2026-12-21T09:30:00+00:00",
                    "status": "confirmed",
                },
            )

            reloaded = ScheduleHistory(path)

            self.assertIn("morning-live:event-1", reloaded.keys())
            self.assertEqual(reloaded.recent()[0]["status"], "confirmed")
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_corrupt_history_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schedule-state.json"
            path.write_text("not json", encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "not valid JSON"):
                ScheduleHistory(path)

    def test_invalid_history_shapes_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schedule-state.json"
            for raw, message in [
                ([], "JSON object"),
                ({"records": []}, "records must be a JSON object"),
            ]:
                with self.subTest(message=message):
                    path.write_text(json.dumps(raw), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, message):
                        ScheduleHistory(path)

    def test_failed_history_replacement_removes_temporary_file(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schedule-state.json"
            history = ScheduleHistory(path)
            with (
                patch("schedule.os.replace", side_effect=OSError("disk error")),
                self.assertRaisesRegex(OSError, "disk error"),
            ):
                history.record(
                    "morning-live:event-1",
                    {
                        "attempted_at": "2026-12-21T09:30:00+00:00",
                        "status": "confirmed",
                    },
                )

            self.assertEqual(list(Path(directory).iterdir()), [])

    def test_controller_refreshes_today_and_tomorrow_from_guide(self) -> None:
        class Guide:
            def get_channel_events(self, channel_id: str):
                return [
                    SimpleNamespace(
                        event_id="event-1",
                        title="Morning Live",
                        start_time=(datetime.now(UTC) + timedelta(hours=1)).timestamp(),
                        is_placeholder=False,
                    )
                ]

        class Api:
            def __init__(self) -> None:
                self.dates = []

            async def get_epg(self, epg_date):
                self.dates.append(epg_date)
                return Guide()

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
            with patch.dict(
                os.environ,
                {
                    "VIRGIN_TV_SCHEDULE_FILE": str(schedule_path),
                    "VIRGIN_TV_SCHEDULE_STATE_FILE": str(
                        Path(directory) / "schedule-state.json"
                    ),
                },
            ):
                controller = Controller()
            controller.api = Api()
            controller.channels = {
                "bbc-one": SimpleNamespace(id="bbc-one", channel_number="101")
            }

            asyncio.run(controller._refresh_guide())

            self.assertEqual(len(controller.api.dates), 2)
            self.assertEqual(
                controller.api.dates[1] - controller.api.dates[0],
                timedelta(days=1),
            )
            self.assertEqual(len(controller.guide_occurrences), 1)
            self.assertIsNone(controller.guide_error)

    def test_controller_keeps_cached_guide_when_refresh_fails(self) -> None:
        class Api:
            async def get_epg(self, _epg_date):
                raise RuntimeError("guide unavailable")

        with tempfile.TemporaryDirectory() as directory:
            config = self.load_one_entry(directory)
            with patch.dict(
                os.environ,
                {
                    "VIRGIN_TV_SCHEDULE_FILE": str(Path(directory) / "schedule.json"),
                    "VIRGIN_TV_SCHEDULE_STATE_FILE": str(
                        Path(directory) / "schedule-state.json"
                    ),
                },
            ):
                controller = Controller()
            cached = self.make_occurrence(config, datetime.now(UTC))
            controller.guide_occurrences = [cached]
            controller.api = Api()

            with self.assertLogs("virgin_tv_remote", level="WARNING"):
                asyncio.run(controller._refresh_guide())

            self.assertEqual(controller.guide_occurrences, [cached])
            self.assertEqual(controller.guide_error, "Virgin TV guide refresh failed")

    def test_scheduled_change_is_sent_once_and_confirmed(self) -> None:
        class Device(FakeDevice):
            def __init__(self) -> None:
                super().__init__()
                self.device_state = SimpleNamespace(
                    channel_id="old-channel",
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
            history_path = Path(directory) / "schedule-state.json"
            with patch.dict(
                os.environ,
                {
                    "VIRGIN_TV_SCHEDULE_FILE": str(schedule_path),
                    "VIRGIN_TV_SCHEDULE_STATE_FILE": str(history_path),
                },
            ):
                controller = Controller()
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

            self.assertEqual(device.calls, [("set_channel", "101")])
            self.assertEqual(
                controller.schedule_history.recent()[0]["status"], "confirmed"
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
            with patch.dict(
                os.environ,
                {
                    "VIRGIN_TV_SCHEDULE_FILE": str(schedule_path),
                    "VIRGIN_TV_SCHEDULE_STATE_FILE": str(
                        Path(directory) / "schedule-state.json"
                    ),
                },
            ):
                controller = Controller()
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

            self.assertEqual(device.calls, [])
            self.assertEqual(
                controller.schedule_history.recent()[0]["status"],
                "skipped_box_not_running",
            )

    def test_scheduled_change_rechecks_standby_after_waiting_for_command(
        self,
    ) -> None:
        async def run_scenario(controller, device, occurrence) -> None:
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
            with patch.dict(
                os.environ,
                {
                    "VIRGIN_TV_SCHEDULE_FILE": str(schedule_path),
                    "VIRGIN_TV_SCHEDULE_STATE_FILE": str(
                        Path(directory) / "schedule-state.json"
                    ),
                },
            ):
                controller = Controller()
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

            self.assertEqual(device.calls, [])
            self.assertEqual(
                controller.schedule_history.recent()[0]["status"],
                "skipped_box_not_running",
            )


if __name__ == "__main__":
    unittest.main()

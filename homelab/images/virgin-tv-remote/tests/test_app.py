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
from schedule import ScheduleHistory, due_occurrences, load_schedule, next_occurrence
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


class CommandTest(unittest.TestCase):
    def test_channel_number_is_validated(self) -> None:
        device = FakeDevice()
        asyncio.run(execute_command(device, "set_channel", {"channel_number": "101"}))
        self.assertEqual(device.calls, [("set_channel", "101")])
        with self.assertRaises(ValueError):
            asyncio.run(execute_command(device, "set_channel", {"channel_number": "BBC One"}))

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

        result = serialize_device(device, {"bbc-one": channel}, "2026-12-01T08:50:00+00:00")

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
                    "grace_minutes": 10,
                    "entries": entries,
                }
            ),
            encoding="utf-8",
        )
        return path

    def test_due_occurrence_is_returned_once_inside_grace_period(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = self.write_schedule(
                directory,
                [
                    {
                        "id": "morning-live",
                        "programme": "Morning Live",
                        "channel_number": "101",
                        "days": ["mon", "tue", "wed", "thu", "fri"],
                        "time": "09:30",
                    }
                ],
            )
            config = load_schedule(path)
            now = datetime(2026, 12, 21, 9, 35, tzinfo=config.timezone)

            due = due_occurrences(config, now, set())

            self.assertEqual(len(due), 1)
            self.assertEqual(due[0].entry.channel_number, "101")
            self.assertEqual(due_occurrences(config, now, {due[0].key}), [])
            self.assertEqual(due_occurrences(config, now + timedelta(minutes=5), set()), [])

    def test_next_occurrence_respects_local_weekdays(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = self.write_schedule(
                directory,
                [
                    {
                        "id": "sunday-news",
                        "programme": "Sunday News",
                        "channel_number": "101",
                        "days": ["sun"],
                        "time": "18:00",
                    }
                ],
            )
            config = load_schedule(path)
            now = datetime(2026, 12, 20, 19, 0, tzinfo=UTC)

            result = next_occurrence(config.entries[0], now, config.timezone)

            self.assertEqual(result.isoformat(), "2026-12-27T18:00:00+00:00")

    def test_enabled_entries_cannot_share_a_slot(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = self.write_schedule(
                directory,
                [
                    {
                        "id": "first",
                        "programme": "First",
                        "channel_number": "101",
                        "days": ["mon"],
                        "time": "09:30",
                    },
                    {
                        "id": "second",
                        "programme": "Second",
                        "channel_number": "103",
                        "days": ["mon"],
                        "time": "09:30",
                    },
                ],
            )

            with self.assertRaisesRegex(ValueError, "conflicts"):
                load_schedule(path)

    def test_history_survives_restart_and_is_private(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state" / "schedule-state.json"
            history = ScheduleHistory(path)
            history.record(
                "morning-live:2026-12-21:09:30",
                {
                    "programme": "Morning Live",
                    "attempted_at": "2026-12-21T09:30:00+00:00",
                    "status": "confirmed",
                },
            )

            reloaded = ScheduleHistory(path)

            self.assertIn("morning-live:2026-12-21:09:30", reloaded.keys())
            self.assertEqual(reloaded.recent()[0]["status"], "confirmed")
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_corrupt_history_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "schedule-state.json"
            path.write_text("not json", encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "not valid JSON"):
                ScheduleHistory(path)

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
                        "time": "09:30",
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
            occurrence = due_occurrences(
                controller.schedule,
                datetime(2026, 12, 21, 9, 30, tzinfo=controller.schedule.timezone),
                set(),
            )[0]

            asyncio.run(
                controller._run_scheduled_change("box-1", device, occurrence)
            )

            self.assertEqual(device.calls, [("set_channel", "101")])
            self.assertEqual(controller.schedule_history.recent()[0]["status"], "confirmed")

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
                        "time": "09:30",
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
            occurrence = due_occurrences(
                controller.schedule,
                datetime(2026, 12, 21, 9, 30, tzinfo=controller.schedule.timezone),
                set(),
            )[0]

            asyncio.run(
                controller._run_scheduled_change("box-1", device, occurrence)
            )

            self.assertEqual(device.calls, [])
            self.assertEqual(
                controller.schedule_history.recent()[0]["status"],
                "skipped_box_not_running",
            )


if __name__ == "__main__":
    unittest.main()

from __future__ import annotations

import asyncio
import json
import logging
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

import aiohttp
from aiohttp import web
from lghorizon import (
    LGHorizonApi,
    LGHorizonApiConnectionError,
    LGHorizonApiUnauthorizedError,
    LGHorizonAuth,
    LGHorizonEpg,
    LGHorizonEpgEntry,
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

LOG = logging.getLogger("virgin_tv_remote")
APP_DIR = Path(__file__).parent
CONTROL_HEADER = "X-Virgin-TV-Control"
AUTH_REJECTED_ERROR = "Virgin Media rejected the refresh token"

KEY_ACTIONS = {
    "play_pause": "MediaPlayPause",
    "stop": "MediaStop",
    "rewind": "MediaRewind",
    "fast_forward": "MediaFastForward",
    "channel_up": "ChannelUp",
    "channel_down": "ChannelDown",
    "guide": "Guide",
    "info": "Info",
    "tv": "TV",
    "back": "Escape",
    "up": "ArrowUp",
    "down": "ArrowDown",
    "left": "ArrowLeft",
    "right": "ArrowRight",
    "enter": "Enter",
}


def utc_now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def channel_sort_key(channel: Any) -> tuple[int, str]:
    number = str(channel.channel_number)
    return (int(number) if number.isdigit() else 1_000_000, number)


def current_channel_number(device: Any, channels: dict[str, Any]) -> str | None:
    channel = channels.get(device.device_state.channel_id)
    return str(channel.channel_number) if channel else None


def is_live_channel(
    device: Any,
    channels: dict[str, Any],
    channel_number: str,
) -> bool:
    source_type = getattr(
        getattr(device.device_state, "source_type", None),
        "value",
        "",
    )
    return (
        str(source_type).lower() == "linear"
        and current_channel_number(device, channels) == channel_number
    )


async def get_complete_epg(api: Any, epg_date: Any) -> LGHorizonEpg:
    language = api._customer.get_profile_lang(api._profile_id)
    base_country_code = api.auth.country_code[:2]
    epg_base = api._service_config.get_service_url("epgPackager-lite")
    date_string = epg_date.strftime("%Y%m%d")
    channel_events: dict[str, list[Any]] = {}

    for segment in ("00", "06", "12", "18"):
        path = f"/{base_country_code}/{language}/events/segments/{date_string}{segment}0000"
        try:
            result = await api.auth.request(epg_base, path)
        except LGHorizonApiConnectionError as error:
            raise RuntimeError(
                f"EPG segment {date_string}{segment} is unavailable"
            ) from error
        for entry in result.get("entries", []):
            channel_id = entry.get("channelId", "")
            channel_events.setdefault(channel_id, []).extend(entry.get("events", []))

    return LGHorizonEpg(
        [
            LGHorizonEpgEntry({"channelId": channel_id, "events": events})
            for channel_id, events in channel_events.items()
        ]
    )


def tv_go_channel_url(channel_id: str) -> str:
    """Return the official TV Go details page for a channel."""
    encoded_id = quote(channel_id, safe="")
    return f"https://virgintvgo.virginmedia.com/en/details/channel/{encoded_id}"


def safe_artwork_url(value: Any) -> str | None:
    """Return only absolute HTTPS artwork URLs supplied by Virgin Media."""
    if not isinstance(value, str):
        return None
    candidate = value.strip()
    try:
        parsed = urlsplit(candidate)
    except ValueError:
        return None
    if parsed.scheme != "https" or not parsed.netloc:
        return None
    return candidate


async def get_intent_artwork_url(auth: Any, intent_id: str) -> str | None:
    """Return event-specific programme artwork from Virgin's image service."""
    service_config = await auth.get_service_config()
    service_url = service_config.get_service_url("imageService")
    request_body = [
        {
            "id": intent_id,
            "intents": ["detailedBackground", "posterTile"],
        }
    ]
    encoded_body = quote(json.dumps(request_body, separators=(",", ":")), safe="~")
    result = await auth.request(service_url, f"/intent?jsonBody={encoded_body}")
    if not isinstance(result, list) or not result or not isinstance(result[0], dict):
        return None
    intents = result[0].get("intents", [])
    if not isinstance(intents, list):
        return None
    for intent in intents:
        if isinstance(intent, dict):
            artwork_url = safe_artwork_url(intent.get("url"))
            if artwork_url:
                return artwork_url
    return None


def serialize_device(
    device: Any,
    channels: dict[str, Any],
    updated_at: str | None,
    programme_artwork_url: str | None = None,
) -> dict[str, Any]:
    state = device.device_state
    channel = channels.get(state.channel_id)
    channel_preview_url = safe_artwork_url(state.image)
    safe_programme_artwork_url = safe_artwork_url(programme_artwork_url)
    artwork_url = safe_programme_artwork_url or channel_preview_url
    artwork_kind = None
    if safe_programme_artwork_url:
        artwork_kind = "programme"
    elif channel_preview_url:
        artwork_kind = "channel"
    return {
        "id": device.device_id,
        "name": device.device_friendly_name,
        "manufacturer": device.manufacturer,
        "model": device.model,
        "platform_type": device.platform_type,
        "available": device.is_available,
        "state": state.state.value,
        "source_type": state.source_type.value,
        "channel_number": str(channel.channel_number) if channel else None,
        "channel_name": state.channel_name,
        "tv_go_url": tv_go_channel_url(channel.id) if channel else None,
        "programme": state.show_title,
        "episode": state.episode_title,
        "app": state.app_name,
        "artwork_url": artwork_url,
        "artwork_kind": artwork_kind,
        "position": state.position,
        "duration": state.duration,
        "start_time": state.start_time,
        "end_time": state.end_time,
        "last_position_update": state.last_position_update,
        "speed": state.speed,
        "paused": state.paused,
        "updated_at": updated_at,
    }


async def execute_command(device: Any, action: str, payload: dict[str, Any]) -> None:
    """Execute one deliberately limited remote-control command."""
    if action == "turn_on":
        await device.turn_on()
        return
    if action == "turn_off":
        await device.turn_off()
        return
    if action == "set_channel":
        number = str(payload.get("channel_number", "")).strip()
        if not number.isdigit() or not 1 <= len(number) <= 4:
            raise ValueError("channel_number must contain one to four digits")
        await device.set_channel_by_number(number)
        return
    key = KEY_ACTIONS.get(action)
    if key is None:
        raise ValueError("unsupported command")
    await device.send_key_to_box(key)


class Controller:
    def __init__(self) -> None:
        self.seed_token = os.environ.get("VIRGIN_TV_REFRESH_TOKEN", "").strip()
        self.token_store = TokenStore(
            os.environ.get("VIRGIN_TV_TOKEN_FILE", "/data/refresh-token")
        )
        self.schedule = load_schedule(
            os.environ.get("VIRGIN_TV_SCHEDULE_FILE", str(APP_DIR / "schedule.json"))
        )
        self.schedule_history = ScheduleHistory(
            os.environ.get("VIRGIN_TV_SCHEDULE_STATE_FILE", "/data/schedule-state.json")
        )
        self.session: aiohttp.ClientSession | None = None
        self.api: LGHorizonApi | None = None
        self.devices: dict[str, Any] = {}
        self.channels: dict[str, Any] = {}
        self.updated_at: dict[str, str] = {}
        self.programme_artwork: dict[str, tuple[str, str | None]] = {}
        self.guide_occurrences: list[ResolvedOccurrence] = []
        self.guide_updated_at: datetime | None = None
        self.guide_last_attempt_at: datetime | None = None
        self.guide_error: str | None = None
        self.last_commands: dict[str, dict[str, str]] = {}
        self.connected = False
        self.auth_failed = False
        self.last_error: str | None = None
        self.credential_source: str | None = None
        self._auth_failure_event = asyncio.Event()
        self._manager_task: asyncio.Task[None] | None = None
        self._scheduler_task: asyncio.Task[None] | None = None
        self._command_lock = asyncio.Lock()

    def start(self) -> None:
        if not self.seed_token and not self.token_store.load():
            raise RuntimeError("VIRGIN_TV_REFRESH_TOKEN is required")
        self._manager_task = asyncio.create_task(
            self._connection_manager(), name="virgin-tv-connection"
        )
        self._scheduler_task = asyncio.create_task(
            self._schedule_manager(), name="virgin-tv-scheduler"
        )

    async def stop(self) -> None:
        tasks = [task for task in (self._manager_task, self._scheduler_task) if task]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._manager_task = None
        self._scheduler_task = None
        await self._disconnect()

    def state(self) -> dict[str, Any]:
        devices = []
        for device_id, device in self.devices.items():
            cached_artwork = self.programme_artwork.get(device_id)
            programme_artwork_url = (
                cached_artwork[1]
                if cached_artwork and cached_artwork[0] == device.device_state.id
                else None
            )
            devices.append(
                serialize_device(
                    device,
                    self.channels,
                    self.updated_at.get(device_id),
                    programme_artwork_url,
                )
            )
        channels = [
            {
                "number": str(channel.channel_number),
                "name": channel.title,
                "radio": channel.is_radio,
            }
            for channel in sorted(self.channels.values(), key=channel_sort_key)
            if not channel.is_radio
        ]
        return {
            "connected": self.connected,
            "auth_failed": self.auth_failed,
            "error": self.last_error,
            "devices": devices,
            "channels": channels,
            "last_commands": self.last_commands,
            "credential_source": self.credential_source,
            "schedule": self._schedule_state(),
        }

    def _schedule_state(self) -> dict[str, Any]:
        now = datetime.now(UTC)
        entries = []
        for entry in self.schedule.entries:
            next_run = next_occurrence(self.guide_occurrences, entry.id, now)
            serialized = entry.as_dict()
            serialized["next_run"] = (
                next_run.scheduled_for.isoformat() if next_run else None
            )
            entries.append(serialized)
        return {
            "timezone": self.schedule.timezone_name,
            "guide_refresh_minutes": self.schedule.guide_refresh_minutes,
            "guide_updated_at": (
                self.guide_updated_at.isoformat() if self.guide_updated_at else None
            ),
            "guide_error": self.guide_error,
            "grace_minutes": self.schedule.grace_minutes,
            "entries": entries,
            "recent": self.schedule_history.recent(),
        }

    async def command(
        self, device_id: str, action: str, payload: dict[str, Any]
    ) -> None:
        if not self.connected:
            raise RuntimeError("Virgin TV is not connected")
        device = self.devices.get(device_id)
        if device is None:
            raise LookupError("device not found")
        async with self._command_lock:
            await execute_command(device, action, payload)
            self.last_commands[device_id] = {"action": action, "accepted_at": utc_now()}

    def _token_candidates(self) -> list[tuple[str, str]]:
        candidates: list[tuple[str, str]] = []
        seen: set[str] = set()
        for source, token in (
            ("volume", self.token_store.load()),
            ("seed", self.seed_token),
        ):
            if token and token not in seen:
                candidates.append((source, token))
                seen.add(token)
        return candidates

    def _token_refreshed(self, token: str) -> None:
        self.token_store.save(token)
        LOG.info("Persisted a rotated refresh token")

    def _authentication_failed(self) -> None:
        self.auth_failed = True
        self.last_error = AUTH_REJECTED_ERROR
        self._auth_failure_event.set()
        LOG.error(AUTH_REJECTED_ERROR)

    async def _device_changed(self, device_id: str) -> None:
        self.updated_at[device_id] = utc_now()
        await self._refresh_programme_artwork(device_id)

    async def _refresh_programme_artwork(self, device_id: str) -> None:
        device = self.devices.get(device_id)
        if device is None or self.api is None:
            return
        intent_id = device.device_state.id
        if not intent_id:
            self.programme_artwork.pop(device_id, None)
            return
        cached = self.programme_artwork.get(device_id)
        if cached and cached[0] == intent_id:
            return

        self.programme_artwork[device_id] = (intent_id, None)
        try:
            artwork_url = await get_intent_artwork_url(self.api.auth, intent_id)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001
            if self.programme_artwork.get(device_id, (None,))[0] == intent_id:
                self.programme_artwork.pop(device_id, None)
            LOG.warning(
                "Programme artwork lookup failed for %s: %s",
                device_id,
                type(error).__name__,
            )
            return
        if device.device_state.id == intent_id:
            self.programme_artwork[device_id] = (intent_id, artwork_url)

    async def _connect(self, refresh_token: str, credential_source: str) -> None:
        session = aiohttp.ClientSession()
        auth = LGHorizonAuth(
            session,
            "gb",
            refresh_token=refresh_token,
            token_refresh_callback=self._token_refreshed,
            auth_failure_callback=self._authentication_failed,
        )
        api = LGHorizonApi(auth, profile_id=None)
        try:
            await api.initialize()
            devices = await api.get_devices()
            channels = await api.get_profile_channels()
            for device in devices.values():
                await device.set_callback(self._device_changed)
        except asyncio.CancelledError:
            try:
                await api.disconnect()
            except Exception as error:  # noqa: BLE001
                LOG.warning(
                    "Cancelled connection cleanup failed: %s", type(error).__name__
                )
            finally:
                await session.close()
            raise
        except Exception:
            try:
                await api.disconnect()
            finally:
                await session.close()
            raise

        self.session = session
        self.api = api
        self.devices = devices
        self.channels = channels
        self.credential_source = credential_source
        self.updated_at = {device_id: utc_now() for device_id in devices}
        await asyncio.gather(
            *(self._refresh_programme_artwork(device_id) for device_id in devices)
        )
        self.connected = True
        self.auth_failed = False
        self.last_error = None
        LOG.info("Connected to %d Virgin TV device(s)", len(devices))

    async def _disconnect(self) -> None:
        self.connected = False
        if self.api:
            await self.api.disconnect()
        if self.session:
            await self.session.close()
        self.api = None
        self.session = None
        self.devices = {}
        self.channels = {}
        self.programme_artwork = {}
        self.guide_occurrences = []
        self.guide_updated_at = None
        self.guide_last_attempt_at = None
        self.guide_error = None
        self.credential_source = None

    async def _connection_manager(self) -> None:
        delay = 5
        while True:
            self._auth_failure_event.clear()
            connected = False
            for credential_source, token in self._token_candidates():
                try:
                    await self._connect(token, credential_source)
                    connected = True
                    delay = 5
                    break
                except LGHorizonApiUnauthorizedError:
                    self.auth_failed = True
                    self.last_error = AUTH_REJECTED_ERROR
                    LOG.error("Virgin Media rejected a refresh-token candidate")
                except asyncio.CancelledError:
                    raise
                except Exception as error:  # noqa: BLE001
                    self.last_error = "Connection failed; retrying"
                    LOG.warning("Virgin TV connection failed: %s", type(error).__name__)

            if connected:
                await self._auth_failure_event.wait()
                await self._disconnect()
            else:
                await asyncio.sleep(delay)
                delay = min(delay * 2, 300)

    async def _schedule_manager(self) -> None:
        while True:
            try:
                if self._guide_refresh_due():
                    await self._refresh_guide()
                await self._run_due_schedules()
            except asyncio.CancelledError:
                raise
            except Exception:
                LOG.exception("Programme scheduler failed")
            await asyncio.sleep(15)

    def _guide_refresh_due(self) -> bool:
        if not self.schedule.entries or not self.connected or self.api is None:
            return False
        if self.guide_last_attempt_at is None:
            return True
        retry_minutes = 5 if self.guide_error else self.schedule.guide_refresh_minutes
        return datetime.now(UTC) - self.guide_last_attempt_at >= timedelta(
            minutes=retry_minutes
        )

    async def _refresh_guide(self) -> None:
        if self.api is None:
            return
        now = datetime.now(UTC)
        self.guide_last_attempt_at = now
        local_date = now.astimezone(self.schedule.timezone).date()
        try:
            guides = await asyncio.gather(
                get_complete_epg(self.api, local_date),
                get_complete_epg(self.api, local_date + timedelta(days=1)),
            )
            self.guide_occurrences = resolve_guide_occurrences(
                self.schedule,
                guides,
                self.channels,
            )
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001
            self.guide_error = "Virgin TV guide refresh failed"
            LOG.warning("TV guide refresh failed: %s", type(error).__name__)
            return
        self.guide_updated_at = now
        self.guide_error = None
        LOG.info(
            "Resolved %d scheduled programme occurrence(s) from the TV guide",
            len(self.guide_occurrences),
        )

    async def _run_due_schedules(self) -> None:
        due = due_occurrences(
            self.schedule,
            self.guide_occurrences,
            datetime.now(UTC),
            self.schedule_history.keys(),
        )
        if not due or not self.connected or not self.devices:
            return
        device_id = min(self.devices)
        device = self.devices[device_id]
        for occurrence in due:
            await self._run_scheduled_change(device_id, device, occurrence)

    async def _run_scheduled_change(
        self,
        device_id: str,
        device: Any,
        occurrence: ResolvedOccurrence,
    ) -> None:
        attempted_at = utc_now()
        record = {
            "id": occurrence.entry.id,
            "programme": occurrence.entry.programme,
            "channel_number": occurrence.entry.channel_number,
            "scheduled_for": occurrence.scheduled_for.isoformat(),
            "attempted_at": attempted_at,
            "status": "checking",
        }
        self.schedule_history.record(occurrence.key, record)

        try:
            async with self._command_lock:
                state = device.device_state.state.value
                if not device.is_available or state != "ONLINE_RUNNING":
                    record["status"] = "skipped_box_not_running"
                    self.schedule_history.record(occurrence.key, record)
                    LOG.info(
                        "Skipped scheduled programme %s because the box was not running",
                        occurrence.entry.id,
                    )
                    return
                if is_live_channel(
                    device,
                    self.channels,
                    occurrence.entry.channel_number,
                ):
                    record["status"] = "already_on_channel"
                    self.schedule_history.record(occurrence.key, record)
                    return
                await execute_command(
                    device,
                    "set_channel",
                    {"channel_number": occurrence.entry.channel_number},
                )
                self.last_commands[device_id] = {
                    "action": "scheduled_set_channel",
                    "accepted_at": attempted_at,
                }
            record["status"] = "accepted"
            self.schedule_history.record(occurrence.key, record)
            confirmed = await self._wait_for_channel(
                device,
                occurrence.entry.channel_number,
            )
            record["status"] = "confirmed" if confirmed else "accepted_unconfirmed"
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001
            record["status"] = "failed"
            record["error"] = type(error).__name__
        self.schedule_history.record(occurrence.key, record)
        LOG.info(
            "Scheduled programme %s finished with status %s",
            occurrence.entry.id,
            record["status"],
        )

    async def _wait_for_channel(self, device: Any, channel_number: str) -> bool:
        deadline = asyncio.get_running_loop().time() + 20
        while asyncio.get_running_loop().time() < deadline:
            if is_live_channel(device, self.channels, channel_number):
                return True
            await asyncio.sleep(1)
        return False


@web.middleware
async def security_headers(request: web.Request, handler: Any) -> web.StreamResponse:
    response = await handler(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; connect-src 'self'; img-src 'self' data: https:; "
        "script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'"
    )
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    return response


async def index(_: web.Request) -> web.FileResponse:  # NOSONAR aiohttp awaits handlers.
    return web.FileResponse(APP_DIR / "index.html")


async def state(  # NOSONAR aiohttp awaits handlers.
    request: web.Request,
) -> web.Response:
    controller: Controller = request.app["controller"]
    return web.json_response(controller.state())


async def health(_: web.Request) -> web.Response:  # NOSONAR aiohttp awaits handlers.
    return web.json_response({"status": "ok"})


async def ready(  # NOSONAR aiohttp awaits handlers.
    request: web.Request,
) -> web.Response:
    controller: Controller = request.app["controller"]
    status = 200 if controller.connected and controller.devices else 503
    return web.json_response({"ready": status == 200}, status=status)


async def command(request: web.Request) -> web.Response:
    if request.headers.get(CONTROL_HEADER) != "1":
        return web.json_response({"error": "missing control header"}, status=403)
    try:
        payload = await request.json()
    except (ValueError, TypeError):
        return web.json_response({"error": "invalid JSON body"}, status=400)
    if not isinstance(payload, dict):
        return web.json_response({"error": "JSON body must be an object"}, status=400)

    action = payload.get("action")
    if not isinstance(action, str):
        return web.json_response({"error": "action is required"}, status=400)
    controller: Controller = request.app["controller"]
    try:
        await controller.command(request.match_info["device_id"], action, payload)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)
    except LookupError as error:
        return web.json_response({"error": str(error)}, status=404)
    except RuntimeError as error:
        return web.json_response({"error": str(error)}, status=503)
    except Exception as error:  # noqa: BLE001
        LOG.warning("Command %s failed: %s", action, type(error).__name__)
        return web.json_response(
            {"error": "Virgin Media did not accept the command"}, status=502
        )
    return web.json_response({"accepted": True, "accepted_at": utc_now()})


async def on_startup(app: web.Application) -> None:
    app["controller"].start()


async def on_cleanup(app: web.Application) -> None:
    await app["controller"].stop()


def create_app(controller: Controller | None = None) -> web.Application:
    application = web.Application(
        client_max_size=8 * 1024, middlewares=[security_headers]
    )
    application["controller"] = controller or Controller()
    application.router.add_get("/", index)
    application.router.add_get(
        "/app.js", lambda _: web.FileResponse(APP_DIR / "app.js")
    )
    application.router.add_get(
        "/style.css", lambda _: web.FileResponse(APP_DIR / "style.css")
    )
    application.router.add_get("/api/state", state)
    application.router.add_post("/api/devices/{device_id}/commands", command)
    application.router.add_get("/healthz", health)
    application.router.add_get("/readyz", ready)
    application.on_startup.append(on_startup)
    application.on_cleanup.append(on_cleanup)
    return application


if __name__ == "__main__":
    logging.basicConfig(
        level=os.environ.get("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    web.run_app(create_app(), host="0.0.0.0", port=8080, access_log=LOG)

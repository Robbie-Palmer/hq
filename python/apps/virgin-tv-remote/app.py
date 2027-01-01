from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from typing import Any, Final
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
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    TypeAdapter,
    ValidationError,
    model_validator,
)
from schedule import (
    DayName,
    ResolvedOccurrence,
    ScheduleHistory,
    ScheduleRecord,
    ScheduleStatus,
    due_occurrences,
    load_schedule,
    next_occurrence,
    resolve_guide_occurrences,
)
from settings import APP_DIR, Settings
from token_store import TokenStore

LOG = logging.getLogger("virgin_tv_remote")
CONTROL_HEADER: Final = "X-Virgin-TV-Control"
AUTH_REJECTED_ERROR: Final = "Virgin Media rejected the refresh token"
MAX_REQUEST_BYTES: Final = 8 * 1024
SERVER_PORT: Final = 8080
CONNECTION_RETRY_INITIAL_SECONDS: Final = 5
CONNECTION_RETRY_MAX_SECONDS: Final = 300
SCHEDULER_POLL_SECONDS: Final = 15
GUIDE_FAILURE_RETRY_MINUTES: Final = 5
CHANNEL_CONFIRM_TIMEOUT_SECONDS: Final = 20
CHANNEL_CONFIRM_POLL_SECONDS: Final = 1


class RemoteAction(StrEnum):
    BACK = "back"
    CHANNEL_DOWN = "channel_down"
    CHANNEL_UP = "channel_up"
    DOWN = "down"
    ENTER = "enter"
    FAST_FORWARD = "fast_forward"
    GUIDE = "guide"
    INFO = "info"
    LEFT = "left"
    PLAY_PAUSE = "play_pause"
    REWIND = "rewind"
    RIGHT = "right"
    SET_CHANNEL = "set_channel"
    STOP = "stop"
    TURN_OFF = "turn_off"
    TURN_ON = "turn_on"
    TV = "tv"
    UP = "up"


class CredentialSource(StrEnum):
    SEED = "seed"
    VOLUME = "volume"


KEY_ACTIONS: Final = {
    RemoteAction.PLAY_PAUSE: "MediaPlayPause",
    RemoteAction.STOP: "MediaStop",
    RemoteAction.REWIND: "MediaRewind",
    RemoteAction.FAST_FORWARD: "MediaFastForward",
    RemoteAction.CHANNEL_UP: "ChannelUp",
    RemoteAction.CHANNEL_DOWN: "ChannelDown",
    RemoteAction.GUIDE: "Guide",
    RemoteAction.INFO: "Info",
    RemoteAction.TV: "TV",
    RemoteAction.BACK: "Escape",
    RemoteAction.UP: "ArrowUp",
    RemoteAction.DOWN: "ArrowDown",
    RemoteAction.LEFT: "ArrowLeft",
    RemoteAction.RIGHT: "ArrowRight",
    RemoteAction.ENTER: "Enter",
}


class CommandPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: RemoteAction
    channel_number: str | None = Field(default=None, pattern=r"^\d{1,4}$")

    @model_validator(mode="after")
    def require_channel_number(self) -> CommandPayload:
        if self.action is RemoteAction.SET_CHANNEL and self.channel_number is None:
            raise ValueError("channel_number is required for set_channel")
        if (
            self.action is not RemoteAction.SET_CHANNEL
            and self.channel_number is not None
        ):
            raise ValueError("channel_number is only valid for set_channel")
        return self


class ArtworkRequest(BaseModel):
    id: str
    intents: tuple[str, ...]


class ArtworkIntent(BaseModel):
    url: str | None = None


class ArtworkResult(BaseModel):
    intents: list[ArtworkIntent] = Field(default_factory=list)


ARTWORK_REQUEST_ADAPTER: Final = TypeAdapter(list[ArtworkRequest])
ARTWORK_RESULT_ADAPTER: Final = TypeAdapter(list[ArtworkResult])


class DeviceView(BaseModel):
    id: str
    name: str
    manufacturer: str | None
    model: str | None
    platform_type: str | None
    available: bool
    state: str
    source_type: str
    channel_number: str | None
    channel_name: str | None
    tv_go_url: str | None
    programme: str | None
    episode: str | None
    app: str | None
    artwork_url: str | None
    artwork_kind: str | None
    position: JsonValue = None
    duration: JsonValue = None
    start_time: JsonValue = None
    end_time: JsonValue = None
    last_position_update: JsonValue = None
    speed: JsonValue = None
    paused: bool | None
    updated_at: datetime | None


class ChannelView(BaseModel):
    number: str
    name: str
    radio: bool


class LastCommand(BaseModel):
    action: str
    accepted_at: datetime


class ScheduleEntryView(BaseModel):
    id: str
    programme: str
    channel_number: str
    days: tuple[DayName, ...]
    enabled: bool
    next_run: datetime | None


class ScheduleView(BaseModel):
    timezone: str
    guide_refresh_minutes: int
    guide_updated_at: datetime | None
    guide_error: str | None
    grace_minutes: int
    entries: list[ScheduleEntryView]
    recent: list[ScheduleRecord]


class ControllerView(BaseModel):
    connected: bool
    auth_failed: bool
    error: str | None
    devices: list[DeviceView]
    channels: list[ChannelView]
    last_commands: dict[str, LastCommand]
    credential_source: CredentialSource | None
    schedule: ScheduleView


class ErrorResponse(BaseModel):
    error: str


class HealthResponse(BaseModel):
    status: str = "ok"


class ReadyResponse(BaseModel):
    ready: bool


class CommandAcceptedResponse(BaseModel):
    accepted: bool = True
    accepted_at: datetime


def json_response(model: BaseModel, *, status: int = 200) -> web.Response:
    return web.Response(
        text=model.model_dump_json(by_alias=True, exclude_none=True),
        status=status,
        content_type="application/json",
    )


def utc_now() -> datetime:
    return datetime.now(UTC).replace(microsecond=0)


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
        ArtworkRequest(
            id=intent_id,
            intents=("detailedBackground", "posterTile"),
        )
    ]
    encoded_body = quote(
        ARTWORK_REQUEST_ADAPTER.dump_json(request_body).decode(),
        safe="~",
    )
    raw_result = await auth.request(service_url, f"/intent?jsonBody={encoded_body}")
    try:
        result = ARTWORK_RESULT_ADAPTER.validate_python(raw_result)
    except ValidationError:
        return None
    if not result:
        return None
    for intent in result[0].intents:
        artwork_url = safe_artwork_url(intent.url)
        if artwork_url:
            return artwork_url
    return None


def serialize_device(
    device: Any,
    channels: dict[str, Any],
    updated_at: datetime | None,
    programme_artwork_url: str | None = None,
) -> DeviceView:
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
    return DeviceView(
        id=device.device_id,
        name=device.device_friendly_name,
        manufacturer=device.manufacturer,
        model=device.model,
        platform_type=device.platform_type,
        available=device.is_available,
        state=state.state.value,
        source_type=state.source_type.value,
        channel_number=str(channel.channel_number) if channel else None,
        channel_name=state.channel_name,
        tv_go_url=tv_go_channel_url(channel.id) if channel else None,
        programme=state.show_title,
        episode=state.episode_title,
        app=state.app_name,
        artwork_url=artwork_url,
        artwork_kind=artwork_kind,
        position=state.position,
        duration=state.duration,
        start_time=state.start_time,
        end_time=state.end_time,
        last_position_update=state.last_position_update,
        speed=state.speed,
        paused=state.paused,
        updated_at=updated_at,
    )


async def execute_command(device: Any, payload: CommandPayload) -> None:
    """Execute one deliberately limited remote-control command."""
    if payload.action is RemoteAction.TURN_ON:
        await device.turn_on()
        return
    if payload.action is RemoteAction.TURN_OFF:
        await device.turn_off()
        return
    if payload.action is RemoteAction.SET_CHANNEL:
        if payload.channel_number is None:
            raise ValueError("channel_number is required for set_channel")
        await device.set_channel_by_number(payload.channel_number)
        return
    key = KEY_ACTIONS.get(payload.action)
    if key is None:
        raise ValueError("unsupported command")
    await device.send_key_to_box(key)


class Controller:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or Settings()
        self.seed_token = self.settings.refresh_token.get_secret_value()
        self.token_store = TokenStore(self.settings.token_file)
        self.schedule = load_schedule(self.settings.schedule_file)
        self.schedule_history = ScheduleHistory(self.settings.schedule_state_file)
        self.session: aiohttp.ClientSession | None = None
        self.api: LGHorizonApi | None = None
        self.devices: dict[str, Any] = {}
        self.channels: dict[str, Any] = {}
        self.updated_at: dict[str, datetime] = {}
        self.programme_artwork: dict[str, tuple[str, str | None]] = {}
        self.guide_occurrences: list[ResolvedOccurrence] = []
        self.guide_updated_at: datetime | None = None
        self.guide_last_attempt_at: datetime | None = None
        self.guide_error: str | None = None
        self.last_commands: dict[str, LastCommand] = {}
        self.connected = False
        self.auth_failed = False
        self.last_error: str | None = None
        self.credential_source: CredentialSource | None = None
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

    def state(self) -> ControllerView:
        devices: list[DeviceView] = []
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
            ChannelView(
                number=str(channel.channel_number),
                name=channel.title,
                radio=channel.is_radio,
            )
            for channel in sorted(self.channels.values(), key=channel_sort_key)
            if not channel.is_radio
        ]
        return ControllerView(
            connected=self.connected,
            auth_failed=self.auth_failed,
            error=self.last_error,
            devices=devices,
            channels=channels,
            last_commands=self.last_commands,
            credential_source=self.credential_source,
            schedule=self._schedule_state(),
        )

    def _schedule_state(self) -> ScheduleView:
        now = datetime.now(UTC)
        entries: list[ScheduleEntryView] = []
        for entry in self.schedule.entries:
            next_run = next_occurrence(self.guide_occurrences, entry.id, now)
            entries.append(
                ScheduleEntryView(
                    id=entry.id,
                    programme=entry.programme,
                    channel_number=entry.channel_number,
                    days=entry.days,
                    enabled=entry.enabled,
                    next_run=next_run.scheduled_for if next_run else None,
                )
            )
        return ScheduleView(
            timezone=self.schedule.timezone_name,
            guide_refresh_minutes=self.schedule.guide_refresh_minutes,
            guide_updated_at=self.guide_updated_at,
            guide_error=self.guide_error,
            grace_minutes=self.schedule.grace_minutes,
            entries=entries,
            recent=self.schedule_history.recent(),
        )

    async def command(self, device_id: str, payload: CommandPayload) -> None:
        if not self.connected:
            raise RuntimeError("Virgin TV is not connected")
        device = self.devices.get(device_id)
        if device is None:
            raise LookupError("device not found")
        async with self._command_lock:
            await execute_command(device, payload)
            self.last_commands[device_id] = LastCommand(
                action=payload.action,
                accepted_at=utc_now(),
            )

    def _token_candidates(self) -> list[tuple[CredentialSource, str]]:
        candidates: list[tuple[CredentialSource, str]] = []
        seen: set[str] = set()
        for source, token in (
            (CredentialSource.VOLUME, self.token_store.load()),
            (CredentialSource.SEED, self.seed_token),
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

    async def _connect(
        self,
        refresh_token: str,
        credential_source: CredentialSource,
    ) -> None:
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
        delay = CONNECTION_RETRY_INITIAL_SECONDS
        while True:
            self._auth_failure_event.clear()
            connected = False
            for credential_source, token in self._token_candidates():
                try:
                    await self._connect(token, credential_source)
                    connected = True
                    delay = CONNECTION_RETRY_INITIAL_SECONDS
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
                delay = min(delay * 2, CONNECTION_RETRY_MAX_SECONDS)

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
            await asyncio.sleep(SCHEDULER_POLL_SECONDS)

    def _guide_refresh_due(self) -> bool:
        if not self.schedule.entries or not self.connected or self.api is None:
            return False
        if self.guide_last_attempt_at is None:
            return True
        retry_minutes = (
            GUIDE_FAILURE_RETRY_MINUTES
            if self.guide_error
            else self.schedule.guide_refresh_minutes
        )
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
        record = ScheduleRecord(
            id=occurrence.entry.id,
            programme=occurrence.entry.programme,
            channel_number=occurrence.entry.channel_number,
            scheduled_for=occurrence.scheduled_for,
            attempted_at=attempted_at,
            status=ScheduleStatus.CHECKING,
        )
        self.schedule_history.record(occurrence.key, record)

        try:
            async with self._command_lock:
                state = device.device_state.state.value
                if not device.is_available or state != "ONLINE_RUNNING":
                    record = record.model_copy(
                        update={"status": ScheduleStatus.SKIPPED_BOX_NOT_RUNNING}
                    )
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
                    record = record.model_copy(
                        update={"status": ScheduleStatus.ALREADY_ON_CHANNEL}
                    )
                    self.schedule_history.record(occurrence.key, record)
                    return
                await execute_command(
                    device,
                    CommandPayload(
                        action=RemoteAction.SET_CHANNEL,
                        channel_number=occurrence.entry.channel_number,
                    ),
                )
                self.last_commands[device_id] = LastCommand(
                    action="scheduled_set_channel",
                    accepted_at=attempted_at,
                )
            record = record.model_copy(update={"status": ScheduleStatus.ACCEPTED})
            self.schedule_history.record(occurrence.key, record)
            confirmed = await self._wait_for_channel(
                device,
                occurrence.entry.channel_number,
            )
            record = record.model_copy(
                update={
                    "status": (
                        ScheduleStatus.CONFIRMED
                        if confirmed
                        else ScheduleStatus.ACCEPTED_UNCONFIRMED
                    )
                }
            )
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001
            record = record.model_copy(
                update={
                    "status": ScheduleStatus.FAILED,
                    "error": type(error).__name__,
                }
            )
        self.schedule_history.record(occurrence.key, record)
        LOG.info(
            "Scheduled programme %s finished with status %s",
            occurrence.entry.id,
            record.status,
        )

    async def _wait_for_channel(self, device: Any, channel_number: str) -> bool:
        deadline = asyncio.get_running_loop().time() + CHANNEL_CONFIRM_TIMEOUT_SECONDS
        while asyncio.get_running_loop().time() < deadline:
            if is_live_channel(device, self.channels, channel_number):
                return True
            await asyncio.sleep(CHANNEL_CONFIRM_POLL_SECONDS)
        return False


@web.middleware
async def security_headers(
    request: web.Request,
    handler: Callable[[web.Request], Awaitable[web.StreamResponse]],
) -> web.StreamResponse:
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


async def app_javascript(
    _: web.Request,
) -> web.FileResponse:  # NOSONAR aiohttp awaits handlers.
    return web.FileResponse(APP_DIR / "app.js")


async def stylesheet(
    _: web.Request,
) -> web.FileResponse:  # NOSONAR aiohttp awaits handlers.
    return web.FileResponse(APP_DIR / "style.css")


async def state(  # NOSONAR aiohttp awaits handlers.
    request: web.Request,
) -> web.Response:
    controller: Controller = request.app["controller"]
    return json_response(controller.state())


async def health(_: web.Request) -> web.Response:  # NOSONAR aiohttp awaits handlers.
    return json_response(HealthResponse())


async def ready(  # NOSONAR aiohttp awaits handlers.
    request: web.Request,
) -> web.Response:
    controller: Controller = request.app["controller"]
    status = 200 if controller.connected and controller.devices else 503
    return json_response(ReadyResponse(ready=status == 200), status=status)


async def command(request: web.Request) -> web.Response:
    if request.headers.get(CONTROL_HEADER) != "1":
        return json_response(ErrorResponse(error="missing control header"), status=403)
    try:
        payload = CommandPayload.model_validate_json(await request.read())
    except ValidationError:
        return json_response(ErrorResponse(error="invalid command body"), status=400)
    controller: Controller = request.app["controller"]
    try:
        await controller.command(request.match_info["device_id"], payload)
    except ValueError as error:
        return json_response(ErrorResponse(error=str(error)), status=400)
    except LookupError as error:
        return json_response(ErrorResponse(error=str(error)), status=404)
    except RuntimeError as error:
        return json_response(ErrorResponse(error=str(error)), status=503)
    except Exception as error:  # noqa: BLE001
        LOG.warning("Command %s failed: %s", payload.action, type(error).__name__)
        return json_response(
            ErrorResponse(error="Virgin Media did not accept the command"),
            status=502,
        )
    return json_response(CommandAcceptedResponse(accepted_at=utc_now()))


async def on_startup(app: web.Application) -> None:
    app["controller"].start()


async def on_cleanup(app: web.Application) -> None:
    await app["controller"].stop()


def create_app(controller: Controller | None = None) -> web.Application:
    application = web.Application(
        client_max_size=MAX_REQUEST_BYTES,
        middlewares=[security_headers],
    )
    application["controller"] = controller or Controller()
    application.router.add_get("/", index)
    application.router.add_get("/app.js", app_javascript)
    application.router.add_get("/style.css", stylesheet)
    application.router.add_get("/api/state", state)
    application.router.add_post("/api/devices/{device_id}/commands", command)
    application.router.add_get("/healthz", health)
    application.router.add_get("/readyz", ready)
    application.on_startup.append(on_startup)
    application.on_cleanup.append(on_cleanup)
    return application


if __name__ == "__main__":
    settings = Settings()
    logging.basicConfig(
        level=settings.log_level,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    web.run_app(
        create_app(Controller(settings)),
        host="0.0.0.0",
        port=SERVER_PORT,
        access_log=LOG,
    )

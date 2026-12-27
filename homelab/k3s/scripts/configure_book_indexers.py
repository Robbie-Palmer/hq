# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = [
#   "fire==0.7.1",
#   "pydantic==2.13.5",
#   "pydantic-settings==2.15.0",
# ]
# ///
from __future__ import annotations

import re
import urllib.error
import urllib.request
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Final, Protocol, TypeVar, cast

import fire  # type: ignore[import-untyped]
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    SecretStr,
    TypeAdapter,
    field_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

HTTP_TIMEOUT_SECONDS: Final = 30
FLARESOLVERR_TAG: Final = "flaresolverr"
FLARESOLVERR_PROXY_NAME: Final = "FlareSolverr"
FLARESOLVERR_URL: Final = "http://flaresolverr:8191"  # NOSONAR
FLARESOLVERR_REQUEST_TIMEOUT_SECONDS: Final = 180
SHELFBRIDGE_INDEXER_NAME: Final = "ShelfBridge LibGen (English)"
SHELFBRIDGE_URL: Final = "http://shelfbridge:8787"  # NOSONAR
SHELFBRIDGE_API_PATH: Final = "/torznab/api"
SHELFBRIDGE_PRIORITY: Final = 15
DISABLED_INDEXER_PRIORITY: Final = 50


class IndexerDefinition(StrEnum):
    TORRENT_DOWNLOAD = "torrentdownload"
    X1337 = "1337x"


class ResourceImplementation(StrEnum):
    FLARESOLVERR = "FlareSolverr"


class ReconciliationOutcome(StrEnum):
    ATTACHED = "attached"
    CREATED = "created"
    EXISTING = "existing"
    UPDATED = "updated"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore", validate_default=True)

    prowlarr_api_key: SecretStr = Field(
        default=SecretStr(""),
        validation_alias="PROWLARR_API_KEY",
    )
    prowlarr_port: Annotated[int, Field(gt=0, le=65_535)] = Field(
        default=9696,
        validation_alias="PROWLARR_PORT",
    )
    shelfbridge_secret_file: Path = Field(
        default_factory=lambda: (
            Path.home() / ".local/share/homelab/k3s/media/shelfbridge.env"
        ),
        validation_alias="SHELFBRIDGE_SECRET_FILE",
    )

    @field_validator("prowlarr_api_key")
    @classmethod
    def require_prowlarr_api_key(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value():
            raise ValueError("PROWLARR_API_KEY is required")
        return value

    @property
    def prowlarr_url(self) -> str:
        return f"http://127.0.0.1:{self.prowlarr_port}"  # NOSONAR


class ShelfBridgeSecret(BaseModel):
    api_key: SecretStr = Field(validation_alias="API_KEY")

    @field_validator("api_key")
    @classmethod
    def validate_api_key(cls, value: SecretStr) -> SecretStr:
        if re.fullmatch(r"[a-f0-9]{64}", value.get_secret_value()) is None:
            raise ValueError("API_KEY must be a 64-character lowercase hex value")
        return value

    @classmethod
    def from_path(cls, path: Path) -> ShelfBridgeSecret:
        values = {
            key: value
            for line in path.read_text(encoding="utf-8").splitlines()
            for key, separator, value in (line.partition("="),)
            if separator
        }
        return cls.model_validate(values)


class ApiModel(BaseModel):
    model_config = ConfigDict(extra="allow", populate_by_name=True)


class ApiField(ApiModel):
    name: str
    value: JsonValue | None = None


class ProwlarrResource(ApiModel):
    id: int | None = None
    name: str = ""
    implementation: str = ""
    definition_name: str | None = Field(default=None, alias="definitionName")
    enable: bool = True
    priority: int = 25
    app_profile_id: int | None = Field(default=None, alias="appProfileId")
    tags: list[int] = Field(default_factory=list)
    fields: list[ApiField] = Field(default_factory=list)

    def with_field(self, name: str, value: JsonValue) -> ProwlarrResource:
        updated = self.model_copy(deep=True)
        for field in updated.fields:
            if field.name == name:
                field.value = value
                break
        else:
            raise ValueError(f"Prowlarr resource {self.name!r} has no {name!r} field")
        return updated

    def with_tag(self, tag_id: int) -> ProwlarrResource:
        updated = self.model_copy(deep=True)
        updated.tags = sorted({*updated.tags, tag_id})
        return updated


class Tag(ApiModel):
    id: int | None = None
    label: str


class ApplicationProfile(ApiModel):
    id: int
    name: str


class ReconciliationAction(BaseModel):
    model_config = ConfigDict(frozen=True)

    subject: str
    outcome: ReconciliationOutcome

    def __str__(self) -> str:
        return f"{self.subject}: {self.outcome.value}"


class ReconciliationReport(BaseModel):
    model_config = ConfigDict(frozen=True)

    actions: tuple[ReconciliationAction, ...]

    def __str__(self) -> str:
        return "\n".join(str(action) for action in self.actions)


RESOURCE_ADAPTER: Final = TypeAdapter(ProwlarrResource)
RESOURCES_ADAPTER: Final = TypeAdapter(list[ProwlarrResource])
TAG_ADAPTER: Final = TypeAdapter(Tag)
TAGS_ADAPTER: Final = TypeAdapter(list[Tag])
PROFILES_ADAPTER: Final = TypeAdapter(list[ApplicationProfile])
ResponseT = TypeVar("ResponseT")


class ProwlarrGateway(Protocol):
    def indexers(self) -> list[ProwlarrResource]: ...

    def indexer_schemas(self) -> list[ProwlarrResource]: ...

    def proxies(self) -> list[ProwlarrResource]: ...

    def proxy_schemas(self) -> list[ProwlarrResource]: ...

    def tags(self) -> list[Tag]: ...

    def profiles(self) -> list[ApplicationProfile]: ...

    def create_tag(self, tag: Tag) -> Tag: ...

    def test_indexer(self, indexer: ProwlarrResource) -> None: ...

    def create_indexer(self, indexer: ProwlarrResource) -> ProwlarrResource: ...

    def update_indexer(self, indexer: ProwlarrResource) -> ProwlarrResource: ...

    def test_proxy(self, proxy: ProwlarrResource) -> None: ...

    def create_proxy(self, proxy: ProwlarrResource) -> ProwlarrResource: ...

    def update_proxy(self, proxy: ProwlarrResource) -> ProwlarrResource: ...


class ProwlarrClient:
    def __init__(self, base_url: str, api_key: SecretStr) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key

    def _request(
        self,
        method: str,
        path: str,
        payload: ProwlarrResource | Tag | None = None,
    ) -> bytes:
        data = (
            payload.model_dump_json(by_alias=True, exclude_none=True).encode()
            if payload is not None
            else None
        )
        request = urllib.request.Request(
            f"{self.base_url}{path}",
            data=data,
            method=method,
            headers={
                "Content-Type": "application/json",
                "X-Api-Key": self.api_key.get_secret_value(),
            },
        )
        try:
            with urllib.request.urlopen(  # NOSONAR
                request,
                timeout=HTTP_TIMEOUT_SECONDS,
            ) as response:
                return cast(bytes, response.read())
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")[:500]
            raise RuntimeError(
                f"Prowlarr {method} {path} returned HTTP {error.code}: {detail}"
            ) from error
        except urllib.error.URLError as error:
            raise RuntimeError(
                f"Prowlarr {method} {path} is unreachable: {error.reason}"
            ) from error

    def _json(
        self,
        method: str,
        path: str,
        adapter: TypeAdapter[ResponseT],
        payload: ProwlarrResource | Tag | None = None,
    ) -> ResponseT:
        return adapter.validate_json(self._request(method, path, payload))

    def indexers(self) -> list[ProwlarrResource]:
        return self._json("GET", "/api/v1/indexer", RESOURCES_ADAPTER)

    def indexer_schemas(self) -> list[ProwlarrResource]:
        return self._json("GET", "/api/v1/indexer/schema", RESOURCES_ADAPTER)

    def proxies(self) -> list[ProwlarrResource]:
        return self._json("GET", "/api/v1/indexerproxy", RESOURCES_ADAPTER)

    def proxy_schemas(self) -> list[ProwlarrResource]:
        return self._json("GET", "/api/v1/indexerproxy/schema", RESOURCES_ADAPTER)

    def tags(self) -> list[Tag]:
        return self._json("GET", "/api/v1/tag", TAGS_ADAPTER)

    def profiles(self) -> list[ApplicationProfile]:
        return self._json("GET", "/api/v1/appprofile", PROFILES_ADAPTER)

    def create_tag(self, tag: Tag) -> Tag:
        return self._json("POST", "/api/v1/tag", TAG_ADAPTER, tag)

    def test_indexer(self, indexer: ProwlarrResource) -> None:
        self._request("POST", "/api/v1/indexer/test", indexer)

    def create_indexer(self, indexer: ProwlarrResource) -> ProwlarrResource:
        return self._json("POST", "/api/v1/indexer", RESOURCE_ADAPTER, indexer)

    def update_indexer(self, indexer: ProwlarrResource) -> ProwlarrResource:
        if indexer.id is None:
            raise ValueError("cannot update an indexer without an id")
        return self._json(
            "PUT",
            f"/api/v1/indexer/{indexer.id}",
            RESOURCE_ADAPTER,
            indexer,
        )

    def test_proxy(self, proxy: ProwlarrResource) -> None:
        self._request("POST", "/api/v1/indexerproxy/test", proxy)

    def create_proxy(self, proxy: ProwlarrResource) -> ProwlarrResource:
        return self._json("POST", "/api/v1/indexerproxy", RESOURCE_ADAPTER, proxy)

    def update_proxy(self, proxy: ProwlarrResource) -> ProwlarrResource:
        if proxy.id is None:
            raise ValueError("cannot update a proxy without an id")
        return self._json(
            "PUT",
            f"/api/v1/indexerproxy/{proxy.id}",
            RESOURCE_ADAPTER,
            proxy,
        )


class BookIndexerReconciler:
    def __init__(
        self,
        client: ProwlarrGateway,
        shelfbridge_api_key: SecretStr,
    ) -> None:
        self.client = client
        self.shelfbridge_api_key = shelfbridge_api_key

    def _ensure_tag(self) -> tuple[int, ReconciliationAction]:
        existing = next(
            (tag for tag in self.client.tags() if tag.label == FLARESOLVERR_TAG),
            None,
        )
        tag = existing or self.client.create_tag(Tag(label=FLARESOLVERR_TAG))
        if tag.id is None:
            raise ValueError("Prowlarr returned a FlareSolverr tag without an id")
        outcome = (
            ReconciliationOutcome.EXISTING
            if existing is not None
            else ReconciliationOutcome.CREATED
        )
        return tag.id, ReconciliationAction(
            subject="FlareSolverr tag",
            outcome=outcome,
        )

    def _ensure_proxy(self, tag_id: int) -> ReconciliationAction:
        existing = next(
            (
                proxy
                for proxy in self.client.proxies()
                if proxy.implementation == ResourceImplementation.FLARESOLVERR
                and proxy.name == FLARESOLVERR_PROXY_NAME
            ),
            None,
        )
        proxy = existing or next(
            schema
            for schema in self.client.proxy_schemas()
            if schema.implementation == ResourceImplementation.FLARESOLVERR
        )
        proxy = proxy.model_copy(deep=True)
        proxy.name = FLARESOLVERR_PROXY_NAME
        proxy.enable = True
        proxy.tags = sorted({*proxy.tags, tag_id})
        proxy = proxy.with_field("host", FLARESOLVERR_URL)
        proxy = proxy.with_field(
            "requestTimeout",
            FLARESOLVERR_REQUEST_TIMEOUT_SECONDS,
        )
        self.client.test_proxy(proxy)
        if existing is None:
            self.client.create_proxy(proxy)
        else:
            self.client.update_proxy(proxy)
        return ReconciliationAction(
            subject="FlareSolverr proxy",
            outcome=(
                ReconciliationOutcome.UPDATED
                if existing is not None
                else ReconciliationOutcome.CREATED
            ),
        )

    def _profile_id(self) -> int:
        profiles = self.client.profiles()
        if not profiles:
            raise ValueError("Prowlarr has no application profiles")
        standard = next(
            (profile for profile in profiles if profile.name == "Standard"),
            profiles[0],
        )
        return standard.id

    def _ensure_shelfbridge(self) -> ReconciliationAction:
        existing = next(
            (
                indexer
                for indexer in self.client.indexers()
                if indexer.name == SHELFBRIDGE_INDEXER_NAME
            ),
            None,
        )
        indexer = existing or next(
            schema
            for schema in self.client.indexer_schemas()
            if schema.name == "Generic Torznab"
        )
        indexer = indexer.model_copy(deep=True)
        indexer.name = SHELFBRIDGE_INDEXER_NAME
        indexer.enable = True
        indexer.priority = SHELFBRIDGE_PRIORITY
        if indexer.app_profile_id is None:
            indexer.app_profile_id = self._profile_id()
        for name, value in (
            ("baseUrl", SHELFBRIDGE_URL),
            ("apiPath", SHELFBRIDGE_API_PATH),
            ("apiKey", self.shelfbridge_api_key.get_secret_value()),
        ):
            indexer = indexer.with_field(name, value)
        self.client.test_indexer(indexer)
        if existing is None:
            self.client.create_indexer(indexer)
        else:
            self.client.update_indexer(indexer)
        return ReconciliationAction(
            subject="ShelfBridge indexer",
            outcome=(
                ReconciliationOutcome.UPDATED
                if existing is not None
                else ReconciliationOutcome.CREATED
            ),
        )

    def _tag_cloudflare_indexers(
        self,
        tag_id: int,
    ) -> list[ReconciliationAction]:
        actions: list[ReconciliationAction] = []
        protected_definitions = {definition.value for definition in IndexerDefinition}
        for indexer in self.client.indexers():
            if indexer.definition_name not in protected_definitions:
                continue
            updated = indexer.with_tag(tag_id)
            if indexer.definition_name == IndexerDefinition.TORRENT_DOWNLOAD:
                updated.enable = False
                updated.priority = DISABLED_INDEXER_PRIORITY
            self.client.update_indexer(updated)
            actions.append(
                ReconciliationAction(
                    subject=f"FlareSolverr tag on {indexer.name}",
                    outcome=ReconciliationOutcome.ATTACHED,
                )
            )
        return actions

    def reconcile(self) -> ReconciliationReport:
        tag_id, tag_action = self._ensure_tag()
        actions = [
            tag_action,
            self._ensure_proxy(tag_id),
            self._ensure_shelfbridge(),
            *self._tag_cloudflare_indexers(tag_id),
        ]
        return ReconciliationReport(actions=tuple(actions))


def configure() -> None:
    settings = Settings()
    secret = ShelfBridgeSecret.from_path(settings.shelfbridge_secret_file)
    report = BookIndexerReconciler(
        ProwlarrClient(settings.prowlarr_url, settings.prowlarr_api_key),
        secret.api_key,
    ).reconcile()
    print(report)


def main() -> None:
    fire.Fire({"configure": configure})


if __name__ == "__main__":
    main()

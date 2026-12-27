from __future__ import annotations

import io
import urllib.request
from pathlib import Path
from typing import Any, Self

import pytest
from configure_book_indexers import (
    ApiField,
    ApplicationProfile,
    BookIndexerReconciler,
    ProwlarrClient,
    ProwlarrResource,
    Settings,
    ShelfBridgeSecret,
    Tag,
)
from pydantic import SecretStr


def resource(
    *,
    resource_id: int | None = None,
    name: str,
    implementation: str = "",
    definition_name: str | None = None,
    enable: bool = True,
    tags: list[int] | None = None,
) -> ProwlarrResource:
    return ProwlarrResource(
        id=resource_id,
        name=name,
        implementation=implementation,
        definitionName=definition_name,
        enable=enable,
        tags=tags or [],
        fields=[
            ApiField(name="host"),
            ApiField(name="requestTimeout"),
            ApiField(name="baseUrl"),
            ApiField(name="apiPath"),
            ApiField(name="apiKey"),
        ],
    )


class FakeGateway:
    def __init__(self) -> None:
        self.indexer_items = [
            resource(
                resource_id=10,
                name="1337x",
                definition_name="1337x",
                tags=[99],
            ),
            resource(
                resource_id=11,
                name="TorrentDownload",
                definition_name="torrentdownload",
            ),
        ]
        self.indexer_schema_items = [resource(name="Generic Torznab")]
        self.proxy_items: list[ProwlarrResource] = []
        self.proxy_schema_items = [
            resource(name="FlareSolverr", implementation="FlareSolverr")
        ]
        self.tag_items: list[Tag] = []
        self.profile_items = [ApplicationProfile(id=7, name="Standard")]
        self.tested_indexers: list[ProwlarrResource] = []
        self.tested_proxies: list[ProwlarrResource] = []

    def indexers(self) -> list[ProwlarrResource]:
        return [item.model_copy(deep=True) for item in self.indexer_items]

    def indexer_schemas(self) -> list[ProwlarrResource]:
        return [item.model_copy(deep=True) for item in self.indexer_schema_items]

    def proxies(self) -> list[ProwlarrResource]:
        return [item.model_copy(deep=True) for item in self.proxy_items]

    def proxy_schemas(self) -> list[ProwlarrResource]:
        return [item.model_copy(deep=True) for item in self.proxy_schema_items]

    def tags(self) -> list[Tag]:
        return [item.model_copy(deep=True) for item in self.tag_items]

    def profiles(self) -> list[ApplicationProfile]:
        return [item.model_copy(deep=True) for item in self.profile_items]

    def create_tag(self, tag: Tag) -> Tag:
        created = tag.model_copy(update={"id": 4})
        self.tag_items.append(created)
        return created

    def test_indexer(self, indexer: ProwlarrResource) -> None:
        self.tested_indexers.append(indexer.model_copy(deep=True))

    def create_indexer(self, indexer: ProwlarrResource) -> ProwlarrResource:
        created = indexer.model_copy(update={"id": 12}, deep=True)
        self.indexer_items.append(created)
        return created

    def update_indexer(self, indexer: ProwlarrResource) -> ProwlarrResource:
        self.indexer_items = [
            indexer.model_copy(deep=True) if item.id == indexer.id else item
            for item in self.indexer_items
        ]
        return indexer

    def test_proxy(self, proxy: ProwlarrResource) -> None:
        self.tested_proxies.append(proxy.model_copy(deep=True))

    def create_proxy(self, proxy: ProwlarrResource) -> ProwlarrResource:
        created = proxy.model_copy(update={"id": 5}, deep=True)
        self.proxy_items.append(created)
        return created

    def update_proxy(self, proxy: ProwlarrResource) -> ProwlarrResource:
        self.proxy_items = [
            proxy.model_copy(deep=True) if item.id == proxy.id else item
            for item in self.proxy_items
        ]
        return proxy


def field_value(item: ProwlarrResource, name: str) -> Any:
    return next(field.value for field in item.fields if field.name == name)


def test_reconcile_creates_book_indexer_proxy_and_tags() -> None:
    gateway = FakeGateway()
    key = "a" * 64

    report = BookIndexerReconciler(gateway, SecretStr(key)).reconcile()

    assert gateway.tag_items == [Tag(id=4, label="flaresolverr")]
    proxy = gateway.proxy_items[0]
    assert proxy.name == "FlareSolverr"
    assert proxy.tags == [4]
    assert field_value(proxy, "host") == "http://flaresolverr:8191"
    assert field_value(proxy, "requestTimeout") == 180
    shelfbridge = next(
        item for item in gateway.indexer_items if item.name.startswith("ShelfBridge")
    )
    assert shelfbridge.app_profile_id == 7
    assert shelfbridge.priority == 15
    assert field_value(shelfbridge, "baseUrl") == "http://shelfbridge:8787"
    assert field_value(shelfbridge, "apiPath") == "/torznab/api"
    assert field_value(shelfbridge, "apiKey") == key
    protected = {
        item.definition_name: item
        for item in gateway.indexer_items
        if item.definition_name is not None
    }
    assert protected["1337x"].tags == [4, 99]
    assert protected["torrentdownload"].tags == [4]
    assert protected["torrentdownload"].enable is False
    assert protected["torrentdownload"].priority == 50
    assert str(report).splitlines() == [
        "FlareSolverr tag: created",
        "FlareSolverr proxy: created",
        "ShelfBridge indexer: created",
        "FlareSolverr tag on 1337x: attached",
        "FlareSolverr tag on TorrentDownload: attached",
    ]
    assert key not in str(report)


def test_reconcile_updates_existing_resources_without_duplicate_tags() -> None:
    gateway = FakeGateway()
    gateway.tag_items = [Tag(id=4, label="flaresolverr")]
    gateway.proxy_items = [
        resource(
            resource_id=5,
            name="FlareSolverr",
            implementation="FlareSolverr",
            enable=False,
            tags=[4],
        )
    ]
    gateway.indexer_items.append(
        resource(
            resource_id=12,
            name="ShelfBridge LibGen (English)",
            tags=[8],
        )
    )

    reconciler = BookIndexerReconciler(gateway, SecretStr("b" * 64))
    reconciler.reconcile()
    reconciler.reconcile()

    assert len(gateway.tag_items) == 1
    assert len(gateway.proxy_items) == 1
    assert gateway.proxy_items[0].enable is True
    assert gateway.proxy_items[0].tags == [4]
    shelfbridge = next(item for item in gateway.indexer_items if item.id == 12)
    assert shelfbridge.tags == [8]
    assert field_value(shelfbridge, "apiKey") == "b" * 64


def test_reconcile_preserves_unowned_flaresolverr_proxy() -> None:
    gateway = FakeGateway()
    unowned = resource(
        resource_id=6,
        name="Operator FlareSolverr",
        implementation="FlareSolverr",
        tags=[9],
    )
    gateway.proxy_items = [unowned]

    BookIndexerReconciler(gateway, SecretStr("c" * 64)).reconcile()

    assert gateway.proxy_items[0] == unowned
    assert len(gateway.proxy_items) == 2
    assert gateway.proxy_items[1].name == "FlareSolverr"
    assert gateway.proxy_items[1].tags == [4]


def test_settings_and_secret_file_use_pydantic_sources(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    secret_path = tmp_path / "shelfbridge.env"
    secret_path.write_text(f"API_KEY={'c' * 64}\n", encoding="utf-8")
    monkeypatch.setenv("PROWLARR_API_KEY", "prowlarr-secret")
    monkeypatch.setenv("PROWLARR_PORT", "19696")
    monkeypatch.setenv("SHELFBRIDGE_SECRET_FILE", str(secret_path))

    settings = Settings()
    secret = ShelfBridgeSecret.from_path(settings.shelfbridge_secret_file)

    assert settings.prowlarr_url == "http://127.0.0.1:19696"
    assert settings.prowlarr_api_key.get_secret_value() == "prowlarr-secret"
    assert secret.api_key.get_secret_value() == "c" * 64


def test_invalid_shelfbridge_secret_is_rejected(tmp_path: Path) -> None:
    secret_path = tmp_path / "shelfbridge.env"
    secret_path.write_text("API_KEY=not-a-key\n", encoding="utf-8")

    with pytest.raises(ValueError, match="64-character lowercase hex"):
        ShelfBridgeSecret.from_path(secret_path)


class FakeResponse(io.BytesIO):
    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_args: object) -> None:
        self.close()


def test_prowlarr_client_serializes_and_validates_every_resource_endpoint(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, str, bytes | None]] = []

    def urlopen(
        request: urllib.request.Request,
        *,
        timeout: int,
    ) -> FakeResponse:
        assert timeout == 30
        method = request.get_method()
        url = request.full_url
        raw_data = request.data
        assert raw_data is None or isinstance(raw_data, bytes)
        data = raw_data
        calls.append((method, url, data))
        path = url.removeprefix("http://127.0.0.1:9696")
        if method == "GET":
            if path == "/api/v1/tag":
                return FakeResponse(b'[{"id":4,"label":"flaresolverr"}]')
            if path == "/api/v1/appprofile":
                return FakeResponse(b'[{"id":1,"name":"Standard"}]')
            return FakeResponse(b"[]")
        if path.endswith("/test"):
            return FakeResponse(b"{}")
        assert data is not None
        return FakeResponse(data)

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    client = ProwlarrClient("http://127.0.0.1:9696", SecretStr("secret"))
    item = resource(resource_id=3, name="resource")

    assert client.indexers() == []
    assert client.indexer_schemas() == []
    assert client.proxies() == []
    assert client.proxy_schemas() == []
    assert client.tags() == [Tag(id=4, label="flaresolverr")]
    assert client.profiles() == [ApplicationProfile(id=1, name="Standard")]
    assert client.create_tag(Tag(label="new")).label == "new"
    client.test_indexer(item)
    assert client.create_indexer(item).id == 3
    assert client.update_indexer(item).id == 3
    client.test_proxy(item)
    assert client.create_proxy(item).id == 3
    assert client.update_proxy(item).id == 3
    assert len(calls) == 13
    assert all("secret" not in url for _, url, _ in calls)

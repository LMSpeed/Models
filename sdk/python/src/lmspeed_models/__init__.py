"""On-demand access to the LMSpeed v2 model catalog."""

import asyncio
import json
from collections.abc import Callable
from concurrent.futures import Future
from contextlib import AbstractAsyncContextManager, AbstractContextManager
from dataclasses import dataclass
from itertools import chain
from threading import Lock
from typing import Any, cast
from urllib.parse import quote

import httpx

from .types import Model, ModelCard, Models, Provider, ProviderIndex, ProviderModel

__version__ = "0.2.0"
SCHEMA_VERSION = 2
DEFAULT_URL = "https://models.lmspeed.net"


@dataclass(frozen=True)
class Resolution:
    status: str
    canonical_id: str | None = None
    candidates: tuple[str, ...] = ()


def _invalid_constant(value: str) -> Any:
    raise ValueError(f"Invalid JSON constant: {value}")


def _record(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise TypeError("Expected a JSON object")
    return value


def _envelope(value: Any) -> dict[str, Any]:
    data = _record(value)
    if data.get("schemaVersion") != SCHEMA_VERSION:
        raise ValueError("Expected schemaVersion 2")
    return data


def _models(value: Any) -> Models:
    data = _envelope(value)
    for key in ("models", "developers", "aliases", "counts"):
        _record(data.get(key))
    return cast(Models, data)


def _shard(value: Any, id: str) -> dict[str, Any]:
    data = _record(value)
    if "schemaVersion" in data:
        _envelope(data)
    if data.get("id") != id:
        raise ValueError(f"Expected shard {id}")
    return data


def _same_tag(previous: Any, current: Any) -> bool:
    if type(current) in (float, int) and type(previous) in (float, int):
        return previous == current
    return (
        type(current) in (str, bool, type(None))
        and type(previous) is type(current)
        and previous == current
    )


def _merge(base: dict, override: dict) -> dict:
    result = dict(base)
    for key, value in override.items():
        previous = base.get(key)
        if (
            isinstance(previous, dict)
            and isinstance(value, dict)
            and all(
                tag not in value
                or (tag in previous and _same_tag(previous[tag], value[tag]))
                for tag in ("supported", "type")
            )
        ):
            value = _merge(previous, value)
        result[key] = value
    return result


def _omit(base: dict, path: list[str]) -> dict:
    key, *rest = path
    if not key or key not in base:
        return base
    result = dict(base)
    if not rest:
        del result[key]
        return result
    if not isinstance(base[key], dict):
        return base
    child = _omit(base[key], rest)
    if child:
        result[key] = child
    else:
        del result[key]
    return result


def _coalesce(*values: Any) -> Any:
    return next((value for value in values if value is not None), None)


def _first_protocol(api: dict) -> str | None:
    # JS enumerates array-index keys before other string keys.
    indices = [
        key
        for key in api
        if key.isascii()
        and key.isdecimal()
        and len(key) <= 10
        and str(int(key)) == key
        and int(key) < 2**32 - 1
    ]
    return min(indices, key=int) if indices else next(iter(api), None)


def resolve_provider_model(
    catalog: dict[str, Any], provider_id: str, provider_model_id: str
) -> ProviderModel | None:
    provider = catalog["providers"].get(provider_id)
    if provider is None:
        return None
    entry = provider["models"].get(provider_model_id)
    if entry is None:
        return None
    base = catalog["models"].get(entry.get("model"), {})
    canonical = {key: value for key, value in base.items() if key != "schema"}
    overrides: dict[str, Any] = {}
    table = provider.get("shared", [])
    for ref in entry.get("shared", []):
        if type(ref) is not int or not 0 <= ref < len(table):
            raise ValueError(
                f"Invalid shared override {ref} for {provider_id}/{provider_model_id}"
            )
        overrides.update(_record(table[ref]))
    overrides.update(
        {
            key: value
            for key, value in entry.items()
            if key not in ("schema", "provider_model_id", "omit", "shared")
        }
    )
    for path in entry.get("omit", []):
        canonical = _omit(canonical, path.split("."))
    result = _merge(canonical, overrides)
    result["id"] = provider_model_id
    result["name"] = _coalesce(
        overrides.get("name"), base.get("name"), provider_model_id
    )
    result["type"] = _coalesce(overrides.get("type"), base.get("type"), "chat")
    if result.get("api") is not None:
        protocols = {}
        for protocol, fields in result["api"].items():
            hints = fields.get("sdk") or {}
            aisdk = _coalesce(hints.get("aisdk"), provider.get("npm"))
            opencodeai = _coalesce(
                hints.get("opencodeai"),
                provider.get("opencodeai") if aisdk == provider.get("npm") else None,
            )
            api = {key: value for key, value in fields.items() if key != "sdk"}
            base_url = _coalesce(fields.get("base_url"), provider.get("api"))
            if base_url is not None:
                api["base_url"] = base_url
            sdk = {
                key: value
                for key, value in (("aisdk", aisdk), ("opencodeai", opencodeai))
                if value and value != "none"
            }
            if sdk:
                api["sdk"] = sdk
            protocols[protocol] = api
        result["api"] = protocols
        first = _first_protocol(protocols)
        if result.get("recommended_api") is None and first is not None:
            result["recommended_api"] = first
    return cast(ProviderModel, result)


class Catalog:
    def __init__(self, data: dict[str, Any], base_url: str = DEFAULT_URL):
        self.data = data
        self.base_url = base_url.rstrip("/")
        self.models: dict[str, Model] = data["models"]
        names: dict[str, set[str]] = {}
        for key, id in chain(((id, id) for id in self.models), data["aliases"].items()):
            _, slash, name = key.partition("/")
            if slash:
                names.setdefault(name, set()).add(id)
        self._names = {
            name: (
                Resolution("resolved", next(iter(ids)))
                if len(ids) == 1
                else Resolution("ambiguous", candidates=tuple(sorted(ids)))
            )
            for name, ids in names.items()
        }
        self.providers: dict[str, Provider] = {}
        for id, provider in _record(data.get("providers")).items():
            fields = {
                key: val
                for key, val in provider.items()
                if key not in ("shared", "models")
            }
            self.providers[id] = cast(
                Provider,
                {
                    **fields,
                    "id": id,
                    "models": {
                        key: resolve_provider_model(data, id, key)
                        for key in _record(provider.get("models"))
                    },
                },
            )

    @classmethod
    def from_json(
        cls, raw: str | bytes | dict, base_url: str = DEFAULT_URL
    ) -> "Catalog":
        data = (
            json.loads(raw, parse_constant=_invalid_constant)
            if isinstance(raw, (str, bytes))
            else raw
        )
        _models(data)
        return cls(data, base_url)

    def resolve_model_id(
        self, id_or_alias: str, namespace: str | None = None
    ) -> Resolution:
        if id_or_alias in self.models:
            return Resolution("resolved", id_or_alias)
        key = f"{namespace}/{id_or_alias}" if namespace else id_or_alias
        id = key if key in self.models else self.data["aliases"].get(key)
        if id is not None:
            return Resolution("resolved", id)
        if not namespace and key in self._names:
            return self._names[key]
        return Resolution("not_found")

    def get_model(self, id_or_alias: str, namespace: str | None = None) -> Model | None:
        result = self.resolve_model_id(id_or_alias, namespace)
        return (
            self.models.get(result.canonical_id)
            if result.canonical_id is not None
            else None
        )

    def get_provider(self, provider_id: str) -> Provider | None:
        return self.providers.get(provider_id)

    def get_provider_model(
        self, provider_id: str, model_id: str
    ) -> ProviderModel | None:
        provider = self.get_provider(provider_id)
        return provider["models"].get(model_id) if provider else None

    def filter_models(
        self,
        *,
        type: str | None = None,
        status: str | None = None,
        input: str | None = None,
        output: str | None = None,
        developer_id: str | None = None,
    ) -> list[Model]:
        return [
            model
            for id, model in self.models.items()
            if (not type or model.get("type") == type)
            and (not status or model.get("status") == status)
            and (not input or input in model.get("modalities", {}).get("input", []))
            and (not output or output in model.get("modalities", {}).get("output", []))
            and (not developer_id or id.startswith(developer_id + "/"))
        ]

    def icon_url(self, icon: str) -> str:
        return f"{self.base_url}/v2/logos/{_segment(icon)}.svg"


def _segment(value: str) -> str:
    if not value or value in (".", "..") or "/" in value:
        raise ValueError("Expected a single URL path segment")
    return quote(value, safe="")


def _model_path(id: str) -> str:
    parts = id.split("/")
    if len(parts) != 2:
        raise ValueError("Expected developer/model canonical ID")
    return "models/" + "/".join(map(_segment, parts))


def _card(value: Any, id: str) -> ModelCard:
    data = _shard(value, id)
    if not isinstance(data.get("providers"), list):
        raise TypeError("Expected model provider list")
    return cast(ModelCard, data)


def _provider(value: Any, id: str) -> Provider:
    data = _shard(value, id)
    _record(data.get("models"))
    return cast(Provider, data)


def _index(value: Any) -> ProviderIndex:
    data = _envelope(value)
    _record(data.get("providers"))
    return cast(ProviderIndex, data)


def _response(
    response: httpx.Response,
    cached: tuple[str | None, Any] | None,
    decode: Callable[[Any], Any],
) -> tuple[str | None, Any]:
    if response.status_code == 304 and cached is not None:
        return cached
    response.raise_for_status()
    return response.headers.get("etag"), decode(
        response.json(parse_constant=_invalid_constant)
    )


def _headers(cached: tuple[str | None, Any] | None) -> dict[str, str]:
    return {"If-None-Match": cached[0]} if cached and cached[0] else {}


class Client(AbstractContextManager["Client"]):
    """Thread-safe synchronous client. Close after all callers have finished."""

    def __init__(self, base_url: str = DEFAULT_URL, *, timeout: float = 30):
        self.base_url = base_url.rstrip("/")
        self._http = httpx.Client(timeout=timeout)
        self._lock = Lock()
        self._cache: dict[str, tuple[str | None, Any]] = {}
        self._flights: dict[str, Future] = {}

    @property
    def current(self) -> Catalog | None:
        with self._lock:
            cached = self._cache.get("api")
            return cached[1] if cached else None

    def close(self) -> None:
        self._http.close()

    def __exit__(self, *_: object) -> None:
        self.close()

    def _load(self, key: str, decode: Callable[[Any], Any]) -> Any:
        with self._lock:
            flight = self._flights.get(key)
            leader = flight is None
            if flight is None:
                flight = self._flights[key] = Future()
            cached = self._cache.get(key)
        if not leader:
            return flight.result()
        try:
            response = self._http.get(
                f"{self.base_url}/v2/{key}.json", headers=_headers(cached)
            )
            updated = _response(response, cached, decode)
        except BaseException as error:
            with self._lock:
                del self._flights[key]
                flight.set_exception(error)
            raise
        with self._lock:
            self._cache[key] = updated
            del self._flights[key]
            flight.set_result(updated[1])
        return updated[1]

    def refresh(self) -> Catalog:
        return self._load("api", lambda value: Catalog.from_json(value, self.base_url))

    def fetch_models(self) -> Models:
        return self._load("models", _models)

    def fetch_index(self) -> ProviderIndex:
        return self._load("index", _index)

    def fetch_provider(self, id: str) -> Provider:
        return self._load(
            f"providers/{_segment(id)}", lambda value: _provider(value, id)
        )

    def fetch_model(self, id: str) -> ModelCard:
        return self._load(_model_path(id), lambda value: _card(value, id))


@dataclass
class _Flight:
    task: asyncio.Task
    callers: int = 0


class AsyncClient(AbstractAsyncContextManager["AsyncClient"]):
    """Async client with task cancellation and a shared request per endpoint."""

    def __init__(self, base_url: str = DEFAULT_URL, *, timeout: float = 30):
        self.base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._http = httpx.AsyncClient(timeout=timeout)
        self._cache: dict[str, tuple[str | None, Any]] = {}
        self._flights: dict[str, _Flight] = {}

    @property
    def current(self) -> Catalog | None:
        cached = self._cache.get("api")
        return cached[1] if cached else None

    async def aclose(self) -> None:
        flights = [flight.task for flight in self._flights.values()]
        for task in flights:
            task.cancel()
        await asyncio.gather(*flights, return_exceptions=True)
        await self._http.aclose()

    async def __aexit__(self, *_: object) -> None:
        await self.aclose()

    async def _request(self, key: str, decode: Callable[[Any], Any]) -> Any:
        try:
            cached = self._cache.get(key)
            response = await asyncio.wait_for(
                self._http.get(
                    f"{self.base_url}/v2/{key}.json", headers=_headers(cached)
                ),
                self._timeout,
            )
            updated = _response(response, cached, decode)
            flight = self._flights.get(key)
            if flight and flight.task is asyncio.current_task():
                self._cache[key] = updated
            return updated[1]
        finally:
            flight = self._flights.get(key)
            if flight and flight.task is asyncio.current_task():
                del self._flights[key]

    async def _load(self, key: str, decode: Callable[[Any], Any]) -> Any:
        flight = self._flights.get(key)
        if flight is None:
            flight = self._flights[key] = _Flight(
                asyncio.create_task(self._request(key, decode))
            )
        flight.callers += 1
        try:
            return await asyncio.shield(flight.task)
        finally:
            flight.callers -= 1
            if not flight.callers and self._flights.get(key) is flight:
                del self._flights[key]
                flight.task.cancel()
                await asyncio.gather(flight.task, return_exceptions=True)

    async def refresh(self) -> Catalog:
        return await self._load(
            "api", lambda value: Catalog.from_json(value, self.base_url)
        )

    async def fetch_models(self) -> Models:
        return await self._load("models", _models)

    async def fetch_index(self) -> ProviderIndex:
        return await self._load("index", _index)

    async def fetch_provider(self, id: str) -> Provider:
        return await self._load(
            f"providers/{_segment(id)}", lambda value: _provider(value, id)
        )

    async def fetch_model(self, id: str) -> ModelCard:
        return await self._load(_model_path(id), lambda value: _card(value, id))

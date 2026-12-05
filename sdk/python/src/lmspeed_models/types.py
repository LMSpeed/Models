"""Open types for the known fields of the v2 wire format."""

from typing import Any, TypedDict


class Modalities(TypedDict, total=False):
    input: list[str]
    output: list[str]


class Reasoning(TypedDict, total=False):
    supported: bool
    effort: list[str]
    default: dict[str, Any]


class Capabilities(TypedDict, total=False):
    reasoning: Reasoning
    service_tier: list[str]
    tools: dict[str, Any]
    cache: dict[str, Any] | bool
    batch: bool
    structured_output: bool


class Model(TypedDict, total=False):
    name: str
    type: str
    status: str
    family: str
    icon: str
    description: str
    release_date: str
    last_updated: str
    modalities: Modalities
    capabilities: Capabilities
    limit: dict[str, Any]
    sources: list[dict[str, Any]]
    links: list[dict[str, Any]]
    benchmarks: list[dict[str, Any]]
    specs: dict[str, Any]
    parameters: dict[str, Any]


class ModelCard(Model):
    id: str
    providers: list[str]


class ProviderModel(Model, total=False):
    id: str
    model: str
    api: dict[str, dict[str, Any]]
    recommended_api: str
    cost: dict[str, Any]


class Provider(TypedDict, total=False):
    id: str
    name: str
    icon: str
    api: str
    npm: str
    opencodeai: str
    env: list[str]
    doc: str
    website: str
    models: dict[str, ProviderModel]


class Models(TypedDict):
    schemaVersion: int
    buildHash: str
    counts: dict[str, Any]
    developers: dict[str, dict[str, Any]]
    models: dict[str, Model]
    aliases: dict[str, str]


class ProviderIndex(TypedDict):
    schemaVersion: int
    buildHash: str
    providers: dict[str, dict[str, Any]]

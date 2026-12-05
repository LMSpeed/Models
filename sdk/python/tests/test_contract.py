"""@e2e sdk-http"""

import asyncio
import json
import os
import unittest
from pathlib import Path

import httpx
from lmspeed_models import (
    AsyncClient,
    Catalog,
    Client,
    Resolution,
    resolve_provider_model,
)

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "contracts"
MODEL = "openai/gpt-5.6-sol"
PATHS = [
    f"/v2/models/{MODEL}.json",
    "/v2/providers/openai.json",
    "/v2/index.json",
    "/v2/models.json",
    "/v2/api.json",
]


def fixture(name):
    return (FIXTURES / f"{name}.json").read_text()


class UserOffline(unittest.TestCase):
    def test_user_resolves_case_sensitive_names(self):
        # Given case-sensitive aliases in a v2 catalog.
        catalog = Catalog.from_json(
            fixture("valid").encode(), "https://example.org/catalog/"
        )
        for case in json.loads(fixture("resolution")):
            # When the user resolves a name or a scoped alias.
            result = catalog.resolve_model_id(case["input"], case.get("namespace"))
            # Then the result identifies the model or all ambiguous candidates.
            self.assertEqual(
                result,
                Resolution(
                    case["status"],
                    case.get("canonicalId"),
                    tuple(case.get("candidates", [])),
                ),
            )
        self.assertIsNone(catalog.get_model("Shared"))
        self.assertEqual(
            catalog.get_model("Shared", "example")["name"], "Contract Chat"
        )
        self.assertEqual(
            [
                m["name"]
                for m in catalog.filter_models(
                    type="image", developer_id="lab", input="text", output="image"
                )
            ],
            ["Contract Image"],
        )
        self.assertEqual(catalog.filter_models(status="missing"), [])
        self.assertEqual(
            catalog.icon_url("default"),
            "https://example.org/catalog/v2/logos/default.svg",
        )

    def test_user_sees_compiler_inheritance(self):
        # Given compiler-generated overrides and omissions.
        catalog = Catalog.from_json(fixture("valid"))
        # When the user reads the provider's models.
        host = catalog.get_provider("host")
        # Then their resolved fields exactly match the compiler output.
        self.assertEqual(host["name"], "Contract Host")
        self.assertEqual(host["models"], json.loads(fixture("resolved")))
        self.assertEqual(
            catalog.get_model("lab/chat")["limit"]["image"], {"max_bytes": 4096}
        )
        self.assertIsNone(catalog.get_provider_model("missing", "main"))
        self.assertIsNone(resolve_provider_model(catalog.data, "host", "missing"))
        invalid = json.loads(fixture("valid"))
        invalid["providers"]["host"]["models"]["main"]["shared"] = [100]
        with self.assertRaisesRegex(ValueError, "Invalid shared override"):
            Catalog.from_json(invalid)

    def test_user_reads_future_model_fields(self):
        # Given a file published after this SDK.
        catalog = Catalog.from_json(fixture("future-compatible"))
        # When the user looks up World Builder and the host API.
        model = catalog.get_model("World", "example")
        hosted = catalog.get_provider_model("host", "world")
        # Then the new enum values and nested optional fields are readable.
        self.assertEqual(model["type"], "3d-world")
        self.assertEqual(model["release_date"], "2099-01-01")
        self.assertEqual(model["status"], "quantum-preview")
        self.assertEqual(model["modalities"]["output"], ["volumetric-world"])
        self.assertEqual(model["capabilities"]["service_tier"], ["orbital-priority"])
        self.assertEqual(model["capabilities"]["reasoning"]["effort"], ["world-scale"])
        self.assertEqual(model["links"][0]["type"], "world-gallery")
        self.assertEqual(
            hosted["api"]["world-streams"]["compatibility"]["reasoning_field"],
            "spatial_reasoning",
        )
        self.assertEqual(hosted["recommended_api"], "world-streams")
        extension = {"layers": [{"coordinates": [1, 2, 3]}]}
        for record in (
            model,
            model["capabilities"],
            model["limit"],
            hosted["cost"],
            hosted["api"]["world-streams"],
            catalog.get_provider("host"),
            catalog.data["extensions"],
        ):
            self.assertEqual(record["future_geometry"], extension)

    def test_user_gets_errors_for_invalid_catalogs(self):
        # Given malformed JSON or incompatible catalog data.
        docs = [
            "{",
            "null",
            '{"x":NaN}',
            '{"schemaVersion":1}',
            '{"schemaVersion":2,"models":[]}',
        ]
        # When the user loads each document.
        # Then each is rejected as an invalid v2 catalog.
        for raw in docs:
            with self.assertRaises((ValueError, TypeError)):
                Catalog.from_json(raw)
        with self.assertRaises(ValueError):
            Catalog.from_json(fixture("valid")).icon_url("..")

    def test_user_can_fetch_with_the_synchronous_client(self):
        # Given a synchronous application using the real HTTP fixture.
        base = os.environ["MODEL_TEST_BASE_URL"] + "/py-sync"
        with Client(base, timeout=5) as client:
            self.assertIsNone(client.current)
            # When the user loads the five endpoints and revalidates the full catalog.
            self.assertEqual(client.fetch_model(MODEL)["name"], "GPT-5.6 Sol")
            self.assertEqual(client.fetch_provider("openai")["id"], "openai")
            self.assertEqual(
                client.fetch_index()["providers"]["openai"]["id"], "openai"
            )
            self.assertEqual(
                client.fetch_models()["models"][MODEL]["name"], "GPT-5.6 Sol"
            )
            first = client.refresh()
            # Then every endpoint works and the full catalog is reused after 304.
            self.assertIs(client.refresh(), first)
            self.assertIs(client.current, first)
            httpx.post(base + "/__control?fault=http").raise_for_status()
            with self.assertRaises(httpx.HTTPStatusError):
                client.refresh()
            self.assertIs(client.current, first)


class UserHTTP(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.base = os.environ["MODEL_TEST_BASE_URL"] + "/" + self._testMethodName
        self.http = httpx.AsyncClient(timeout=5)
        self.addAsyncCleanup(self.http.aclose)
        self.client = AsyncClient(self.base, timeout=10)
        self.addAsyncCleanup(self.client.aclose)

    async def control(self, mode=""):
        (await self.http.post(self.base + "/__control?" + mode)).raise_for_status()

    async def wait_requests(self, count):
        (await self.http.get(self.base + f"/__wait?count={count}")).raise_for_status()

    async def stats(self):
        return (await self.http.get(self.base + "/__stats")).json()

    async def load(self):
        return await asyncio.gather(
            self.client.fetch_model(MODEL),
            self.client.fetch_provider("openai"),
            self.client.fetch_index(),
            self.client.fetch_models(),
            self.client.refresh(),
        )

    async def test_user_loads_all_v2_resources_once_per_flight(self):
        # Given a server holding five real compiled responses.
        await self.control("hold")
        pending = asyncio.gather(self.load(), self.load())
        # When two callers start reading each resource at once.
        await self.wait_requests(5)
        await self.control()
        (card, provider, index, models, catalog), repeated = await pending
        # Then every endpoint was used once and each response is usable.
        self.assertEqual(
            await self.stats(),
            {path: {"requests": 1, "notModified": 0} for path in PATHS},
        )
        self.assertEqual(card["name"], "GPT-5.6 Sol")
        self.assertIn("openai", card["providers"])
        self.assertEqual(
            provider["models"]["gpt-5.6-sol"],
            catalog.get_provider_model("openai", "gpt-5.6-sol"),
        )
        self.assertEqual(
            index["providers"]["openai"]["modelCount"], len(provider["models"])
        )
        self.assertEqual(models["models"][MODEL], catalog.get_model(MODEL))
        cached = await self.load()
        for initial, duplicate, revalidated in zip(
            (card, provider, index, models, catalog), repeated, cached
        ):
            self.assertIs(initial, duplicate)
            self.assertIs(initial, revalidated)
        self.assertEqual(
            await self.stats(),
            {path: {"requests": 2, "notModified": 1} for path in PATHS},
        )
        self.assertEqual(
            (await self.client.fetch_provider("anthropic"))["id"], "anthropic"
        )
        self.assertEqual(
            (await self.client.fetch_model("openai/gpt-5-mini"))["id"],
            "openai/gpt-5-mini",
        )

    async def test_user_keeps_the_previous_catalog_after_errors(self):
        # Given a successfully loaded catalog.
        previous = await self.client.refresh()
        # When the server sends failed HTTP, invalid JSON, or another schema.
        for mode, error in (
            ("http", httpx.HTTPStatusError),
            ("json", ValueError),
            ("schema", ValueError),
        ):
            await self.control("fault=" + mode)
            with self.assertRaises(error):
                await self.client.refresh()
            # Then the previous catalog remains current and its ETag is still usable.
            self.assertIs(self.client.current, previous)
        await self.control()
        self.assertIs(await self.client.refresh(), previous)
        self.assertEqual(
            (await self.stats())[PATHS[-1]], {"requests": 5, "notModified": 1}
        )
        with self.assertRaisesRegex(httpx.HTTPStatusError, "404"):
            await self.client.fetch_model("openai/nonexistent")
        with self.assertRaisesRegex(ValueError, "canonical ID"):
            await self.client.fetch_model("noncanonical")

    async def test_user_cancels_without_interrupting_another_subscriber(self):
        # Given a held response and two interested callers.
        await self.control("hold")
        aborted = asyncio.create_task(self.client.fetch_model(MODEL))
        survivor = asyncio.create_task(self.client.fetch_model(MODEL))
        await self.wait_requests(1)
        # When the first caller cancels.
        aborted.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await aborted
        await self.control()
        # Then the other task still receives the single HTTP response.
        self.assertEqual((await survivor)["id"], MODEL)
        self.assertEqual(
            (await self.stats())[PATHS[0]], {"requests": 1, "notModified": 0}
        )

        await self.control("hold")
        async with AsyncClient(self.base, timeout=0.05) as timeout:
            with self.assertRaises((asyncio.TimeoutError, httpx.TimeoutException)):
                await timeout.fetch_index()
        lone = asyncio.create_task(self.client.fetch_provider("openai"))
        await self.wait_requests(1)
        lone.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await lone
        await self.control()
        self.assertEqual((await self.client.fetch_provider("openai"))["id"], "openai")

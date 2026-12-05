# lmspeed-models

Read the LMSpeed v2 catalog from Python 3.10+. The package uses `httpx`.

```python
from lmspeed_models import Catalog, Client

with Client(timeout=5) as client:
    card = client.fetch_model("openai/gpt-5.6-sol")
    provider = client.fetch_provider("openai")
    index = client.fetch_index()
    models = client.fetch_models()
    catalog = client.refresh()

model = catalog.get_model("gpt-5.6-sol", namespace="openai")
listing = catalog.get_provider_model("openai", "gpt-5.6-sol")
logo = catalog.icon_url(card.get("icon", "default"))
offline = Catalog.from_json(saved_api_json)
```

`AsyncClient` supports the same methods with `await` and works as an async context manager. Cancel an asyncio task to stop waiting for a request. Both clients revalidate ETags independently and share an in-flight request per endpoint. `client.current` keeps the last successful full catalog. Treat cached results as read-only.

`resolve_model_id` reports case-sensitive alias matches and ambiguities. `filter_models` accepts model type, status, developer ID, and input and output modalities. Catalog dictionaries preserve additional fields and accept future enum strings.

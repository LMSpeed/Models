# lmspeed-models

Read the LMSpeed v2 catalog with Rust. The crate depends on `reqwest`, `serde`, and `serde_json`.

```rust
use lmspeed_models::{Catalog, Client, Filter};

// Inside a Tokio runtime
let client = Client::default();
let card = client.fetch_model("openai/gpt-5.6-sol").await?;
let provider = client.fetch_provider("openai").await?;
let index = client.fetch_index().await?;
let models = client.fetch_models().await?;
let catalog = client.refresh().await?;

let model = catalog.get_model("gpt-5.6-sol", Some("openai"));
let listing = catalog.get_provider_model("openai", "gpt-5.6-sol");
let image_models = catalog.filter_models(Filter { model_type: Some("image"), ..Filter::default() });
let logo = catalog.icon_url("openai")?;
let offline = Catalog::from_json(&saved_api_json)?;
```

`resolve_model_id` distinguishes exact and scoped matches, ambiguity, and missing IDs. Catalog records expose JSON fields and future enum strings. A client keeps independent ETags and shares requests among concurrent callers. Supply a timeout to `Client::new`, or drop a request future to cancel a caller. `client.current()` keeps the last successful full catalog.

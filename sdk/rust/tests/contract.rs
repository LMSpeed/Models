// @e2e sdk-http
use lmspeed_models::{Catalog, Client, Filter, Resolution};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

const VALID: &str = include_str!("../../../fixtures/contracts/valid.json");
const FUTURE: &str = include_str!("../../../fixtures/contracts/future-compatible.json");
const RESOLVED: &str = include_str!("../../../fixtures/contracts/resolved.json");
const RESOLUTION: &str = include_str!("../../../fixtures/contracts/resolution.json");
const MODEL: &str = "openai/gpt-5.6-sol";
const PATHS: [&str; 5] = [
    "/v2/models/openai/gpt-5.6-sol.json",
    "/v2/providers/openai.json",
    "/v2/index.json",
    "/v2/models.json",
    "/v2/api.json",
];

#[test]
fn user_resolves_exact_and_scoped_names_offline() {
    // Given a v2 catalog and case-sensitive alias names across namespaces.
    let catalog = Catalog::from_json_with_base(VALID, "https://example.org/catalog/").unwrap();
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Case {
        input: String,
        namespace: Option<String>,
        status: String,
        canonical_id: Option<String>,
        #[serde(default)]
        candidates: Vec<String>,
    }
    for case in serde_json::from_str::<Vec<Case>>(RESOLUTION).unwrap() {
        // When the user resolves each name.
        let result = catalog.resolve_model_id(&case.input, case.namespace.as_deref());
        // Then the resolved ID, ambiguity, or missing status matches the case.
        match case.status.as_str() {
            "resolved" => assert_eq!(
                result,
                Resolution::Resolved(case.canonical_id.as_deref().unwrap())
            ),
            "ambiguous" => assert_eq!(result, Resolution::Ambiguous(&case.candidates)),
            "not_found" => assert_eq!(result, Resolution::NotFound),
            _ => panic!("Unknown fixture status"),
        }
    }
    assert_eq!(catalog.get_model("Shared", None), None);
    assert_eq!(
        catalog.get_model("Shared", Some("example")).unwrap()["name"],
        "Contract Chat"
    );
    assert_eq!(
        catalog.icon_url("default").unwrap(),
        "https://example.org/catalog/v2/logos/default.svg"
    );
    assert_eq!(
        catalog.filter_models(Filter {
            model_type: Some("image"),
            input: Some("text"),
            output: Some("image"),
            developer_id: Some("lab"),
            ..Filter::default()
        })[0]["name"],
        "Contract Image"
    );
    assert!(catalog
        .filter_models(Filter {
            status: Some("missing"),
            ..Filter::default()
        })
        .is_empty());
}

#[test]
fn user_sees_compiler_inheritance_with_shared_fields_and_omissions() {
    // Given both the normalized data and compiler-resolved provider listings.
    let catalog = Catalog::from_json(VALID).unwrap();
    let resolved: Value = serde_json::from_str(RESOLVED).unwrap();
    // When the user reads the provider's models.
    let models = &catalog.get_provider("host").unwrap().models;
    // Then defaults, shared values, local overrides, and omissions match in full.
    assert_eq!(serde_json::to_value(models).unwrap(), resolved);
    assert_eq!(
        catalog.get_model("lab/chat", None).unwrap()["limit"]["image"],
        json!({"max_bytes": 4096})
    );
    assert_eq!(catalog.get_provider_model("missing", "main"), None);
    let mut invalid: Value = serde_json::from_str(VALID).unwrap();
    invalid["providers"]["host"]["models"]["main"]["shared"] = json!([100]);
    assert!(Catalog::from_json(&invalid.to_string())
        .unwrap_err()
        .to_string()
        .contains("invalid shared override"));
}

#[test]
fn user_reads_future_catalog_values() {
    // Given future data with enum and nested extension fields.
    let catalog = Catalog::from_json(FUTURE).unwrap();
    // When the user reads the world model and its provider listing.
    let model = catalog.get_model("World", Some("example")).unwrap();
    let hosted = catalog.get_provider_model("host", "world").unwrap();
    // Then new values deserialize as ordinary JSON strings and fields.
    assert_eq!(model["type"], "3d-world");
    assert_eq!(model["status"], "quantum-preview");
    assert_eq!(model["release_date"], "2099-01-01");
    assert_eq!(model["modalities"]["output"], json!(["volumetric-world"]));
    assert_eq!(
        model["capabilities"]["service_tier"],
        json!(["orbital-priority"])
    );
    assert_eq!(
        model["capabilities"]["reasoning"]["effort"],
        json!(["world-scale"])
    );
    assert_eq!(model["links"][0]["type"], "world-gallery");
    assert_eq!(hosted["recommended_api"], "world-streams");
    let api = &hosted["api"]["world-streams"];
    assert_eq!(api["compatibility"]["reasoning_field"], "spatial_reasoning");
    let extension = json!({"layers": [{"coordinates": [1, 2, 3]}]});
    for fields in [
        model,
        model["capabilities"].as_object().unwrap(),
        model["limit"].as_object().unwrap(),
        hosted["cost"].as_object().unwrap(),
        api.as_object().unwrap(),
        &catalog.get_provider("host").unwrap().fields,
    ] {
        assert_eq!(fields["future_geometry"], extension);
    }
}

#[test]
fn user_gets_an_error_for_an_invalid_catalog() {
    // Given invalid JSON, an old major, or missing v2 maps.
    let invalid = [
        "{",
        "null",
        r#"{"schemaVersion":1}"#,
        r#"{"schemaVersion":2,"models":[]}"#,
    ];
    // When the user opens each document.
    // Then every invalid skeleton is rejected.
    for raw in invalid {
        assert!(Catalog::from_json(raw).is_err());
    }
    assert!(Catalog::from_json(VALID).unwrap().icon_url("..").is_err());
}

struct Fixture {
    base: String,
    http: reqwest::Client,
}

impl Fixture {
    fn new(group: &str) -> Self {
        let base = format!("{}/{group}", std::env::var("MODEL_TEST_BASE_URL").unwrap());
        Self {
            base,
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
                .unwrap(),
        }
    }

    fn client(&self) -> Client {
        Client::new(&self.base, Duration::from_secs(10)).unwrap()
    }

    async fn control(&self, mode: &str) {
        self.http
            .post(format!("{}/__control?{mode}", self.base))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
    }

    async fn wait(&self, count: usize) {
        self.http
            .get(format!("{}/__wait?count={count}", self.base))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
    }

    async fn stats(&self) -> Value {
        self.http
            .get(format!("{}/__stats", self.base))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap()
    }
}

#[tokio::test]
async fn user_loads_each_compiled_endpoint_once_per_flight() {
    // Given the real corpus over HTTP with five held responses.
    let fixture = Fixture::new("rust-endpoints");
    let client = fixture.client();
    fixture.control("hold").await;
    let load = || async {
        let (card, provider, index, models, catalog) = tokio::join!(
            client.fetch_model(MODEL),
            client.fetch_provider("openai"),
            client.fetch_index(),
            client.fetch_models(),
            client.refresh()
        );
        (
            card.unwrap(),
            provider.unwrap(),
            index.unwrap(),
            models.unwrap(),
            catalog.unwrap(),
        )
    };
    // When two groups of readers request the resources simultaneously.
    let (original, duplicate, ()) = tokio::join!(load(), load(), async {
        fixture.wait(5).await;
        fixture.control("").await;
    });
    // Then each endpoint receives a single request and supports independent 304s.
    let (card, provider, index, models, catalog) = &original;
    assert_eq!(card.fields["name"], "GPT-5.6 Sol");
    assert!(card.providers.iter().any(|id| id == "openai"));
    assert_eq!(
        catalog.get_provider_model("openai", "gpt-5.6-sol").unwrap(),
        &provider.models["gpt-5.6-sol"]
    );
    assert_eq!(
        index.providers["openai"]["modelCount"],
        provider.models.len() as u64
    );
    assert_eq!(
        catalog.get_model(MODEL, None).unwrap(),
        &models.models[MODEL]
    );
    let first_stats = fixture.stats().await;
    assert_eq!(first_stats.as_object().unwrap().len(), PATHS.len());
    for path in PATHS {
        assert_eq!(
            first_stats[path],
            json!({"requests":1,"notModified":0}),
            "{path}"
        );
    }
    let cached = load().await;
    for other in [duplicate, cached] {
        assert!(Arc::ptr_eq(card, &other.0));
        assert!(Arc::ptr_eq(provider, &other.1));
        assert!(Arc::ptr_eq(index, &other.2));
        assert!(Arc::ptr_eq(models, &other.3));
        assert!(Arc::ptr_eq(catalog, &other.4));
    }
    let stats = fixture.stats().await;
    for path in PATHS {
        assert_eq!(stats[path], json!({"requests":2,"notModified":1}), "{path}");
    }
    assert_eq!(
        client.fetch_provider("anthropic").await.unwrap().id,
        "anthropic"
    );
    assert_eq!(
        client.fetch_model("openai/gpt-5-mini").await.unwrap().id,
        "openai/gpt-5-mini"
    );
}

#[tokio::test]
async fn user_keeps_the_last_catalog_after_refresh_failure() {
    // Given a loaded catalog with a cached ETag.
    let fixture = Fixture::new("rust-retention");
    let client = fixture.client();
    assert!(client.current().is_none());
    let original = client.refresh().await.unwrap();
    // When the server returns an HTTP error, bad JSON, or an incompatible schema.
    for fault in ["http", "json", "schema"] {
        fixture.control(&format!("fault={fault}")).await;
        assert!(client.refresh().await.is_err());
        // Then the previous catalog and conditional request remain available.
        assert!(Arc::ptr_eq(&original, &client.current().unwrap()));
    }
    fixture.control("").await;
    assert!(Arc::ptr_eq(&original, &client.refresh().await.unwrap()));
    assert_eq!(
        fixture.stats().await[PATHS[4]],
        json!({"requests":5,"notModified":1})
    );
    assert!(client
        .fetch_model("openai/nonexistent")
        .await
        .unwrap_err()
        .to_string()
        .contains("404"));
    assert!(client.fetch_model("noncanonical").await.is_err());
    assert!(client.fetch_provider("..").await.is_err());
}

#[tokio::test]
async fn user_can_cancel_one_subscriber_and_use_timeouts() {
    // Given two tasks waiting for the same HTTP response.
    let fixture = Fixture::new("rust-cancel");
    let client = Arc::new(fixture.client());
    fixture.control("hold").await;
    let first = tokio::spawn({
        let client = client.clone();
        async move { client.fetch_model(MODEL).await }
    });
    // When one subscriber cancels after the shared request reaches the server.
    let (survivor, ()) = tokio::join!(client.fetch_model(MODEL), async {
        fixture.wait(1).await;
        first.abort();
        assert!(first.await.unwrap_err().is_cancelled());
        fixture.control("").await;
    });
    // Then the other subscriber receives the response without another request.
    assert_eq!(survivor.unwrap().id, MODEL);
    assert_eq!(
        fixture.stats().await[PATHS[0]],
        json!({"requests":1,"notModified":0})
    );

    fixture.control("hold").await;
    let timed = Client::new(&fixture.base, Duration::from_millis(50)).unwrap();
    assert!(timed.fetch_index().await.is_err());
    let lone = tokio::spawn({
        let client = client.clone();
        async move { client.fetch_provider("openai").await }
    });
    fixture.wait(1).await;
    lone.abort();
    assert!(lone.await.unwrap_err().is_cancelled());
    fixture.control("").await;
    assert_eq!(client.fetch_provider("openai").await.unwrap().id, "openai");
}

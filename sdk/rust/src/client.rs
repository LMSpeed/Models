use crate::{
    check_version, Catalog, ModelCard, Models, ModelsError, Provider, ProviderIndex, Record,
    DEFAULT_URL,
};
use reqwest::header::{HeaderValue, ETAG, IF_NONE_MATCH};
use reqwest::{StatusCode, Url};
use std::collections::HashMap;
use std::future::{poll_fn, Future};
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::task::{Context, Poll, Wake, Waker};
use std::time::Duration;

type Result<T> = std::result::Result<T, ModelsError>;
type Answer<T> = Result<Arc<T>>;
type Work<T> = Pin<Box<dyn Future<Output = Answer<T>> + Send>>;
type Waiters = Mutex<HashMap<usize, Waker>>;

// The transport future can be polled by any subscriber. Its waker fans out to
// all current subscribers, so dropping the task that last polled it is safe.
struct Notify(Weak<Waiters>);

impl Wake for Notify {
    fn wake(self: Arc<Self>) {
        if let Some(waiters) = self.0.upgrade() {
            let wakers = std::mem::take(&mut *waiters.lock().unwrap());
            for waker in wakers.into_values() {
                waker.wake();
            }
        }
    }
}

enum State<T> {
    Pending(Work<T>),
    Ready(Answer<T>),
}

struct Flight<T> {
    state: Mutex<State<T>>,
    waiters: Arc<Waiters>,
    next: AtomicUsize,
    waker: Waker,
}

impl<T> Flight<T> {
    fn new(work: Work<T>) -> Self {
        let waiters = Arc::new(Mutex::new(HashMap::new()));
        let waker = Waker::from(Arc::new(Notify(Arc::downgrade(&waiters))));
        Self {
            state: Mutex::new(State::Pending(work)),
            waiters,
            next: AtomicUsize::new(0),
            waker,
        }
    }

    async fn wait(&self) -> Answer<T> {
        struct Subscription<'a>(&'a Waiters, usize);
        impl Drop for Subscription<'_> {
            fn drop(&mut self) {
                self.0.lock().unwrap().remove(&self.1);
            }
        }
        let subscription = Subscription(&self.waiters, self.next.fetch_add(1, Ordering::Relaxed));
        poll_fn(|cx| {
            let mut state = self.state.lock().unwrap();
            let work = match &mut *state {
                State::Ready(value) => return Poll::Ready(value.clone()),
                State::Pending(work) => work,
            };
            self.waiters
                .lock()
                .unwrap()
                .insert(subscription.1, cx.waker().clone());
            let Poll::Ready(result) = work.as_mut().poll(&mut Context::from_waker(&self.waker))
            else {
                return Poll::Pending;
            };
            *state = State::Ready(result.clone());
            drop(state);
            self.waker.wake_by_ref();
            Poll::Ready(result)
        })
        .await
    }
}

struct Cache<T> {
    value: Arc<T>,
    etag: Option<HeaderValue>,
}

struct Endpoint<T> {
    cached: Option<Cache<T>>,
    flight: Weak<Flight<T>>,
}

impl<T> Default for Endpoint<T> {
    fn default() -> Self {
        Self {
            cached: None,
            flight: Weak::new(),
        }
    }
}

type Slot<T> = Arc<Mutex<Endpoint<T>>>;
type Resources<T> = Mutex<HashMap<String, Slot<T>>>;

fn resource<T>(resources: &Resources<T>, id: &str) -> Slot<T> {
    resources
        .lock()
        .unwrap()
        .entry(id.into())
        .or_default()
        .clone()
}

pub struct Client {
    base_url: String,
    http: reqwest::Client,
    full: Slot<Catalog>,
    models: Slot<Models>,
    index: Slot<ProviderIndex>,
    providers: Resources<Provider>,
    cards: Resources<ModelCard>,
}

impl Default for Client {
    fn default() -> Self {
        Self::new(DEFAULT_URL, Duration::from_secs(30)).expect("default client configuration")
    }
}

impl Client {
    pub fn new(base_url: impl Into<String>, timeout: Duration) -> Result<Self> {
        let base_url = base_url.into().trim_end_matches('/').to_owned();
        resource_url(&base_url, &[])?;
        Ok(Self {
            base_url,
            http: reqwest::Client::builder().timeout(timeout).build()?,
            full: Slot::default(),
            models: Slot::default(),
            index: Slot::default(),
            providers: Resources::default(),
            cards: Resources::default(),
        })
    }

    pub fn current(&self) -> Option<Arc<Catalog>> {
        self.full
            .lock()
            .unwrap()
            .cached
            .as_ref()
            .map(|cache| cache.value.clone())
    }

    async fn load<T: Send + Sync + 'static>(
        &self,
        slot: &Slot<T>,
        path: &[&str],
        decode: impl FnOnce(&[u8]) -> Result<T> + Send + 'static,
    ) -> Answer<T> {
        let url = resource_url(&self.base_url, path)?;
        let flight = {
            let mut endpoint = slot.lock().unwrap();
            if let Some(flight) = endpoint.flight.upgrade() {
                flight
            } else {
                let mut request = self.http.get(url);
                let previous = endpoint.cached.as_ref().map(|cache| cache.value.clone());
                if let Some(etag) = endpoint
                    .cached
                    .as_ref()
                    .and_then(|cache| cache.etag.clone())
                {
                    request = request.header(IF_NONE_MATCH, etag);
                }
                let slot = Arc::downgrade(slot);
                let work = async move {
                    let result = async {
                        let response = request.send().await?;
                        let status = response.status();
                        if status == StatusCode::NOT_MODIFIED {
                            return previous.map(|value| (value, None)).ok_or_else(|| {
                                ModelsError("304 without a cached response".into())
                            });
                        }
                        if !status.is_success() {
                            return Err(ModelsError(format!("catalog HTTP {status}")));
                        }
                        let etag = response.headers().get(ETAG).cloned();
                        let value = Arc::new(decode(&response.bytes().await?)?);
                        Ok((value.clone(), Some(Cache { value, etag })))
                    }
                    .await;
                    if let Some(slot) = slot.upgrade() {
                        let mut endpoint = slot.lock().unwrap();
                        if let Ok((_, Some(cache))) = &result {
                            endpoint.cached = Some(Cache {
                                value: cache.value.clone(),
                                etag: cache.etag.clone(),
                            });
                        }
                        endpoint.flight = Weak::new();
                    }
                    result.map(|(value, _)| value)
                };
                let flight = Arc::new(Flight::new(Box::pin(work)));
                endpoint.flight = Arc::downgrade(&flight);
                flight
            }
        };
        flight.wait().await
    }

    /// Fetches the full normalized catalog and resolves provider models.
    /// Dropping this future cancels the caller; the transport is dropped
    /// when its last subscriber is gone.
    pub async fn refresh(&self) -> Answer<Catalog> {
        let base = self.base_url.clone();
        self.load(&self.full, &["v2", "api.json"], move |raw| {
            Catalog::from_slice(raw, &base)
        })
        .await
    }

    pub async fn fetch_models(&self) -> Answer<Models> {
        self.load(&self.models, &["v2", "models.json"], |raw| {
            let data: Models = serde_json::from_slice(raw)?;
            check_version(data.schema_version)?;
            Ok(data)
        })
        .await
    }

    pub async fn fetch_index(&self) -> Answer<ProviderIndex> {
        self.load(&self.index, &["v2", "index.json"], |raw| {
            let data: ProviderIndex = serde_json::from_slice(raw)?;
            check_version(data.schema_version)?;
            Ok(data)
        })
        .await
    }

    pub async fn fetch_provider(&self, id: &str) -> Answer<Provider> {
        check_segment(id)?;
        let key = id.to_owned();
        self.load(
            &resource(&self.providers, id),
            &["v2", "providers", &format!("{id}.json")],
            move |raw| {
                let data: Provider = serde_json::from_slice(raw)?;
                check_shard(&data.fields, &data.id, &key)?;
                Ok(data)
            },
        )
        .await
    }

    pub async fn fetch_model(&self, id: &str) -> Answer<ModelCard> {
        let (developer, model) = id
            .split_once('/')
            .ok_or_else(|| ModelsError("expected developer/model canonical ID".into()))?;
        check_segment(developer)?;
        check_segment(model)?;
        let key = id.to_owned();
        self.load(
            &resource(&self.cards, id),
            &["v2", "models", developer, &format!("{model}.json")],
            move |raw| {
                let data: ModelCard = serde_json::from_slice(raw)?;
                check_shard(&data.fields, &data.id, &key)?;
                Ok(data)
            },
        )
        .await
    }
}

pub(crate) fn resource_url(base: &str, path: &[&str]) -> Result<Url> {
    let mut url = Url::parse(base).map_err(|error| ModelsError(error.to_string()))?;
    url.path_segments_mut()
        .map_err(|_| ModelsError("expected a base URL with a path".into()))?
        .pop_if_empty()
        .extend(path);
    Ok(url)
}

pub(crate) fn check_segment(value: &str) -> Result<()> {
    if value.is_empty() || value == "." || value == ".." || value.contains('/') {
        return Err(ModelsError("expected a single URL path segment".into()));
    }
    Ok(())
}

fn check_shard(fields: &Record, id: &str, expected: &str) -> Result<()> {
    if fields
        .get("schemaVersion")
        .is_some_and(|value| value.as_u64() != Some(u64::from(crate::SCHEMA_VERSION)))
    {
        return Err(ModelsError("expected schemaVersion 2".into()));
    }
    if id != expected {
        return Err(ModelsError(format!("expected shard {expected}")));
    }
    Ok(())
}

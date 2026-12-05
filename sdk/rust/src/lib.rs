//! On-demand access to the LMSpeed v2 model catalog.

mod client;
mod types;

pub use client::Client;
pub use types::*;

use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};
use std::fmt;

pub const VERSION: &str = "0.2.0";
pub const SCHEMA_VERSION: u32 = 2;
pub const DEFAULT_URL: &str = "https://models.lmspeed.net";

#[derive(Clone, Debug)]
pub struct ModelsError(String);

impl fmt::Display for ModelsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

impl std::error::Error for ModelsError {}

impl From<reqwest::Error> for ModelsError {
    fn from(error: reqwest::Error) -> Self {
        Self(error.to_string())
    }
}

impl From<serde_json::Error> for ModelsError {
    fn from(error: serde_json::Error) -> Self {
        Self(error.to_string())
    }
}

#[derive(Deserialize)]
struct NormalizedProvider {
    #[serde(default)]
    shared: Vec<Record>,
    models: HashMap<String, Record>,
    #[serde(flatten)]
    fields: Record,
}

#[derive(Debug)]
pub struct Catalog {
    pub data: Models,
    pub providers: HashMap<String, Provider>,
    base_url: String,
    names: HashMap<String, Vec<String>>,
}

impl Catalog {
    pub fn from_json(raw: &str) -> Result<Self, ModelsError> {
        Self::from_slice(raw.as_bytes(), DEFAULT_URL)
    }

    pub fn from_json_with_base(raw: &str, base_url: &str) -> Result<Self, ModelsError> {
        Self::from_slice(raw.as_bytes(), base_url)
    }

    fn from_slice(raw: &[u8], base_url: &str) -> Result<Self, ModelsError> {
        #[derive(Deserialize)]
        struct Document {
            #[serde(flatten)]
            data: Models,
            providers: HashMap<String, NormalizedProvider>,
        }
        let Document { data, providers } = serde_json::from_slice(raw)?;
        check_version(data.schema_version)?;
        let mut names: HashMap<String, BTreeSet<String>> = HashMap::new();
        for (key, id) in data.models.keys().map(|id| (id, id)).chain(&data.aliases) {
            if let Some((_, name)) = key.split_once('/') {
                names.entry(name.into()).or_default().insert(id.clone());
            }
        }
        let providers = providers
            .into_iter()
            .map(|(id, provider)| {
                let models = provider
                    .models
                    .iter()
                    .map(|(key, entry)| {
                        Ok((
                            key.clone(),
                            resolve_provider_model(&data, &id, &provider, key, entry)?,
                        ))
                    })
                    .collect::<Result<_, ModelsError>>()?;
                Ok((
                    id.clone(),
                    Provider {
                        id,
                        models,
                        fields: provider.fields,
                    },
                ))
            })
            .collect::<Result<_, ModelsError>>()?;
        Ok(Self {
            data,
            providers,
            base_url: base_url.trim_end_matches('/').into(),
            names: names
                .into_iter()
                .map(|(key, ids)| (key, ids.into_iter().collect()))
                .collect(),
        })
    }

    pub fn resolve_model_id(&self, value: &str, namespace: Option<&str>) -> Resolution<'_> {
        if let Some((id, _)) = self.data.models.get_key_value(value) {
            return Resolution::Resolved(id);
        }
        let namespace = namespace.filter(|name| !name.is_empty());
        let scoped;
        let key = if let Some(namespace) = namespace {
            scoped = format!("{namespace}/{value}");
            &scoped
        } else {
            value
        };
        if let Some((id, _)) = self.data.models.get_key_value(key) {
            return Resolution::Resolved(id);
        }
        if let Some(id) = self.data.aliases.get(key) {
            return Resolution::Resolved(id);
        }
        if namespace.is_none() {
            if let Some(ids) = self.names.get(key) {
                return match ids.as_slice() {
                    [id] => Resolution::Resolved(id),
                    ids => Resolution::Ambiguous(ids),
                };
            }
        }
        Resolution::NotFound
    }

    pub fn get_model(&self, value: &str, namespace: Option<&str>) -> Option<&Model> {
        match self.resolve_model_id(value, namespace) {
            Resolution::Resolved(id) => self.data.models.get(id),
            _ => None,
        }
    }

    pub fn get_provider(&self, id: &str) -> Option<&Provider> {
        self.providers.get(id)
    }

    pub fn get_provider_model(&self, provider_id: &str, model_id: &str) -> Option<&ProviderModel> {
        self.get_provider(provider_id)?.models.get(model_id)
    }

    pub fn filter_models(&self, filter: Filter<'_>) -> Vec<&Model> {
        self.data
            .models
            .iter()
            .filter(|(id, model)| {
                let developer = id.split_once('/').map(|(developer, _)| developer);
                let modalities = model.get("modalities").and_then(Value::as_object);
                filter
                    .model_type
                    .is_none_or(|kind| model.get("type").and_then(Value::as_str) == Some(kind))
                    && filter.status.is_none_or(|status| {
                        model.get("status").and_then(Value::as_str) == Some(status)
                    })
                    && filter
                        .input
                        .is_none_or(|input| contains(modalities, "input", input))
                    && filter
                        .output
                        .is_none_or(|output| contains(modalities, "output", output))
                    && filter.developer_id.is_none_or(|id| developer == Some(id))
            })
            .map(|(_, model)| model)
            .collect()
    }

    pub fn icon_url(&self, icon: &str) -> Result<String, ModelsError> {
        client::check_segment(icon)?;
        Ok(client::resource_url(&self.base_url, &["v2", "logos", &format!("{icon}.svg")])?.into())
    }
}

fn contains(modalities: Option<&Record>, key: &str, value: &str) -> bool {
    modalities
        .and_then(|fields| fields.get(key))
        .and_then(Value::as_array)
        .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(value)))
}

fn check_version(version: u32) -> Result<(), ModelsError> {
    if version != SCHEMA_VERSION {
        return Err(ModelsError("expected schemaVersion 2".into()));
    }
    Ok(())
}

fn omit(record: &mut Record, path: &str) {
    if let Some((key, rest)) = path.split_once('.') {
        if let Some(child) = record.get_mut(key).and_then(Value::as_object_mut) {
            omit(child, rest);
            if child.is_empty() {
                record.shift_remove(key);
            }
        }
    } else if !path.is_empty() {
        record.shift_remove(path);
    }
}

fn matching_tag(previous: &Record, override_: &Record, key: &str) -> bool {
    override_.get(key).is_none_or(|value| {
        !value.is_object() && !value.is_array() && previous.get(key) == Some(value)
    })
}

fn merge(base: &mut Record, overrides: Record) {
    for (key, value) in overrides {
        match (base.get_mut(&key).and_then(Value::as_object_mut), value) {
            (Some(previous), Value::Object(fields))
                if matching_tag(previous, &fields, "supported")
                    && matching_tag(previous, &fields, "type") =>
            {
                merge(previous, fields);
            }
            (_, value) => {
                base.insert(key, value);
            }
        }
    }
}

fn first_protocol(protocols: &Record) -> Option<&str> {
    protocols
        .keys()
        .filter_map(|name| {
            let index = name.parse::<u32>().ok()?;
            (index < u32::MAX && index.to_string() == *name).then_some((index, name.as_str()))
        })
        .min()
        .map(|(_, name)| name)
        .or_else(|| protocols.keys().next().map(String::as_str))
}

fn resolve_provider_model(
    data: &Models,
    provider_id: &str,
    provider: &NormalizedProvider,
    id: &str,
    entry: &Record,
) -> Result<ProviderModel, ModelsError> {
    let base = entry
        .get("model")
        .and_then(Value::as_str)
        .and_then(|id| data.models.get(id));
    let mut result = base.cloned().unwrap_or_default();
    result.shift_remove("schema");
    let mut overrides = Record::new();
    if let Some(refs) = entry.get("shared").and_then(Value::as_array) {
        for reference in refs {
            let fields = reference
                .as_u64()
                .and_then(|index| usize::try_from(index).ok())
                .and_then(|index| provider.shared.get(index))
                .ok_or_else(|| {
                    ModelsError(format!(
                        "invalid shared override {reference} for {provider_id}/{id}"
                    ))
                })?;
            overrides.extend(fields.clone());
        }
    }
    overrides.extend(
        entry
            .iter()
            .filter(|(key, _)| {
                !matches!(
                    key.as_str(),
                    "schema" | "provider_model_id" | "omit" | "shared"
                )
            })
            .map(|(key, value)| (key.clone(), value.clone())),
    );
    if let Some(paths) = entry.get("omit").and_then(Value::as_array) {
        for path in paths.iter().filter_map(Value::as_str) {
            omit(&mut result, path);
        }
    }
    let name = inherited_string(&overrides, base, "name")
        .unwrap_or(id)
        .to_owned();
    let model_type = inherited_string(&overrides, base, "type")
        .unwrap_or("chat")
        .to_owned();
    merge(&mut result, overrides);
    result.insert("id".into(), id.into());
    result.insert("name".into(), name.into());
    result.insert("type".into(), model_type.into());
    if let Some(protocols) = result.get_mut("api").and_then(Value::as_object_mut) {
        for fields in protocols.values_mut() {
            let api = fields
                .as_object_mut()
                .ok_or_else(|| ModelsError("expected API object".into()))?;
            protocol_defaults(&provider.fields, api);
        }
        let protocol = first_protocol(protocols).map(Value::from);
        if result.get("recommended_api").is_none_or(Value::is_null) {
            if let Some(protocol) = protocol {
                result.insert("recommended_api".into(), protocol);
            }
        }
    }
    Ok(result)
}

fn inherited_string<'a>(
    overrides: &'a Record,
    base: Option<&'a Record>,
    key: &str,
) -> Option<&'a str> {
    overrides
        .get(key)
        .and_then(Value::as_str)
        .or_else(|| base?.get(key)?.as_str())
}

fn protocol_defaults(provider: &Record, api: &mut Record) {
    let sdk = api.shift_remove("sdk");
    let hints = sdk.as_ref().and_then(Value::as_object);
    let npm = provider.get("npm").and_then(Value::as_str);
    let aisdk = hints
        .and_then(|h| h.get("aisdk"))
        .and_then(Value::as_str)
        .or(npm);
    let opencodeai = hints
        .and_then(|h| h.get("opencodeai"))
        .and_then(Value::as_str)
        .or_else(|| {
            if aisdk == npm {
                provider.get("opencodeai").and_then(Value::as_str)
            } else {
                None
            }
        });
    if api.get("base_url").is_none_or(Value::is_null) {
        if let Some(url) = provider.get("api") {
            api.insert("base_url".into(), url.clone());
        }
    }
    let sdk: Record = [("aisdk", aisdk), ("opencodeai", opencodeai)]
        .into_iter()
        .filter_map(|(key, value)| {
            value
                .filter(|name| !name.is_empty() && *name != "none")
                .map(|name| (key.into(), name.into()))
        })
        .collect();
    if !sdk.is_empty() {
        api.insert("sdk".into(), sdk.into());
    }
}

use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::HashMap;

/// Open JSON fields. Enum values and protocol names remain strings.
pub type Record = Map<String, Value>;
pub type Model = Record;
pub type ProviderModel = Record;

#[derive(Debug, Deserialize)]
pub struct ModelCard {
    pub id: String,
    pub providers: Vec<String>,
    #[serde(flatten)]
    pub fields: Record,
}

#[derive(Debug, Deserialize)]
pub struct Provider {
    pub id: String,
    pub models: HashMap<String, ProviderModel>,
    #[serde(flatten)]
    pub fields: Record,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Models {
    pub schema_version: u32,
    pub build_hash: Option<String>,
    pub counts: Record,
    pub developers: HashMap<String, Record>,
    pub models: HashMap<String, Model>,
    pub aliases: HashMap<String, String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderIndex {
    pub schema_version: u32,
    pub build_hash: Option<String>,
    pub providers: HashMap<String, Record>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Resolution<'a> {
    Resolved(&'a str),
    Ambiguous(&'a [String]),
    NotFound,
}

#[derive(Default)]
pub struct Filter<'a> {
    pub model_type: Option<&'a str>,
    pub status: Option<&'a str>,
    pub input: Option<&'a str>,
    pub output: Option<&'a str>,
    pub developer_id: Option<&'a str>,
}

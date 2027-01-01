//! Display values for a local desktop. None of these values authorize an action.

use crate::{AgentProgram, AgentUsage};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// The base engine also keeps its own section.
pub const MAX_DISPLAY_PEERS: usize = 64;
pub const MAX_RECENT: usize = 20;

/// Maximum encoded size of the first answer to a window, in bytes.
pub const MAX_DISPLAY_BOOTSTRAP: usize = 1024 * 1024;

/// The saved engines whose rows the desktop can show, in addition to the base.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ReadDisplay {
    pub sources: Vec<String>,
    /// Without a view, return all values of the requested sources.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<DisplayView>,
}

/// A local desktop can ask for a bounded subset before decoding the values.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum DisplayView {
    Version,
    Window {
        current: Option<String>,
        sharing: bool,
        inventory: bool,
    },
    Engines,
    Workspaces,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DisplayVersion {
    pub epoch: String,
    pub revision: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct DisplaySnapshot {
    pub version: DisplayVersion,
    pub entries: Vec<DisplayEntry>,
    /// Local readings for the first frame of a local window. Never published.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schemars(length(max = 3))]
    pub usage: Vec<AgentUsage>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct DisplayEntry {
    pub engine: Option<String>,
    pub revision: u64,
    pub value: DisplaySlice,
}

/// The version at the start of the read, before the engine answered.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PublishDisplay {
    pub at: DisplayVersion,
    pub engine: Option<String>,
    pub value: DisplaySlice,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct InvalidateDisplay {
    pub at: DisplayVersion,
    pub scope: DisplayScope,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum DisplayScope {
    Sharing,
    Peers,
    Engine { engine: Option<String> },
    Workspace { engine: Option<String>, key: String },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(
    tag = "kind",
    content = "data",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum DisplaySlice {
    Workspaces(Vec<DisplayWorkspace>),
    Reachability(Reachability),
    Facts(DisplayFacts),
    Profiles(Vec<DisplayProfile>),
    Access(DisplayAccess),
    Sharing(Vec<DisplayShare>),
    Inventory(DisplayInventory),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Reachability {
    Online,
    Offline,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DisplayWorkspace {
    pub key: String,
    pub name: String,
    pub file: Option<String>,
    pub terminals: Option<u32>,
    /// Only for a local workspace. Remote draft counts belong to the app.
    pub drafts: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DisplayFacts {
    pub engine_version: Option<String>,
    pub build_label: Option<String>,
    pub protocol: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DisplayProfile {
    pub name: String,
    pub default: bool,
}

/// Local display only. No address, device identifier, grant or error.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DisplayAccess {
    pub managed: bool,
    pub enabled: bool,
    pub peers: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DisplayShare {
    pub key: String,
    pub name: String,
    pub file: Option<String>,
    pub status: DisplayShareStatus,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum DisplayShareStatus {
    Shared,
    Hidden,
    NotShared,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DisplayInventory {
    pub programs: Vec<AgentProgram>,
    pub files: Vec<String>,
    pub plugins: Vec<DisplayPlugin>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DisplayPlugin {
    pub command: String,
    pub installed: bool,
    pub version: Option<String>,
    pub bundled: bool,
    pub reference: String,
    pub legacy: bool,
    pub conflict: bool,
}

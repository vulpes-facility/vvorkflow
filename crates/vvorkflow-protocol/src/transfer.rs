//! Remote Explorer transfers. Each path is relative to one open worktree.
//! Counts of bytes use decimal text so that a JSON client never rounds them.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

pub const TRANSFER_ENTRIES: usize = 100_000;
pub const TRANSFER_DEPTH: usize = 64;
pub const TRANSFER_PAGE: usize = 128;
pub const SMALL_FILE: u32 = 16 * 1024;
pub const SMALL_BATCH: usize = 64;

/// Inspect the entry itself, or a page of its children. The cursor belongs
/// to this connection and this folder, and each page consumes its cursor.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TransferList {
    pub worktree: String,
    pub path: String,
    pub children: bool,
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TransferPage {
    pub items: Vec<TransferItem>,
    pub cursor: Option<String>,
}

/// A name is one component. The client never uses a skipped name as a path.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TransferItem {
    File { name: String, size: String },
    Folder { name: String },
    Skipped { name: String, reason: String },
}

/// The first read starts at zero with no revision. Further reads must use
/// the returned revision and the next byte, on the same connection.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TransferRead {
    pub worktree: String,
    pub path: String,
    pub offset: String,
    pub length: u32,
    pub revision: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TransferPart {
    pub size: String,
    pub revision: String,
    pub data: String,
}

/// Results are in request order. A change or an error fails only its file.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TransferReadSmall {
    pub worktree: String,
    pub sources: Vec<SmallSource>,
}

/// A listing supplies the length. A file that grew cannot expand the batch.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct SmallSource {
    pub path: String,
    pub size: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct TransferFiles {
    pub reads: Vec<SmallRead>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SmallRead {
    File { data: String },
    Failed { reason: String },
}

/// Stop a directory cursor or a file read before its end.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct TransferAbortRead {
    pub worktree: String,
    pub token: String,
}

/// Create an incomplete file. Only the three Unix execute bits can cross.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct TransferBegin {
    pub worktree: String,
    pub path: String,
    pub size: String,
    pub execute: u16,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct TransferStarted {
    pub upload: String,
    /// The actual temporary leaf for a report after a lost connection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
}

/// Data is Base64. The offset is the next byte in decimal text.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct TransferWrite {
    pub worktree: String,
    pub upload: String,
    pub offset: String,
    pub data: String,
}

/// Only a name conflict permits another commit with a new leaf.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct TransferCommit {
    pub worktree: String,
    pub upload: String,
    pub name: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct TransferAbort {
    pub worktree: String,
    pub upload: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct TransferPutSmall {
    pub worktree: String,
    pub files: Vec<SmallPut>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct SmallPut {
    pub path: String,
    pub data: String,
    pub execute: u16,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct TransferWritten {
    pub writes: Vec<SmallWrite>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SmallWrite {
    Stored,
    Failed { error: crate::EngineError },
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Request, Response};

    #[test]
    fn transfer_numbers_do_not_round_and_the_answers_keep_their_kind() {
        let first = Request::TransferRead(TransferRead {
            worktree: "/root".into(),
            path: "그림/파일.png".into(),
            offset: (u64::MAX - 1).to_string(),
            length: 1,
            revision: Some("r".into()),
        });
        let json = serde_json::to_value(first).unwrap();
        assert_eq!(json["method"], "transfer.read");
        assert_eq!(json["params"]["offset"], "18446744073709551614");
        for response in [
            Response::TransferPart(TransferPart {
                size: u64::MAX.to_string(),
                revision: "r".into(),
                data: "AA==".into(),
            }),
            Response::TransferFiles(TransferFiles { reads: vec![] }),
            Response::TransferStarted(TransferStarted {
                upload: "id".into(),
                part: Some("파일.png.part".into()),
            }),
            Response::TransferWritten(TransferWritten {
                writes: vec![
                    SmallWrite::Stored,
                    SmallWrite::Failed {
                        error: crate::EngineError::conflict("Name in use."),
                    },
                ],
            }),
            Response::TransferPage(TransferPage {
                items: vec![TransferItem::Skipped {
                    name: ".git".into(),
                    reason: "Git data".into(),
                }],
                cursor: None,
            }),
        ] {
            let text = serde_json::to_string(&response).unwrap();
            assert_eq!(serde_json::from_str::<Response>(&text).unwrap(), response);
        }
    }
}

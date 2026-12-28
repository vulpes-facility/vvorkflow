//! The journal of a JSON value that its owner writes again after each small
//! change, such as the state of a workspace with its drafts
//! (`docs/architecture/workspaces.md`, "Workspace backups").
//!
//! The file of the value keeps the whole value with the number of its
//! generation, and a journal beside it keeps the changes since that file, one
//! record for each save. So a save writes and syncs only what changed, and a
//! compaction writes the whole value again from time to time, with a new
//! journal. A save that returns is on the disk, and a stop during a save
//! leaves the value of the last save that returned: a record counts only
//! with its end, and only in the journal of the generation of the file.
//!
//! The engine and the app core keep their files in different folders through
//! different file APIs, so each one gives its folder as a [`Folder`].

use std::io::{self, Read};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The most records in a journal: the save after them compacts, so that a
/// read applies at most this many records.
const RECORDS: usize = 64;

/// The size that a journal can have also when its value is smaller.
const JOURNAL: u64 = 1024 * 1024;

/// The most bytes of values that a process keeps for its journals. It keeps
/// the value of its last write also when that value is larger.
const CACHE: u64 = 16 * 1024 * 1024;

/// A string of at least this many bytes changes by a splice; a shorter
/// string is set again.
const SPLICE: usize = 64;

/// The field of the file of a value with the generation of its journal.
const GENERATION: &str = "journal";

/// The bytes that the field [`GENERATION`] can add to the file of a value.
const FIELD: u64 = 64;

/// A folder of files of values: the port that the engine and the app core
/// implement with their own file APIs.
pub trait Folder {
    /// The bytes of the file `name`, or none when it is missing. Fails when
    /// the file has more than `limit` bytes.
    fn read(&self, name: &str, limit: u64) -> io::Result<Option<Vec<u8>>>;
    /// Puts `bytes` in the place of the file `name` at once, synced to the
    /// disk, also when the folder is not there yet.
    fn replace(&self, name: &str, bytes: &[u8]) -> io::Result<()>;
    /// Adds `bytes` at the end of the file `name`, which is there, and syncs
    /// its data to the disk.
    fn append(&self, name: &str, bytes: &[u8]) -> io::Result<()>;
}

/// The name of the journal of the file `name`.
pub fn journal_name(name: &str) -> String {
    format!("{name}.journal")
}

/// Reads at most `limit` bytes of `file`, and fails when it has more.
pub fn read_at_most(file: impl Read, limit: u64) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.take(limit.saturating_add(1)).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::new(
            io::ErrorKind::FileTooLarge,
            format!("The file has more than {limit} bytes."),
        ));
    }
    Ok(bytes)
}

/// The journals of one folder in one process, with the last values that the
/// process wrote, so that a save compares the new value with the last one
/// and reads no file. The owner of the folder MUST be its only writer.
pub struct Journals {
    /// The most bytes of a value as JSON.
    limit: u64,
    /// The last values, the last used first.
    kept: Mutex<Vec<(String, Kept)>>,
}

/// The last value of a file and the state of its journal on the disk.
struct Kept {
    value: Value,
    /// The bytes of the value as JSON.
    size: u64,
    /// The generation of the next compaction: above the generation of the
    /// file and of the journal on the disk, so that an old journal never
    /// counts for a new file.
    next: u64,
    /// The bytes and the records of the journal of the file.
    journal: u64,
    records: usize,
    /// Whether the journal on the disk belongs to the file and ends with a
    /// whole record, so that a new record can follow.
    open: bool,
}

/// The first line of a journal: the generation of its file.
#[derive(Serialize, Deserialize)]
struct Header {
    journal: u64,
}

/// One step of the path of a part of a value: a field or an item.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
enum Step {
    Item(usize),
    Field(String),
}

/// One change of a record.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Change {
    /// Sets the part at `path`: a field, or an item that is there.
    Set { path: Vec<Step>, value: Value },
    /// Removes the field at `path`.
    Remove { path: Vec<Step> },
    /// Replaces `delete` bytes at byte `at` of the string at `path`.
    Splice {
        path: Vec<Step>,
        at: usize,
        delete: usize,
        insert: String,
    },
    /// Replaces `delete` items at `at` of the array at `path`.
    Items {
        path: Vec<Step>,
        at: usize,
        delete: usize,
        insert: Vec<Value>,
    },
}

/// The number of bytes of `value` as JSON, with no copy of it.
pub fn encoded_len(value: &Value) -> u64 {
    struct Count(u64);
    impl io::Write for Count {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0 += bytes.len() as u64;
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut count = Count(0);
    // A value always serializes.
    let _ = serde_json::to_writer(&mut count, value);
    count.0
}

fn invalid(error: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error.to_string())
}

impl Journals {
    /// The journals of values of at most `limit` bytes as JSON.
    pub fn new(limit: u64) -> Self {
        Self {
            limit,
            kept: Mutex::default(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Vec<(String, Kept)>> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The value of the file `name` with the records of its journal, or none
    /// when the file is missing. Fails when the file cannot be read or is not
    /// JSON. A journal that cannot be read gives the value of the file.
    pub fn read(&self, folder: &dyn Folder, name: &str) -> io::Result<Option<Value>> {
        if let Some((_, kept)) = self.lock().iter().find(|(file, _)| file == name) {
            return Ok(Some(kept.value.clone()));
        }
        Ok(self.load(folder, name)?.map(|kept| kept.value))
    }

    /// Keeps `value`, a JSON object, as the value of the file `name`: a
    /// record of what changed at the end of its journal, or else the whole
    /// value with a new journal. A value equal to the last one writes
    /// nothing. Refuses a value of more than the limit
    /// (`io::ErrorKind::FileTooLarge`).
    pub fn write(&self, folder: &dyn Folder, name: &str, value: Value) -> io::Result<()> {
        let size = encoded_len(&value);
        if size > self.limit {
            return Err(io::Error::new(
                io::ErrorKind::FileTooLarge,
                format!("The value has more than {} bytes.", self.limit),
            ));
        }
        if !value.is_object() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "The value is not an object.",
            ));
        }
        let mut cache = self.lock();
        let last = match cache.iter().position(|(file, _)| file == name) {
            Some(at) => Some(cache.remove(at).1),
            // A file that cannot be read gets a new one.
            None => self.load(folder, name).ok().flatten(),
        };
        let next = match &last {
            Some(last) => last.next,
            None => self
                .header(folder, name)
                .map_or(1, |generation| generation + 1),
        };
        if let Some(mut last) = last {
            let changes = diff(&last.value, &value);
            if changes.is_empty() {
                self.remember(&mut cache, folder, name, last);
                return Ok(());
            }
            let mut record = serde_json::to_vec(&changes).map_err(invalid)?;
            record.push(b'\n');
            let length = record.len() as u64;
            if last.open
                && last.records < RECORDS
                && last.journal + length <= size.max(JOURNAL)
                && length * 2 <= size
            {
                // A failed append leaves the journal unknown, so the next
                // save reads the files again.
                folder.append(&journal_name(name), &record)?;
                last.value = value;
                last.size = size;
                last.journal += length;
                last.records += 1;
                self.remember(&mut cache, folder, name, last);
                return Ok(());
            }
        }
        let mut kept = Kept {
            value,
            size,
            next,
            journal: 0,
            records: 0,
            open: false,
        };
        whole(folder, name, &mut kept)?;
        self.remember(&mut cache, folder, name, kept);
        Ok(())
    }

    /// Writes the whole value of each file whose journal has records, so that
    /// a reader that knows only the file, such as a process of an earlier
    /// version, reads the last value. The owner calls it when it stops, when
    /// it gives its folder to another process, and when it closes the
    /// workspace of a file. Gives the first failure, after it tried each
    /// file.
    pub fn compact(&self, folder: &dyn Folder) -> io::Result<()> {
        self.compact_where(folder, |_| true)
    }

    /// Writes the whole value of the file `name`, as [`Journals::compact`].
    pub fn compact_file(&self, folder: &dyn Folder, name: &str) -> io::Result<()> {
        self.compact_where(folder, |file| file == name)
    }

    fn compact_where(&self, folder: &dyn Folder, chosen: impl Fn(&str) -> bool) -> io::Result<()> {
        let mut result = Ok(());
        for (name, kept) in self.lock().iter_mut() {
            if kept.records > 0
                && chosen(name)
                && let Err(error) = whole(folder, name, kept)
                && result.is_ok()
            {
                result = Err(error);
            }
        }
        result
    }

    /// Keeps `kept` as the last used value. A value that the cache forgets
    /// gets its whole file first when its journal has records, so that each
    /// file that the cache does not keep is whole.
    fn remember(
        &self,
        cache: &mut Vec<(String, Kept)>,
        folder: &dyn Folder,
        name: &str,
        kept: Kept,
    ) {
        for (name, mut gone) in remember(cache, name, kept) {
            if gone.records > 0 {
                let _ = whole(folder, &name, &mut gone);
            }
        }
    }

    /// Forgets the last value of the file `name`, after its owner deletes it.
    pub fn forget(&self, name: &str) {
        self.lock().retain(|(file, _)| file != name);
    }

    /// The bytes that the journal of a value can have.
    fn journal_limit(&self) -> u64 {
        self.limit.max(JOURNAL) + FIELD
    }

    /// The generation of the journal of the file `name` on the disk, if any.
    fn header(&self, folder: &dyn Folder, name: &str) -> Option<u64> {
        let journal = folder
            .read(&journal_name(name), self.journal_limit())
            .ok()??;
        let first = journal.split_inclusive(|byte| *byte == b'\n').next()?;
        let first: Header = serde_json::from_slice(first).ok()?;
        Some(first.journal)
    }

    /// The value of the file `name` and of its journal on the disk.
    fn load(&self, folder: &dyn Folder, name: &str) -> io::Result<Option<Kept>> {
        let Some(bytes) = folder.read(name, self.limit + FIELD)? else {
            return Ok(None);
        };
        let file = |bytes: &[u8]| -> io::Result<(Value, u64)> {
            let mut value: Value = serde_json::from_slice(bytes).map_err(invalid)?;
            let generation = value
                .as_object_mut()
                .and_then(|object| object.remove(GENERATION))
                .and_then(|generation| generation.as_u64())
                .unwrap_or(0);
            Ok((value, generation))
        };
        let (value, generation) = file(&bytes)?;
        let mut kept = Kept {
            value,
            size: bytes.len() as u64,
            next: generation + 1,
            journal: 0,
            records: 0,
            open: false,
        };
        let journal = folder
            .read(&journal_name(name), self.journal_limit())
            .ok()
            .flatten()
            .unwrap_or_default();
        let mut lines = journal.split_inclusive(|byte| *byte == b'\n');
        let Some(first) = lines
            .next()
            .filter(|line| line.ends_with(b"\n"))
            .and_then(|line| serde_json::from_slice::<Header>(line).ok())
        else {
            return Ok(Some(kept));
        };
        kept.next = kept.next.max(first.journal + 1);
        // A file of an engine that writes no journal has no generation.
        if generation == 0 || first.journal != generation {
            return Ok(Some(kept));
        }
        kept.open = true;
        kept.journal = journal.len() as u64;
        for line in lines {
            let Some(changes) = line
                .ends_with(b"\n")
                .then(|| serde_json::from_slice::<Vec<Change>>(line).ok())
                .flatten()
            else {
                // A record without its end, from a stop during a save.
                kept.open = false;
                break;
            };
            if changes
                .into_iter()
                .try_for_each(|change| apply(&mut kept.value, change))
                .is_err()
            {
                // A record that does not fit its value: only the file counts.
                (kept.value, _) = file(&bytes)?;
                kept.records = 0;
                kept.open = false;
                break;
            }
            kept.records += 1;
        }
        kept.size += kept.journal;
        Ok(Some(kept))
    }
}

/// Writes the whole value of `kept` as the file `name`, with the generation
/// `kept.next`, and then a new journal with that generation. A journal that
/// is not replaced keeps the generation of the last file, so it never
/// counts, and the next save compacts again. A failure to write the file
/// changes nothing.
fn whole(folder: &dyn Folder, name: &str, kept: &mut Kept) -> io::Result<()> {
    let generation = kept.next;
    if let Value::Object(object) = &mut kept.value {
        object.insert(GENERATION.into(), generation.into());
    }
    let bytes = serde_json::to_vec(&kept.value).map_err(invalid);
    if let Value::Object(object) = &mut kept.value {
        object.remove(GENERATION);
    }
    folder.replace(name, &bytes?)?;
    let first = serde_json::to_vec(&Header {
        journal: generation,
    })
    .map_err(invalid)?;
    let first = [first.as_slice(), b"\n"].concat();
    kept.open = folder.replace(&journal_name(name), &first).is_ok();
    kept.next = generation + 1;
    kept.journal = first.len() as u64;
    kept.records = 0;
    Ok(())
}

/// Keeps `kept` as the last used value, and forgets the values used least
/// recently while they have more than [`CACHE`] bytes. Gives the values that
/// it forgot.
fn remember(cache: &mut Vec<(String, Kept)>, name: &str, kept: Kept) -> Vec<(String, Kept)> {
    cache.insert(0, (name.to_owned(), kept));
    let mut total = 0;
    let keep = cache
        .iter()
        .position(|(_, kept)| {
            total += kept.size;
            total > CACHE
        })
        .map_or(cache.len(), |at| at.max(1));
    cache.split_off(keep)
}

/// The changes from `old` to `new`, as few and as small as a single pass
/// finds: each field and item that changed, a splice in a long string, and a
/// splice of the items between the equal items at the start and at the end
/// of an array.
fn diff(old: &Value, new: &Value) -> Vec<Change> {
    let mut changes = Vec::new();
    compare(old, new, &mut Vec::new(), &mut changes);
    changes
}

fn compare(old: &Value, new: &Value, path: &mut Vec<Step>, changes: &mut Vec<Change>) {
    if old == new {
        return;
    }
    let set = |path: &[Step], changes: &mut Vec<Change>| {
        changes.push(Change::Set {
            path: path.to_vec(),
            value: new.clone(),
        });
    };
    match (old, new) {
        (Value::Object(old), Value::Object(new)) => objects(old, new, path, changes),
        (Value::Array(old), Value::Array(new)) => {
            let (start, end) = same_ends(old, new);
            if old.len() == new.len() {
                for at in start..old.len() - end {
                    path.push(Step::Item(at));
                    compare(&old[at], &new[at], path, changes);
                    path.pop();
                }
            } else {
                changes.push(Change::Items {
                    path: path.clone(),
                    at: start,
                    delete: old.len() - start - end,
                    insert: new[start..new.len() - end].to_vec(),
                });
            }
        }
        (Value::String(old), Value::String(new)) if old.len().max(new.len()) >= SPLICE => {
            let (old, new) = (old.as_bytes(), new.as_bytes());
            let (mut start, mut end) = same_ends(old, new);
            // Both strings have the same bytes there, so a splice that starts
            // and ends at a character of one starts and ends at a character
            // of the other.
            while start > 0 && start < old.len() && (old[start] & 0xC0) == 0x80 {
                start -= 1;
            }
            while end > 0 && (old[old.len() - end] & 0xC0) == 0x80 {
                end -= 1;
            }
            let insert = &new[start..new.len() - end];
            changes.push(Change::Splice {
                path: path.clone(),
                at: start,
                delete: old.len() - start - end,
                insert: String::from_utf8(insert.to_vec()).expect("a whole character"),
            });
        }
        _ => set(path, changes),
    }
}

/// The number of the equal items at the start of `old` and `new`, and then
/// the number of the equal items at their ends after those. It compares
/// blocks first, so that a long string costs little.
fn same_ends<T: PartialEq>(old: &[T], new: &[T]) -> (usize, usize) {
    const BLOCK: usize = 256;
    let length = old.len().min(new.len());
    let mut start = 0;
    while start + BLOCK <= length && old[start..start + BLOCK] == new[start..start + BLOCK] {
        start += BLOCK;
    }
    start += old[start..length]
        .iter()
        .zip(&new[start..length])
        .take_while(|(a, b)| a == b)
        .count();
    let (old, new) = (&old[start..], &new[start..]);
    let length = old.len().min(new.len());
    let mut end = 0;
    while end + BLOCK <= length
        && old[old.len() - end - BLOCK..old.len() - end]
            == new[new.len() - end - BLOCK..new.len() - end]
    {
        end += BLOCK;
    }
    end += old[..old.len() - end]
        .iter()
        .rev()
        .zip(new[..new.len() - end].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    (start, end)
}

fn objects(
    old: &Map<String, Value>,
    new: &Map<String, Value>,
    path: &mut Vec<Step>,
    changes: &mut Vec<Change>,
) {
    for (field, value) in new {
        path.push(Step::Field(field.clone()));
        match old.get(field) {
            Some(last) => compare(last, value, path, changes),
            None => changes.push(Change::Set {
                path: path.clone(),
                value: value.clone(),
            }),
        }
        path.pop();
    }
    for field in old.keys().filter(|field| !new.contains_key(*field)) {
        let mut path = path.clone();
        path.push(Step::Field(field.clone()));
        changes.push(Change::Remove { path });
    }
}

/// The part of `value` at `path`.
fn part<'a>(value: &'a mut Value, path: &[Step]) -> Option<&'a mut Value> {
    path.iter().try_fold(value, |value, step| match step {
        Step::Field(field) => value.as_object_mut()?.get_mut(field),
        Step::Item(at) => value.as_array_mut()?.get_mut(*at),
    })
}

/// Applies one change of a record, or fails when it does not fit `value`.
fn apply(value: &mut Value, change: Change) -> Result<(), ()> {
    match change {
        Change::Set { path, value: new } => {
            let Some((last, parent)) = path.split_last() else {
                *value = new;
                return Ok(());
            };
            match (part(value, parent).ok_or(())?, last) {
                (Value::Object(object), Step::Field(field)) => {
                    object.insert(field.clone(), new);
                }
                (Value::Array(items), Step::Item(at)) => *items.get_mut(*at).ok_or(())? = new,
                _ => return Err(()),
            }
        }
        Change::Remove { path } => {
            let (Some(Step::Field(field)), parent) = (path.last(), &path[..path.len().max(1) - 1])
            else {
                return Err(());
            };
            let object = part(value, parent).ok_or(())?.as_object_mut().ok_or(())?;
            object.remove(field).ok_or(())?;
        }
        Change::Splice {
            path,
            at,
            delete,
            insert,
        } => {
            let Value::String(text) = part(value, &path).ok_or(())? else {
                return Err(());
            };
            let end = at.checked_add(delete).ok_or(())?;
            if end > text.len() || !text.is_char_boundary(at) || !text.is_char_boundary(end) {
                return Err(());
            }
            text.replace_range(at..end, &insert);
        }
        Change::Items {
            path,
            at,
            delete,
            insert,
        } => {
            let items = part(value, &path).ok_or(())?.as_array_mut().ok_or(())?;
            let end = at.checked_add(delete).ok_or(())?;
            if end > items.len() {
                return Err(());
            }
            items.splice(at..end, insert);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::RefCell;
    use std::collections::HashMap;

    /// A folder in memory that counts the bytes that it writes and its syncs.
    #[derive(Default)]
    struct Memory {
        files: RefCell<HashMap<String, Vec<u8>>>,
        written: RefCell<u64>,
        syncs: RefCell<u64>,
        refuse_append: RefCell<bool>,
    }

    impl Folder for Memory {
        fn read(&self, name: &str, limit: u64) -> io::Result<Option<Vec<u8>>> {
            match self.files.borrow().get(name) {
                Some(bytes) => read_at_most(bytes.as_slice(), limit).map(Some),
                None => Ok(None),
            }
        }
        fn replace(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
            self.files.borrow_mut().insert(name.into(), bytes.to_vec());
            *self.written.borrow_mut() += bytes.len() as u64;
            *self.syncs.borrow_mut() += 1;
            Ok(())
        }
        fn append(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
            if *self.refuse_append.borrow() {
                return Err(io::Error::other("The disk is full."));
            }
            let mut files = self.files.borrow_mut();
            let file = files.get_mut(name).ok_or(io::ErrorKind::NotFound)?;
            file.extend_from_slice(bytes);
            *self.written.borrow_mut() += bytes.len() as u64;
            *self.syncs.borrow_mut() += 1;
            Ok(())
        }
    }

    impl Memory {
        fn counts(&self) -> (u64, u64) {
            (*self.written.borrow(), *self.syncs.borrow())
        }
    }

    /// The state of a workspace with one draft of `text`.
    fn state(text: &str, at: usize, history: &str) -> Value {
        json!({
            "key": "/projects/api",
            "state": {
                "groups": [{
                    "tabs": [
                        { "kind": "terminal", "sessionId": "s1" },
                        {
                            "kind": "file",
                            "worktree": "/projects/api",
                            "path": "src/main.rs",
                            "editor": {
                                "anchor": at,
                                "head": at,
                                "top": 120.5,
                                "left": 0,
                                "history": history,
                                "draft": { "text": text, "expected": "v1" },
                            },
                        },
                    ],
                    "active": 1,
                }],
                "expanded": ["src"],
            },
        })
    }

    fn fresh(folder: &Memory) -> Option<Value> {
        Journals::new(16 * 1024 * 1024)
            .read(folder, "a.json")
            .unwrap()
    }

    #[test]
    fn the_changes_of_a_value_give_the_new_value_back() {
        let pairs = [
            (
                json!({"a": 1, "b": [1, 2, 3]}),
                json!({"a": 2, "c": null, "b": [1, 3]}),
            ),
            (json!([1, 2, 3]), json!([0, 1, 2, 3, 4])),
            (
                json!({"t": "x".repeat(100)}),
                json!({"t": format!("{}한글{}", "x".repeat(40), "x".repeat(60))}),
            ),
            // Characters with the same first bytes, and with the same last byte.
            (
                json!({"t": format!("{}\u{D55C}", "x".repeat(70))}),
                json!({"t": format!("{}\u{D56B}", "x".repeat(70))}),
            ),
            (
                json!({"t": format!("{}\u{AC1C}y", "x".repeat(70))}),
                json!({"t": format!("{}\u{D55C}y", "x".repeat(70))}),
            ),
            (
                json!({"t": "x".repeat(70)}),
                json!({"t": format!("{}\u{D55C}", "x".repeat(70))}),
            ),
            (json!({"t": "short"}), json!({"t": "other"})),
            (
                json!({"a": {"b": [{"c": 1}]}}),
                json!({"a": {"b": [{"c": 2}, {"d": 3}]}}),
            ),
            (json!(1), json!({"a": 1})),
            (
                json!({"a": [1, {"b": 2}, 3]}),
                json!({"a": [1, {"b": 3}, 3]}),
            ),
        ];
        for (old, new) in pairs {
            let mut value = old.clone();
            for change in diff(&old, &new) {
                apply(&mut value, change).unwrap();
            }
            assert_eq!(value, new, "from {old}");
        }
    }

    #[test]
    fn a_keystroke_in_a_long_draft_is_a_small_splice() {
        let text = "fn main() {}\n".repeat(1000);
        let old = state(&text, 13, "");
        let new = state(&format!("{}x{}", &text[..13], &text[13..]), 14, "");
        let changes = diff(&old, &new);
        let record = serde_json::to_vec(&changes).unwrap();
        assert!(record.len() < 400, "{}", String::from_utf8_lossy(&record));
        assert!(changes.iter().any(|change| matches!(
            change,
            Change::Splice { at: 13, delete: 0, insert, .. } if insert == "x"
        )));
    }

    /// Typing in a draft of 3 MiB for a minute, with a save each 0.75 s,
    /// writes the whole state once or twice and small records between, in
    /// place of the whole state at each save.
    #[test]
    fn a_long_typing_session_writes_only_what_changed() {
        let folder = Memory::default();
        let journals = Journals::new(16 * 1024 * 1024);
        let mut text = "let value = compute(input);\n".repeat(3 * 1024 * 1024 / 28);
        let mut events = String::new();
        let history = |events: &str| format!(r#"{{"done":[{events}],"undone":[]}}"#);
        let mut at = text.len() / 2;
        journals
            .write(&folder, "a.json", state(&text, at, &history(&events)))
            .unwrap();
        let whole = folder.counts().0;
        assert!(whole > 3_000_000);
        let saves = 80;
        for save in 0..saves {
            // Some keystrokes between two saves.
            text.insert_str(at, "abc");
            at += 3;
            events.push_str(&format!(r#"{{"c":[{at},[0,"abc"]]}},"#));
            journals
                .write(&folder, "a.json", state(&text, at, &history(&events)))
                .unwrap();
            if save == 40 {
                // A save of the same state writes nothing.
                let before = folder.counts();
                journals
                    .write(&folder, "a.json", state(&text, at, &history(&events)))
                    .unwrap();
                assert_eq!(folder.counts(), before);
            }
        }
        let (written, syncs) = folder.counts();
        // One compaction after 64 records: the whole state and a new
        // journal, as each save wrote before, and one sync for each save.
        assert!(
            written < 2 * whole + saves * 1024,
            "{written} bytes for {saves} saves of {whole} bytes"
        );
        assert!(syncs <= saves + 4, "{syncs} syncs for {saves} saves");
        assert_eq!(fresh(&folder), Some(state(&text, at, &history(&events))));
    }

    #[test]
    fn a_record_without_its_end_does_not_count_and_the_next_save_compacts() {
        let folder = Memory::default();
        let journals = Journals::new(1024 * 1024);
        let text = "x".repeat(1000);
        journals
            .write(&folder, "a.json", state(&text, 0, ""))
            .unwrap();
        journals
            .write(&folder, "a.json", state(&format!("y{text}"), 1, ""))
            .unwrap();
        // A stop during the next save leaves a part of its record.
        folder
            .files
            .borrow_mut()
            .get_mut("a.json.journal")
            .unwrap()
            .extend_from_slice(br#"[{"set":{"path":["state"],"#);
        assert_eq!(fresh(&folder), Some(state(&format!("y{text}"), 1, "")));

        let journals = Journals::new(1024 * 1024);
        let base = folder.files.borrow()["a.json"].clone();
        journals
            .write(&folder, "a.json", state(&format!("zy{text}"), 2, ""))
            .unwrap();
        assert_ne!(folder.files.borrow()["a.json"], base);
        assert_eq!(fresh(&folder), Some(state(&format!("zy{text}"), 2, "")));
    }

    #[test]
    fn a_journal_of_another_generation_never_counts() {
        let folder = Memory::default();
        let journals = Journals::new(1024 * 1024);
        let text = "x".repeat(1000);
        journals
            .write(&folder, "a.json", state(&text, 0, ""))
            .unwrap();
        journals
            .write(&folder, "a.json", state(&format!("y{text}"), 1, ""))
            .unwrap();
        // An engine of an earlier version writes the whole state, with no
        // generation, and leaves the journal.
        let earlier = serde_json::to_vec(&state("earlier", 0, "")).unwrap();
        folder.files.borrow_mut().insert("a.json".into(), earlier);
        assert_eq!(fresh(&folder), Some(state("earlier", 0, "")));

        // The next file takes a generation above the one of the old journal.
        let journals = Journals::new(1024 * 1024);
        journals
            .write(&folder, "a.json", state("later", 0, ""))
            .unwrap();
        let file: Value = serde_json::from_slice(&folder.files.borrow()["a.json"]).unwrap();
        assert_eq!(file[GENERATION], 2);
        assert_eq!(fresh(&folder), Some(state("later", 0, "")));
    }

    #[test]
    fn a_failed_append_reads_the_files_again_at_the_next_save() {
        let folder = Memory::default();
        let journals = Journals::new(1024 * 1024);
        let text = "x".repeat(1000);
        journals
            .write(&folder, "a.json", state(&text, 0, ""))
            .unwrap();
        *folder.refuse_append.borrow_mut() = true;
        let refused = journals.write(&folder, "a.json", state(&format!("y{text}"), 1, ""));
        assert!(refused.is_err());
        assert_eq!(fresh(&folder), Some(state(&text, 0, "")));
        *folder.refuse_append.borrow_mut() = false;
        journals
            .write(&folder, "a.json", state(&format!("y{text}"), 1, ""))
            .unwrap();
        assert_eq!(fresh(&folder), Some(state(&format!("y{text}"), 1, "")));
    }

    /// The file alone, as a reader of an earlier version reads it.
    fn file_only(folder: &Memory) -> Value {
        let mut value: Value = serde_json::from_slice(&folder.files.borrow()["a.json"]).unwrap();
        value.as_object_mut().unwrap().remove(GENERATION);
        value
    }

    #[test]
    fn a_compaction_gives_a_reader_of_the_file_alone_the_last_value() {
        let folder = Memory::default();
        let journals = Journals::new(1024 * 1024);
        let text = "x".repeat(1000);
        journals
            .write(&folder, "a.json", state(&text, 0, ""))
            .unwrap();
        journals
            .write(&folder, "a.json", state(&format!("y{text}"), 1, ""))
            .unwrap();
        assert_eq!(file_only(&folder), state(&text, 0, ""));
        journals.compact_file(&folder, "b.json").unwrap();
        assert_eq!(file_only(&folder), state(&text, 0, ""));
        journals.compact(&folder).unwrap();
        assert_eq!(file_only(&folder), state(&format!("y{text}"), 1, ""));
        // A journal with no record writes nothing again.
        let before = folder.counts();
        journals.compact(&folder).unwrap();
        assert_eq!(folder.counts(), before);
        // The journal goes on after the compaction.
        journals
            .write(&folder, "a.json", state(&format!("zy{text}"), 2, ""))
            .unwrap();
        assert_eq!(fresh(&folder), Some(state(&format!("zy{text}"), 2, "")));
    }

    #[test]
    fn a_value_that_the_cache_forgets_gets_its_whole_file() {
        let folder = Memory::default();
        let journals = Journals::new(16 * 1024 * 1024);
        let large = "x".repeat(9 * 1024 * 1024);
        journals
            .write(&folder, "a.json", state(&large, 0, ""))
            .unwrap();
        journals
            .write(&folder, "a.json", state(&large, 5, ""))
            .unwrap();
        assert_eq!(file_only(&folder), state(&large, 0, ""));
        journals
            .write(&folder, "b.json", state(&large, 0, ""))
            .unwrap();
        assert_eq!(file_only(&folder), state(&large, 5, ""));
    }

    #[test]
    fn a_value_above_the_limit_is_refused_and_writes_nothing() {
        let folder = Memory::default();
        let refused = Journals::new(100)
            .write(&folder, "a.json", json!({"text": "x".repeat(100)}))
            .unwrap_err();
        assert_eq!(refused.kind(), io::ErrorKind::FileTooLarge);
        assert_eq!(folder.counts(), (0, 0));
    }

    #[test]
    fn the_cache_keeps_the_last_value_and_forgets_the_oldest_above_its_size() {
        let mut cache = Vec::new();
        let kept = |size| Kept {
            value: Value::Null,
            size,
            next: 1,
            journal: 0,
            records: 0,
            open: true,
        };
        remember(&mut cache, "a", kept(CACHE / 2));
        remember(&mut cache, "b", kept(CACHE / 2));
        assert_eq!(cache.len(), 2);
        remember(&mut cache, "c", kept(1));
        let names: Vec<&str> = cache.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["c", "b"]);
        remember(&mut cache, "d", kept(CACHE * 2));
        assert_eq!(cache.len(), 1);
    }
}

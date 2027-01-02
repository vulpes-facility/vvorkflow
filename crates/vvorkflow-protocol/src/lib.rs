//! The protocol of the vvorkflow engine: the requests that a client sends, and
//! the values and the errors that the engine sends back.
//!
//! A client does not know if the engine is local or remote (core value 2), so
//! each type is plain data that serializes to JSON. `schema/protocol.schema.json`
//! is generated from these types, and the TypeScript client is generated from it.
//!
//! The engine, the engine process and the app core of each system depend on
//! this crate, so it also holds what they share: on-disk formats, such as the
//! journal of the workspace states (`journal`), and small helpers, such as the
//! lock helpers (`locks`). It stays light: it does no I/O of its own (the
//! journal reads and writes through a port that each process implements),
//! and it depends on nothing beyond serde, serde_json and schemars.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

mod display;
pub use display::*;
pub mod journal;
pub mod locks;
mod transfer;
pub use transfer::*;
pub mod windows_names;

/// The permission presets that the desktop and the pairing CLI share.
pub const PAIRING_PRESETS: &str = include_str!("../pairing-presets.json");

/// The version of this protocol. It changes at each change that an older
/// client or engine cannot read, also a new method.
pub const PROTOCOL_VERSION: u32 = 23;

/// The first protocol version whose session requests, frames, and session
/// events keep their shape in each later version, so that an app can use the
/// sessions of an engine of an earlier version (`docs/architecture.md`,
/// "Engine versions").
pub const FIRST_SESSION_PROTOCOL: u32 = 4;

/// The first protocol version with `session.clear`. The primary engine
/// answers `session.clear` for a session of an earlier engine of an earlier
/// protocol itself, with `failedPrecondition`.
pub const CLEAR_SESSION_PROTOCOL: u32 = 18;

/// The first protocol with the two steps of a terminal image paste.
pub const SESSION_IMAGE_PROTOCOL: u32 = 23;

/// A request to the engine: its method, and its params.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "method", content = "params")]
pub enum Request {
    /// The first request of a connection. Answers [`Welcome`].
    #[serde(rename = "hello")]
    Hello(Hello),
    /// The display values for a local desktop. Answers [`DisplaySnapshot`].
    #[serde(rename = "display.snapshot")]
    ReadDisplay(ReadDisplay),
    /// Replaces one display value. Answers [`DisplayVersion`].
    #[serde(rename = "display.publish")]
    PublishDisplay(PublishDisplay),
    /// Drops obsolete display values. Answers [`DisplayVersion`].
    #[serde(rename = "display.invalidate")]
    InvalidateDisplay(InvalidateDisplay),
    /// Answers each [`Project`] in the projects root.
    #[serde(rename = "project.list")]
    ListProjects(ListProjects),
    /// Makes a folder in the projects root. Answers its [`Project`].
    #[serde(rename = "project.create")]
    CreateProject(CreateProject),
    /// Answers a [`Repository`].
    #[serde(rename = "folder.open")]
    OpenFolder(OpenFolder),
    /// Reads the folders of one folder for the folder picker of a window on
    /// another computer. Answers a [`FolderListing`]. Since protocol 21.
    #[serde(rename = "folder.browse")]
    BrowseFolder(BrowseFolder),
    /// Answers each [`DirectoryEntry`] of the folder.
    #[serde(rename = "directory.list")]
    ListDirectory(ListDirectory),
    /// Checks an entry for a local desktop action. Answers a [`ResolvedEntry`].
    #[serde(rename = "entry.resolve")]
    ResolveEntry(ResolveEntry),
    /// Finds where the paths of links are. Answers a [`Located`]. Since
    /// protocol 19, with a base and more than one path since protocol 22.
    #[serde(rename = "entry.locate")]
    LocateEntry(LocateEntry),
    /// Checks the loose file of a token of [`Location::Loose`] for a local
    /// desktop action. Answers a [`ResolvedEntry`]. Since protocol 19.
    #[serde(rename = "entry.resolveLoose")]
    ResolveLoose(ResolveLoose),
    /// Keeps the loose file of a token of [`Location::Loose`] for a tab,
    /// until [`Request::CloseLoose`]. Answers the [`ResolvedEntry`] of the
    /// file. Since protocol 20; for a client on another computer, and with
    /// the entry in the answer, since protocol 22.
    #[serde(rename = "entry.openLoose")]
    OpenLoose(LooseRef),
    /// Ends a token of a loose file. Answers [`Done`]. Since protocol 20.
    #[serde(rename = "entry.closeLoose")]
    CloseLoose(LooseRef),
    /// Answers each [`ChangedPath`] of the worktree.
    #[serde(rename = "git.status")]
    ReadStatus(ReadStatus),
    #[serde(rename = "git.state")]
    GitState(WorktreeRef),
    #[serde(rename = "git.update")]
    GitUpdate(GitUpdate),
    #[serde(rename = "git.patch")]
    GitPatch(GitPatch),
    #[serde(rename = "git.history")]
    GitHistory(GitHistory),
    #[serde(rename = "git.commitFiles")]
    GitCommitFiles(GitCommitFiles),
    #[serde(rename = "git.snapshot")]
    GitSnapshot(GitSnapshot),
    #[serde(rename = "git.blame")]
    GitBlame(GitBlame),
    /// Starts a terminal session. Answers its [`SessionInfo`].
    #[serde(rename = "session.create")]
    CreateSession(CreateSession),
    /// Answers each [`SessionInfo`], in the order of their start.
    #[serde(rename = "session.list")]
    ListSessions(ListSessions),
    /// Answers each [`TerminalProfile`] of the engine, with the default
    /// profile first when the operating system names one.
    #[serde(rename = "session.profiles")]
    ListProfiles(ListProfiles),
    /// Locate supported agent programs without starting them.
    #[serde(rename = "agent.list")]
    ListAgents(ListAgents),
    /// Read the provider's allowance on this engine, without starting a turn.
    #[serde(rename = "agent.usage")]
    ReadAgentUsage(ReadAgentUsage),
    /// Read the runs and the rooms without consuming agent mail.
    #[serde(rename = "mail.read")]
    ReadMail(ReadMail),
    /// Read the mail history of this engine for the person who audits it.
    /// Answers a [`MailHistory`].
    #[serde(rename = "mail.history")]
    ReadMailHistory(ReadMailHistory),
    /// Clears the mail history of this engine, except the messages that a
    /// recipient has not acknowledged. Answers [`Done`].
    #[serde(rename = "mail.clear")]
    ClearMailHistory(ClearMailHistory),
    /// Attaches the connection to a session: the screen comes, then the
    /// output. Answers its [`SessionInfo`].
    #[serde(rename = "session.attach")]
    AttachSession(AttachSession),
    /// Detaches the connection from a session, which continues. Answers [`Done`].
    #[serde(rename = "session.detach")]
    DetachSession(SessionRef),
    /// Hides the terminal of the connection for a session, which continues.
    /// Until the next attach, the connection gets no output of the session,
    /// but the full screen before its end, a snapshot before each query that
    /// no other terminal answers, and each title that the program sets.
    /// Answers [`Done`], or `notFound` when the connection is not attached
    /// to the session. Since protocol 14.
    #[serde(rename = "session.hide")]
    HideSession(SessionRef),
    /// Sends input to the program of a session. Answers [`Done`] when the
    /// input is in the queue of the session.
    #[serde(rename = "session.write")]
    WriteSession(WriteSession),
    /// Stores a part of a terminal image. Answers [`ImageStage`]. Since protocol 23.
    #[serde(rename = "session.stageImage")]
    StageImage(StageImage),
    /// Pastes a staged image or discards it. Answers [`Done`]. Since protocol 23.
    #[serde(rename = "session.finishImage")]
    FinishImage(FinishImage),
    /// Changes the size of a session. Answers [`Done`].
    #[serde(rename = "session.resize")]
    ResizeSession(ResizeSession),
    /// Clears the normal screen and scrollback except for the cursor row.
    /// Answers [`Done`]. Since protocol 18.
    #[serde(rename = "session.clear")]
    ClearSession(SessionRef),
    /// Ends a session as the close of a terminal window does. Answers [`Done`].
    #[serde(rename = "session.kill")]
    KillSession(SessionRef),
    /// Answers the [`FileText`] of a file.
    #[serde(rename = "file.read")]
    ReadFile(ReadFile),
    /// Writes a file. Answers its new [`FileVersion`].
    #[serde(rename = "file.write")]
    WriteFile(WriteFile),
    /// Answers the [`FileText`] of the loose file of a token that
    /// [`Request::OpenLoose`] keeps. Since protocol 20.
    #[serde(rename = "file.readLoose")]
    ReadLoose(LooseRef),
    /// Writes the loose file of a token that [`Request::OpenLoose`] keeps.
    /// Answers its new [`FileVersion`]. Since protocol 20.
    #[serde(rename = "file.writeLoose")]
    WriteLoose(WriteLoose),
    /// Makes a new file outside the worktrees for a tab of a local desktop,
    /// and keeps it as [`Request::OpenLoose`] keeps a token. Answers a
    /// [`LooseCreated`]. Since protocol 20.
    #[serde(rename = "file.createLoose")]
    CreateLoose(CreateLoose),
    /// Answers the [`FileText`] of a file in the commit `HEAD`.
    #[serde(rename = "git.show")]
    ShowFile(ShowFile),
    /// Answers a [`FileRange`]: a part of a file of each size.
    #[serde(rename = "file.readRange")]
    ReadRange(ReadRange),
    /// Answers a [`CopyRange`]: a part of a file for a copy on the computer
    /// of the client. Since protocol 19.
    #[serde(rename = "file.readCopyRange")]
    ReadCopyRange(ReadCopyRange),
    /// Inspects a transfer source without following links. Since protocol 22.
    #[serde(rename = "transfer.list")]
    TransferList(TransferList),
    /// Reads one part of a transfer source. Since protocol 22.
    #[serde(rename = "transfer.read")]
    TransferRead(TransferRead),
    /// Reads a bounded batch of small files. Since protocol 22.
    #[serde(rename = "transfer.readSmall")]
    TransferReadSmall(TransferReadSmall),
    /// Releases a cursor or an unfinished read. Since protocol 22.
    #[serde(rename = "transfer.abortRead")]
    TransferAbortRead(TransferAbortRead),
    /// Creates one new folder without following links. Since protocol 22.
    #[serde(rename = "transfer.mkdir")]
    TransferMkdir(CreateDirectory),
    /// Creates one incomplete file for an upload. Since protocol 22.
    #[serde(rename = "transfer.begin")]
    TransferBegin(TransferBegin),
    /// Appends one acknowledged part to an upload. Since protocol 22.
    #[serde(rename = "transfer.write")]
    TransferWrite(TransferWrite),
    /// Publishes one complete file without replacement. Since protocol 22.
    #[serde(rename = "transfer.commit")]
    TransferCommit(TransferCommit),
    /// Discards an unfinished file. Since protocol 22.
    #[serde(rename = "transfer.abort")]
    TransferAbort(TransferAbort),
    /// Publishes a small batch with one result per file. Since protocol 22.
    #[serde(rename = "transfer.putSmall")]
    TransferPutSmall(TransferPutSmall),
    /// Makes a folder. Answers [`Done`].
    #[serde(rename = "directory.create")]
    CreateDirectory(CreateDirectory),
    /// Gives an entry a new path in its worktree. Answers [`Done`].
    #[serde(rename = "entry.rename")]
    RenameEntry(RenameEntry),
    /// Copies an entry to a new path inside one worktree.
    #[serde(rename = "entry.copy")]
    CopyEntry(RenameEntry),
    /// Moves an entry to the trash. Answers [`Done`].
    #[serde(rename = "entry.delete")]
    DeleteEntry(DeleteEntry),
    /// The connection watches an open worktree: each change of it comes as
    /// the event `worktree.changed`. Answers [`Done`] when the engine
    /// watches it, so a read after the answer loses no change.
    #[serde(rename = "worktree.watch")]
    WatchWorktree(WatchWorktree),
    /// The connection no longer watches a worktree. Answers [`Done`].
    #[serde(rename = "worktree.unwatch")]
    UnwatchWorktree(WorktreeRef),
    /// Finds a text in the files of a worktree. Answers the first page of
    /// its [`SearchResult`], and stops the last search of the connection.
    #[serde(rename = "search.text")]
    SearchText(SearchText),
    /// Answers the next page of the search of the connection, a
    /// [`SearchResult`]. Since protocol 15.
    #[serde(rename = "search.more")]
    SearchMore(SearchRef),
    /// Stops the search of the connection. Answers [`Done`]. Since protocol
    /// 15.
    #[serde(rename = "search.cancel")]
    CancelSearch(SearchRef),
    /// Answers the best files of the worktrees for the text of Quick Open, a
    /// [`FileMatches`], and stops the list before it on the connection.
    #[serde(rename = "search.files")]
    SearchFiles(SearchFiles),
    /// Replaces the matches of a search in one file, or only one of them,
    /// and answers the matches of the file after the write, a
    /// [`SearchResult`] (before protocol 18, a [`FileVersion`]).
    #[serde(rename = "search.replace")]
    ReplaceMatches(ReplaceMatches),
    /// Opens a workspace: a workspace file or a folder. Answers its
    /// [`Workspace`], and makes it the first of the recent workspaces.
    #[serde(rename = "workspace.open")]
    OpenWorkspace(OpenWorkspace),
    /// Opens a workspace and reads repositories and live sessions. Answers [`Resumed`].
    #[serde(rename = "workspace.resume")]
    ResumeWorkspace(ResumeWorkspace),
    /// Writes the projects and the settings of a workspace to a workspace
    /// file. Answers the [`Workspace`] of that file.
    #[serde(rename = "workspace.write")]
    WriteWorkspace(WriteWorkspace),
    /// Lists the recent workspaces of the engine, the last one that opened
    /// first. Answers each [`RecentWorkspace`].
    #[serde(rename = "workspace.recent")]
    ListRecentWorkspaces(ListRecentWorkspaces),
    /// Keeps the state of the tabs of a workspace. Answers [`Done`].
    #[serde(rename = "workspace.saveState")]
    SaveWorkspaceState(SaveWorkspaceState),
    /// Takes a workspace out of the recent workspaces, and keeps its state.
    /// Answers [`Done`]. Since protocol 16.
    #[serde(rename = "workspace.forget")]
    ForgetWorkspace(ForgetWorkspace),
    /// Answers the [`AgentLaunchPolicy`] of the engine, and sends
    /// `agent.launchPolicyChanged` once after its next change. Since protocol
    /// 15.
    #[serde(rename = "agent.launchPolicy")]
    ReadLaunchPolicy(ReadLaunchPolicy),
    /// Replaces the [`AgentLaunchPolicy`] of the engine, or refuses it at its
    /// fields. Answers a [`LaunchPolicySaved`]. Since protocol 15.
    #[serde(rename = "agent.setLaunchPolicy")]
    SetLaunchPolicy(AgentLaunchPolicy),
    /// Replaces the [`AgentCommands`] that the engine runs for `vv ide
    /// launch` and for the catalog. Answers [`Done`]. Since protocol 21.
    #[serde(rename = "agent.setCommands")]
    SetAgentCommands(AgentCommands),
    /// Answers each [`AgentCatalog`], and sends `agent.catalogChanged` once
    /// after its next change. Since protocol 15.
    #[serde(rename = "agent.catalog")]
    ReadAgentCatalog(ReadAgentCatalog),
    /// Sends the IDE events of a workspace to this connection, in place of
    /// those of the last watch: `ide.open`, and `session.created` to a
    /// connection that also runs terminals. With no workspace, the
    /// connection gets none. Answers [`Done`]. Since protocol 15.
    #[serde(rename = "ide.watch")]
    WatchIde(WatchIde),
    /// Stops the engine process. Answers [`Done`], then the process stops.
    /// It is valid before `hello`, and its shape never changes, so that each
    /// app can stop an engine of an older version.
    #[serde(rename = "shutdown")]
    Shutdown(Shutdown),
}

/// The requests that a client keeps open on one connection at most: sent,
/// and not answered yet. The engine closes the connection of a client that
/// sends more, so that a client cannot fill the memory of the engine.
pub const MAX_OPEN_REQUESTS: usize = 16;

/// A request on a connection to the engine process, with the id that its
/// answer repeats. The client picks the ids; each one is unique while its
/// request is open.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ClientMessage {
    pub id: u64,
    #[serde(flatten)]
    pub request: Request,
}

/// The answer to one [`ClientMessage`]: its value, or its error. A client
/// that only passes the value on reads it as `ServerMessage<serde_json::Value>`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ServerMessage<R = Response> {
    Result { id: u64, result: R },
    Error { id: u64, error: EngineError },
}

/// The value of a request, in the type that its method gives.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Response {
    Welcome(Welcome),
    Display(DisplaySnapshot),
    DisplayVersion(DisplayVersion),
    Projects(Vec<Project>),
    Project(Project),
    Repository(Repository),
    // Each of its fields but two is required, and no other answer has them.
    FolderListing(FolderListing),
    TransferPage(TransferPage),
    TransferPart(TransferPart),
    TransferFiles(TransferFiles),
    TransferStarted(TransferStarted),
    TransferWritten(TransferWritten),
    Entries(Vec<DirectoryEntry>),
    Entry(ResolvedEntry),
    Located(Located),
    // Before `Version`, which has a part of its fields.
    LooseCreated(LooseCreated),
    // Before `Range`, which has a part of its fields.
    CopyRange(CopyRange),
    Status(Vec<ChangedPath>),
    Git(GitState),
    Patch(Patch),
    History(Vec<GitCommit>),
    Blame(Attribution),
    ImageStage(ImageStage),
    Session(SessionInfo),
    Sessions(Vec<SessionInfo>),
    Profiles(Vec<TerminalProfile>),
    Agents(Vec<AgentProgram>),
    AgentUsage(AgentUsage),
    Mail(MailSnapshot),
    MailHistory(MailHistory),
    Text(FileText),
    Version(FileVersion),
    Range(FileRange),
    Search(SearchResult),
    Files(FileList),
    FileMatches(FileMatches),
    Workspace(Workspace),
    Resumed(Resumed),
    RecentWorkspaces(Vec<RecentWorkspace>),
    // Before `LaunchPolicy`, whose fields each have a default.
    LaunchPolicySaved(LaunchPolicySaved),
    LaunchPolicy(AgentLaunchPolicy),
    AgentCatalogs(Vec<AgentCatalog>),
    Done(Done),
}

/// Starts a connection with the protocol version of the client.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    pub protocol: u32,
}

/// Operations the owner grants to the current peer. The engine checks each
/// request independently of the capabilities displayed by a client.
#[derive(
    Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize, JsonSchema,
)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    Mail,
    #[serde(rename = "files.read")]
    Read,
    #[serde(rename = "files.write")]
    Write,
    Terminal,
    Admin,
}

/// The answer to [`Hello`] when the engine speaks the protocol of the client.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Welcome {
    /// The serving process reports its release. Earlier engines omit this field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_version: Option<String>,
    /// Display only. Older engines report only their numeric release.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_label: Option<String>,
    /// Only an authenticated peer receives this snapshot. Local connections
    /// and older engines omit it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<Vec<Permission>>,
    pub protocol: u32,
    /// The absolute path of the projects root.
    pub root: String,
}

/// Stops the engine process. An engine with sessions refuses it, unless
/// `force` is true: then it ends all the sessions first.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Shutdown {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub force: Option<bool>,
}

/// The answer of a request that has no value.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Done {}

/// Lists the projects: the folders directly in the projects root.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListProjects {}

/// A folder directly in the projects root.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub name: String,
    /// The absolute path, which `folder.open` takes.
    pub path: String,
    /// True when the folder has a `.git` entry.
    pub git: bool,
}

/// Makes a project: a new, empty folder directly in the projects root.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateProject {
    /// The name of the folder: one name that each system accepts, which does
    /// not start with a dot.
    pub name: String,
}

/// Opens a folder: a git repository, or a plain folder.
/// Only the selected folder and the admitted worktrees become roots.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OpenFolder {
    /// An absolute path on the machine of the engine.
    pub path: String,
}

/// Reads one folder of the computer of the engine for the folder picker of
/// a window on another computer (`docs/architecture/peers.md`, "Remote
/// engine", rule 5): its folders, and never its files. The client never
/// splits or joins a path of the engine computer.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BrowseFolder {
    /// The absolute path of the folder, as a [`FolderListing`] gave it or as
    /// the user typed it, or none for the projects root.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// One name of a folder in `path`, which the engine joins to it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub child: Option<String>,
}

/// One folder for the folder picker, as the device of the request reaches
/// it (`docs/architecture/peers.md`, "Remote engine", rule 5).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FolderListing {
    /// The canonical workspace key for focus and open, unchanged on each client.
    pub key: String,
    /// The real path of the folder, in the form for a person: on Windows the
    /// plain form, without `\\?\`, when it names the same folder.
    pub path: String,
    /// The path of the folder that holds it, in the same form, when the
    /// device reaches that folder too.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// Its folders that the device reaches, by name.
    pub folders: Vec<FolderRow>,
    /// The folder has more folders than `folders` has: the user can still
    /// type the path of one.
    pub truncated: bool,
    /// The device can open the folder as a workspace.
    pub can_open: bool,
    /// An open of the folder from the picker shares it with each device that
    /// reads the files of this engine.
    pub shares_on_open: bool,
    /// The identity of the folder that this read read, when it can open, so
    /// that an open of the picker opens this folder and no other one at the
    /// same path. It grants nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_version: Option<String>,
    /// Why the folder cannot open.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// A folder in a [`FolderListing`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FolderRow {
    pub name: String,
    /// The path of the listing with the name after it, which the engine
    /// joins with no lookup, in the form of [`FolderListing::path`].
    pub path: String,
    /// The entry is a link to a folder, which a browse follows.
    pub link: bool,
}

/// A repository and its worktrees, or a plain folder as one worktree.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    /// Stable group key even if the main checkout is not open.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository_id: Option<String>,
    /// The name of the main worktree, or the selected one if the main is absent.
    pub name: String,
    /// False for a plain folder, which has no git status.
    pub git: bool,
    pub worktrees: Vec<Worktree>,
}

/// One worktree of a repository.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    /// The absolute path of the worktree.
    pub path: String,
    /// The checked-out branch, without `refs/heads/`. None when the HEAD is
    /// detached, or for a plain folder.
    pub branch: Option<String>,
    /// True for the worktree of the opened folder.
    pub current: bool,
    /// True for the main worktree of the repository, which holds its git
    /// data; its other worktrees are linked. False for a plain folder, and
    /// from an engine that does not give it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub main: bool,
}

/// Lists one folder of a worktree. The engine reads only this folder, so that
/// a large tree, such as `node_modules`, costs nothing until the user opens it.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListDirectory {
    /// The absolute path of the worktree.
    pub worktree: String,
    /// The folder, relative to the worktree, with `/` between the names.
    /// An empty path is the worktree itself.
    pub path: String,
}

/// An entry of a folder.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryEntry {
    pub name: String,
    pub kind: EntryKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    File,
    Folder,
}

/// An entry of an open worktree, or the worktree itself for an empty path.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct ResolveEntry {
    pub worktree: String,
    pub path: String,
}

/// The absolute path and kind of the entry after the engine checked it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ResolvedEntry {
    pub path: String,
    pub kind: EntryKind,
}

/// Finds where the paths of links are, on the computer of the engine
/// (`docs/architecture/files.md`, "Paths of links"): of the output of a
/// terminal and of a Markdown document. It answers only an authenticated
/// workbench client with `files.read`.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LocateEntry {
    pub base: LocateBase,
    /// The paths as the program or the document wrote them, at most
    /// [`LocateEntry::PATHS`]. A path of more than
    /// [`LocateEntry::PATH_BYTES`] is no link.
    pub paths: Vec<String>,
    /// The worktrees that the client knows, as `folder.open` answered them:
    /// the engine finds an entry only in an open one of these, and each
    /// other path is outside the worktrees of the client.
    pub worktrees: Vec<String>,
    /// Whether a file outside the worktrees gives [`Location::Loose`]. The
    /// client MUST ask for one only for a link that the user can click.
    pub outside: bool,
}

impl LocateEntry {
    pub const PATHS: usize = 128;
    pub const PATH_BYTES: usize = 4096;
}

/// What the paths of [`LocateEntry`] are relative to.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LocateBase {
    /// The output of a terminal. A path is absolute, starts with `~/` or
    /// `~\` for the home folder of the user of the engine, or is relative.
    /// The engine tries a relative path in each of these folders that it
    /// knows, in this order: the one that the shell reported last, the one
    /// of the foreground process of the session, and the one where the
    /// session started.
    #[serde(rename_all = "camelCase")]
    Terminal {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reported: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        started: Option<String>,
    },
    /// A document of an open worktree, by its path in it. A path is relative
    /// to the folder of the document, or to the worktree when it starts with
    /// `/`, as on GitHub.
    #[serde(rename_all = "camelCase")]
    Document { worktree: String, path: String },
}

/// The loose file of a token that `entry.locate` gave this connection, for
/// a local desktop action, such as an open in another app. Only a client on
/// the computer of the engine gets its path.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResolveLoose {
    pub token: String,
}

/// The loose file of a token that `entry.locate` gave this connection, for
/// a tab: `entry.openLoose` answers its path, which the tab shows, and the
/// token reaches that one file. A client on another computer only reads it.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LooseRef {
    pub token: String,
}

/// Writes the text of the loose file of a token that `entry.openLoose`
/// keeps, as [`WriteFile`] writes a file of a worktree, only over the file
/// that is there.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WriteLoose {
    pub token: String,
    pub text: String,
    /// The version of the file that the text replaces.
    pub expected: String,
}

/// Makes a new file with the text at an absolute path outside the worktrees
/// that the client knows, which the user chose in a save dialog of the
/// system. Only a client on the computer of the engine makes one, never
/// over a file that is there, and only on a drive of that computer.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateLoose {
    /// The absolute path of the new file.
    pub path: String,
    pub text: String,
    /// The worktrees that the client knows, as `folder.open` answered them:
    /// a path in an open one of these is refused, because the client writes
    /// it with `file.write`.
    pub worktrees: Vec<String>,
}

/// The new file of [`CreateLoose`]: the token that a tab keeps, as
/// `entry.openLoose` keeps one, the name of the file, and its version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LooseCreated {
    pub token: String,
    pub name: String,
    pub version: String,
}

/// Where each path of [`LocateEntry`] is, in their order. The answer never
/// holds the absolute path that the engine found, so it never tells the home
/// folder or a folder out of the reach of the client.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Located {
    pub located: Vec<Location>,
}

/// The place of a located path.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Location {
    /// An entry of an open worktree: the worktree, as the client opened it,
    /// and the path in it, with `/` between the names.
    #[serde(rename_all = "camelCase")]
    Worktree {
        worktree: String,
        path: String,
        entry: EntryKind,
    },
    /// A file outside the open worktrees, which an opaque token names for
    /// this connection only. The token reaches that one file, never its
    /// folder, and ends after 10 minutes, when the connection ends, and when
    /// the file changes. `name` is the name of the file, for the menus.
    #[serde(rename_all = "camelCase")]
    Loose { token: String, name: String },
    /// A path in an open worktree of the client where no entry is.
    #[serde(rename_all = "camelCase")]
    Missing { worktree: String, path: String },
    /// No link: a path outside the open worktrees that does not exist, and a
    /// path that the client does not reach or that is not a file or a folder.
    /// Each case gives this one answer.
    None,
    /// The engine did not find the place in time, such as on a drive that
    /// does not answer. The client MUST NOT keep it as an answer: another
    /// request can find the place.
    Late,
}

/// Reads the git status of a worktree.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadStatus {
    /// The absolute path of the worktree.
    pub worktree: String,
}

/// A path with a git status, relative to its worktree, with `/` between the
/// names. A folder that git reports as a whole, such as an ignored or an
/// untracked folder, ends with `/`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChangedPath {
    pub path: String,
    pub status: GitStatus,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum GitStatus {
    Added,
    Modified,
    Deleted,
    Untracked,
    Conflict,
    Ignored,
}

/// Starts a terminal session: the shell of a profile of the engine, in a
/// pseudo-terminal of this size.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateSession {
    /// 2 to 500.
    pub columns: u16,
    /// 1 to 200.
    pub rows: u16,
    /// The open worktree where the shell starts. None is the projects root.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    /// A shell profile name. None selects the default shell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    /// The key of the workspace that the session belongs to. Since protocol
    /// 5.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct ListAgents {}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ReadAgentUsage {
    pub agent: MailAgent,
    /// Read a pull provider even when the engine has a fresh report.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub refresh: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct AgentUsageChanged {
    pub agent: MailAgent,
}

/// Times are UTC seconds. Only the client converts them to local time.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AgentUsage {
    pub agent: MailAgent,
    #[schemars(range(min = 1, max = 253402300799u64))]
    pub updated_at: Option<u64>,
    pub stale: bool,
    #[schemars(length(max = 128))]
    pub windows: Vec<Allowance>,
    pub details: Option<UsageDetails>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Allowance {
    pub group: Option<String>,
    pub period: String,
    /// A value of 10000 means the full allowance remains.
    #[schemars(range(max = 10000))]
    pub remaining_bps: u16,
    #[schemars(range(min = 1, max = 253402300799u64))]
    pub resets_at: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UsageDetails {
    pub lifetime_tokens: Option<u64>,
    pub session_input_tokens: Option<u64>,
    pub session_output_tokens: Option<u64>,
    pub session_cost_micros_usd: Option<u64>,
}

/// Reads the live state of the mail on the engine: the runs and the rooms.
/// The messages are in the history (`mail.history`).
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
pub struct ReadMail {}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum MailAgent {
    Claude,
    Codex,
    Agy,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct MailPeer {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine: Option<String>,
    pub engine: String,
    pub platform: String,
    pub workspace: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailRun {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    pub id: String,
    pub agent: MailAgent,
    pub remote: Option<MailPeer>,
    /// The public mail ID of the agent that launched the terminal of this
    /// run. Only `mail.read` of the owner has it, never a peer. Since
    /// protocol 15.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launched_by: Option<String>,
    /// The terminal session of this run. Only `mail.read` of the owner has
    /// it, never a peer. Since protocol 15.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
    /// The profile, the model and the effort of the launch of the terminal
    /// of this run, which an agent launched. Only `mail.read` of the owner
    /// has it, never a peer. Since protocol 15.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch: Option<MailRunLaunch>,
}

/// How an agent launched the terminal of a run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailRunLaunch {
    pub profile: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct MailRoom {
    pub id: String,
    pub description: String,
    pub members: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct MailSnapshot {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rooms: Option<Vec<MailRoom>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine: Option<String>,
    pub runs: Vec<MailRun>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct MailChanged {}

/// An agent ledger or a room log of the mail history.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct MailHistoryTarget {
    pub kind: MailHistoryKind,
    /// The public ID of an agent, or the ID of a room.
    pub id: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum MailHistoryKind {
    Agent,
    Room,
}

/// Reads the index of the mail history, or one page of a ledger or a room
/// log, newest first.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadMailHistory {
    /// Without a target, the answer is the index: each ledger and room log,
    /// without bodies.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<MailHistoryTarget>,
    /// The `nextCursor` of the previous page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    /// The number of records, 50 by default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(range(min = 1, max = 100))]
    pub limit: Option<u32>,
}

/// Clears one ledger or room log, or without a target the whole history.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ClearMailHistory {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<MailHistoryTarget>,
}

/// The index of the mail history, or one page of records.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailHistory {
    pub agents: Vec<MailHistoryAgent>,
    pub rooms: Vec<MailHistoryRoom>,
    pub records: Vec<MailRecord>,
    pub next_cursor: Option<String>,
}

/// The ledger of one public agent ID.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailHistoryAgent {
    pub id: String,
    pub agent: Option<MailAgent>,
    pub workspace: String,
    pub updated_ms: u64,
    /// A limit, the end of the day, or a full queue of the history dropped
    /// an unacknowledged letter.
    pub lost: bool,
    pub messages: u32,
    /// The changes of the ledger that the engine could not save in the last
    /// day, such as when the queue of its history was full. Earlier engines
    /// omit it.
    #[serde(default)]
    pub unsaved: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailHistoryRoom {
    pub id: String,
    pub updated_ms: u64,
    pub records: u32,
    /// The changes of the room log that the engine could not save in the
    /// last day. Earlier engines omit it.
    #[serde(default)]
    pub unsaved: u32,
}

/// A sender, a recipient or the agent of a room change, as the engine saw
/// it at that time.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailParty {
    pub id: String,
    pub agent: Option<MailAgent>,
    pub workspace: String,
    pub machine: Option<String>,
}

/// The result of a delivery: `pending` has no receipt yet, `absent` is a
/// room member that left the roster before the send, and `failed` is a peer
/// engine that the engine could not reach.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum MailDeliveryState {
    Pending,
    Accepted,
    Duplicate,
    Full,
    Gone,
    Absent,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailDelivery {
    pub party: MailParty,
    /// The message of this recipient in a room send.
    pub message: Option<String>,
    pub delivery: MailDeliveryState,
    pub acked_ms: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum MailRecordKind {
    Message,
    Join,
    Leave,
    Describe,
    /// An agent launched a terminal. Since protocol 15.
    Launch,
}

/// The terminal that an agent launched, in its ledger.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailLaunch {
    pub profile: String,
    /// The terminal session that the launch started.
    pub session: String,
    /// The absolute path of the folder of the session.
    pub folder: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// The first prompt, absent for a shell or a record from an earlier engine.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    /// The public mail ID of the agent in the new terminal, once it
    /// registered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub child: Option<String>,
}

/// A message, or in a room log also a join, a leave or a new description.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailRecord {
    pub kind: MailRecordKind,
    pub id: String,
    pub time_ms: u64,
    /// The sender of a message, or the agent of a room change.
    pub from: MailParty,
    /// Each recipient of a message. A room change has none.
    pub to: Vec<MailDelivery>,
    pub room: Option<String>,
    pub broadcast: bool,
    pub reply_to: Option<String>,
    pub body: Option<String>,
    pub description: Option<String>,
    /// The terminal of a launch. Since protocol 15.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch: Option<MailLaunch>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct AgentProgram {
    pub command: String,
    pub path: Option<String>,
    /// The last report for display until the first live usage answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<AgentUsage>,
}

/// Lists the terminal profiles of the engine.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListProfiles {}

/// A shell that the engine can start in a terminal session.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TerminalProfile {
    /// The name, which `session.create` takes: one name for each profile.
    pub name: String,
    /// The absolute path of the program.
    pub program: String,
    /// The arguments of the program.
    pub arguments: Vec<String>,
    /// Whether the operating system names this shell as the shell of the
    /// user. At most one profile is the default.
    pub default: bool,
}

/// Lists the terminal sessions.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListSessions {
    /// Keep receiving session.ended for each listed session after detach.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub watch_ends: Option<bool>,
}

/// Names a terminal session.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionRef {
    /// The id of the session: 16 lowercase hexadecimal digits.
    pub session: String,
}

/// A terminal that can render output without answering its queries.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AttachSession {
    pub session: String,
    /// Accept output frames of kind 2. Older engines ignore this field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passive_output: Option<bool>,
    /// Requested lines of normal screen history. Omit to keep the current limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scrollback: Option<u32>,
}

impl From<SessionRef> for AttachSession {
    fn from(target: SessionRef) -> Self {
        Self {
            session: target.session,
            passive_output: None,
            scrollback: None,
        }
    }
}

/// Input for the program of a session.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WriteSession {
    pub session: String,
    /// The input bytes in Base64 (RFC 4648, with padding).
    pub data: String,
}

/// One part of an image for a terminal. Only the engine selects the name.
/// The first part omits `upload` and starts at zero.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StageImage {
    pub session: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upload: Option<String>,
    pub offset: u32,
    pub total: u32,
    /// PNG bytes in Base64, with padding.
    pub data: String,
}

/// The system whose terminal the client uses to quote a path for an agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum ImagePlatform {
    Windows,
    Macos,
    Linux,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImageStage {
    pub upload: String,
    pub received: u32,
    pub platform: ImagePlatform,
    /// Only the last part returns a path, after validation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

/// Consume one upload. Without text, discard it. With text, paste a single
/// quoted word into the same terminal. The engine never opens the text.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FinishImage {
    pub session: String,
    pub upload: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

/// A new size of a session.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResizeSession {
    pub session: String,
    pub columns: u16,
    pub rows: u16,
    /// The pixel extent of the grid, without the scrollbar and padding.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pixels: Option<TerminalPixels>,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, JsonSchema)]
pub struct TerminalPixels {
    pub width: u16,
    pub height: u16,
}

/// A terminal session.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    /// The last title that the program set, or the name of the shell program,
    /// or the launch profile of a session that an agent launched.
    pub title: String,
    /// The absolute path of the folder where the shell started.
    pub folder: String,
    pub columns: u16,
    pub rows: u16,
    /// The key of the workspace that the session belongs to, or none. Since
    /// protocol 5.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    /// The launch of an agent that started the session, or none for a
    /// terminal of the user. Since protocol 15.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launched: Option<SessionLaunch>,
    /// The command language of the program that started the session, which
    /// never changes, for a paste of paths. Earlier engines leave it out, and
    /// a client then pastes no paths (`docs/architecture/terminals.md`,
    /// "Dropped paths").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<SessionShell>,
    /// The release of the earlier engine on the same computer that runs the
    /// session, from the names of its files, which only the primary engine
    /// sets in `session.list`. None for a session of the engine of the
    /// connection (`docs/architecture/engine.md`, "Engine versions").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_version: Option<String>,
}

/// The command language that a terminal session reads, by the program that
/// started it (`docs/architecture/terminals.md`, "Dropped paths"): `posix`
/// for a POSIX shell, such as sh, bash, zsh, dash or ksh, on a system with
/// paths that start with `/`, `fish`, `powershell` for PowerShell or Windows
/// PowerShell, `cmd` for the Command Prompt of Windows, `msys` for the bash
/// of Git for Windows (Git Bash), which reads `C:\a` as `/c/a`, `agent` for
/// an agent that a launch started, and `other` for another program or
/// another POSIX shell on Windows, such as WSL, which reads other paths than
/// those of the engine.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum SessionShell {
    Posix,
    Fish,
    #[serde(rename = "powershell")]
    PowerShell,
    Cmd,
    Msys,
    Agent,
    Other,
}

/// How an agent launched a terminal session (`docs/architecture/terminals.md`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionLaunch {
    /// The ID of the launch.
    pub id: String,
    /// The terminal session of the agent that launched it.
    pub parent_id: String,
    /// The public mail ID of the agent that launched it, if it had one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_agent: Option<String>,
    /// The program of the agent that launched it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_program: Option<MailAgent>,
    /// The launch profile: `claude`, `codex`, `agy` or `shell`.
    pub profile: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// The size of the first prompt in UTF-8 bytes. Only the ledger keeps the text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_bytes: Option<usize>,
    /// 1: a launched session never launches another one.
    pub depth: u8,
    /// UTC milliseconds.
    pub launched_ms: u64,
}

/// Resumes one workspace on the current connection, without changing its watch.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResumeWorkspace {
    pub target: ResumeTarget,
}

// Accept the two obsolete hints during a handover from 0.21 without
// relaxing the check of any other member or sending the hints again.
impl<'de> Deserialize<'de> for ResumeWorkspace {
    fn deserialize<D: serde::Deserializer<'de>>(input: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Params {
            target: ResumeTarget,
            #[serde(default, rename = "worktreeRoot", alias = "worktree_root")]
            _base: Option<serde::de::IgnoredAny>,
            #[serde(default, rename = "approvals")]
            _approvals: Option<serde::de::IgnoredAny>,
        }
        Ok(Self {
            target: Params::deserialize(input)?.target,
        })
    }
}

/// The last permitted recent workspace, or a path with the rules of [`OpenWorkspace`].
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ResumeTarget {
    Last,
    Path {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        approve: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        picked_folder_version: Option<String>,
    },
}

/// The workspace is absent only when there was no accessible recent workspace.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct Resumed {
    pub opened: Option<ResumedWorkspace>,
    pub sessions: ResumeSessions,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ResumedWorkspace {
    pub workspace: Workspace,
    pub projects: ResumeProjects,
}

/// The list is authoritative only on success.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum ResumeSessions {
    Listed { value: Vec<SessionInfo> },
    Failed { error: EngineError },
}

/// One slot per visible project, or a single marker when the list cannot fit.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum ResumeProjects {
    Entries { entries: Vec<ResumeProject> },
    Deferred { deferred: bool },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum ResumeProject {
    Opened { value: Repository },
    Failed { error: EngineError },
    Deferred { deferred: bool },
}

/// Opens a workspace (`docs/architecture.md`, "Workspaces").
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OpenWorkspace {
    /// Watch the definition only. A folder stops the previous watch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watch: Option<bool>,
    /// The absolute path of a workspace file, whose name ends with
    /// `.vvorkflow-workspace`, or of a folder, which is a workspace of one
    /// project.
    pub path: String,
    /// The user asked for this open, so the owner shares the workspace and
    /// the projects that it shows now with the devices that reach this
    /// engine (`docs/architecture/peers.md`, "Shared workspaces"). The app
    /// sets it for each open that the user asks for, never for the restore
    /// of the last workspace. The engine takes it only from a client on its
    /// own computer, and ignores it from a remote client, except with
    /// `pickedFolderVersion`. Earlier clients omit it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approve: Option<bool>,
    /// The `folderVersion` of the [`FolderListing`] of the folder that the
    /// user picked in the folder picker of a remote window. The path MUST
    /// then be that folder, with that identity (`conflict` when it
    /// changed), and the open neither watches nor reads a workspace file.
    /// With `approve`, the open of a device that may run terminals shares
    /// the folder as an open of the owner does
    /// (`docs/architecture/peers.md`, "Shared workspaces"); else the open
    /// has the reach of each remote open. It grants nothing. Since protocol
    /// 21.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picked_folder_version: Option<String>,
}

/// Writes a workspace file.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WriteWorkspace {
    /// Last version read, or an empty string to create. Earlier clients omit it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_version: Option<String>,
    /// The absolute path of the file, whose name ends with
    /// `.vvorkflow-workspace`.
    pub path: String,
    /// The absolute paths of the projects. The file keeps a path in the
    /// folder of the file as a path relative to that folder.
    pub projects: Vec<String>,
    pub settings: WorkspaceSettings,
}

/// The settings of a workspace (`docs/architecture.md`, "Settings").
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSettings {
    /// The name of a terminal profile of the engine. None leaves the setting
    /// to the app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_profile: Option<String>,
    /// Wrap long lines in the editor. None inherits the app setting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editor_word_wrap: Option<bool>,
    /// The width of a tab in columns. None inherits the app setting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(range(min = 1, max = 8))]
    pub editor_tab_size: Option<u8>,
    /// The whitespace to show in the editor. None inherits the app setting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editor_whitespace: Option<EditorWhitespace>,
}

/// Which whitespace the editor marks.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum EditorWhitespace {
    #[default]
    None,
    Selection,
    Trailing,
    All,
}

/// A workspace that the engine opened.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    /// SHA-256 of the file bytes. Null for folders or a filtered list.
    pub version: Option<String>,
    /// The canonical path of the workspace file, or of the folder of its one
    /// project: the key of its state and of its sessions.
    pub key: String,
    /// The name of the file without its extension, or the name of the folder.
    pub name: String,
    /// The absolute path of the workspace file, or none for a workspace of
    /// one project.
    pub file: Option<String>,
    /// The absolute paths of its projects, in the order of the file.
    pub projects: Vec<String>,
    pub settings: WorkspaceSettings,
    /// The state of its tabs that the web UI kept, or none.
    pub state: Option<serde_json::Value>,
}

/// Lists the recent workspaces of the engine.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListRecentWorkspaces {}

/// A workspace that opened before.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecentWorkspace {
    pub key: String,
    pub name: String,
    /// The absolute path of the workspace file, or none for a workspace of
    /// one project, whose key is the path of its folder.
    pub file: Option<String>,
    /// The number of unsaved drafts in the last state that a client on the
    /// computer of the engine kept, as that client counted them. None when
    /// no such state had a count, and for a remote client, whose drafts stay
    /// on its own device. Since protocol 16.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drafts: Option<u32>,
}

/// Keeps the state of the tabs of a workspace.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SaveWorkspaceState {
    /// The key of the workspace.
    pub key: String,
    /// The state, which the engine keeps as it is: at most 16 MiB as JSON.
    pub state: serde_json::Value,
    /// The number of unsaved drafts in the state, which the client counts,
    /// so that the engine never reads the state. The recent workspace keeps
    /// it. Since protocol 16.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drafts: Option<u32>,
}

/// Takes a workspace out of the recent workspaces. The engine refuses it
/// (`failedPrecondition`) while a terminal of the workspace runs, while its
/// last state has an unsaved draft, and while a workbench shows it.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ForgetWorkspace {
    /// The key of the workspace.
    pub key: String,
}

/// A message that the engine sends without a request, to the clients that
/// watch its subject, as a text frame. The app core also sends
/// `connection.closed` to the web UI; the engine never sends it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "event", content = "params")]
pub enum Event {
    /// A newer primary took over this profile. Local workbenches only.
    #[serde(rename = "engine.retired")]
    EngineRetired(Done),
    /// The size of a session changed. The output after it is for this size.
    #[serde(rename = "session.resized")]
    SessionResized(SessionResized),
    /// A session ended. Nothing of the session comes after it.
    #[serde(rename = "session.ended")]
    SessionEnded(SessionEnded),
    /// Files of a watched worktree changed.
    #[serde(rename = "worktree.changed")]
    WorktreeChanged(WorktreeChanged),
    /// Read the watched workspace again. No file content on the stream.
    #[serde(rename = "workspace.changed")]
    WorkspaceChanged(Done),
    /// Invalidate the last mail snapshot. No private data on the stream.
    #[serde(rename = "mail.changed")]
    MailChanged(MailChanged),
    /// The engine has a new or stale allowance report. Carry no account data.
    #[serde(rename = "agent.usageChanged")]
    AgentUsageChanged(AgentUsageChanged),
    /// An agent asks the workbench of its workspace to open a file or a diff
    /// in a background tab. Since protocol 15.
    #[serde(rename = "ide.open")]
    IdeOpen(IdeOpen),
    /// A terminal session started in a watched workspace. Since protocol 15.
    #[serde(rename = "session.created")]
    SessionCreated(Box<SessionInfo>),
    /// Read the launch policy again. Since protocol 15.
    #[serde(rename = "agent.launchPolicyChanged")]
    LaunchPolicyChanged(LaunchPolicyChanged),
    /// Read the agent catalog again. Since protocol 15.
    #[serde(rename = "agent.catalogChanged")]
    AgentCatalogChanged(AgentCatalogChanged),
    /// The connection of the app core to the engine ended.
    #[serde(rename = "connection.closed")]
    ConnectionClosed(ConnectionClosed),
    /// The connection of the primary engine to the earlier engine of these
    /// sessions ended, and the attachments of the client with it, while the
    /// connection of the client stays. The client attaches again each of
    /// them that a terminal shows. Since protocol 21.
    #[serde(rename = "session.detached")]
    SessionDetached(SessionDetached),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionResized {
    pub session: String,
    pub columns: u16,
    pub rows: u16,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionEnded {
    pub session: String,
    /// The exit code of the shell: 0 to 4,294,967,295, or none.
    pub exit_code: Option<u32>,
    /// The signal that ended the shell, or none. Always none on Windows.
    pub signal: Option<i32>,
}

/// The changes of a watched worktree, in 100 ms or more.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeChanged {
    /// The absolute path of the worktree, as `folder.open` answered it.
    pub worktree: String,
    /// At most 256 changed paths, relative to the worktree, with `/` between
    /// the names; or none, when each path of the worktree can be new.
    pub paths: Option<Vec<String>>,
    /// The changes leave the names and kinds in folder listings unchanged.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub listing_unchanged: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionClosed {}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionDetached {
    /// The ids of the sessions of that earlier engine.
    pub sessions: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct LaunchPolicyChanged {}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct AgentCatalogChanged {}

/// A file or a diff that an agent asks the workbench to open.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IdeOpen {
    /// The key of the workspace.
    pub workspace: String,
    /// The absolute path of an open worktree of the workspace.
    pub worktree: String,
    /// The path of the file, relative to the worktree, with `/` between the
    /// names.
    pub path: String,
    pub kind: IdeOpenKind,
    /// The line, from 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    /// The column, from 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
    /// The program of the agent that asks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<MailAgent>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum IdeOpenKind {
    File,
    Diff,
}

/// Reads the launch policy of the engine.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
pub struct ReadLaunchPolicy {}

/// The program and the arguments that the owner sets for an agent program
/// in **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").
/// An empty program is the program that the engine finds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct AgentCommand {
    pub program: String,
    pub args: AgentArguments,
}

/// The arguments of an [`AgentCommand`]: the line as the owner entered it,
/// or the list of separate arguments of older settings, which stays as it is
/// until the owner edits it. Only the engine knows the shell that reads the
/// line.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum AgentArguments {
    Line(String),
    List(Vec<String>),
}

impl Default for AgentArguments {
    fn default() -> Self {
        Self::Line(String::new())
    }
}

/// The [`AgentCommand`] of each agent program of an engine, or none for the
/// program that the engine finds with no arguments.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
pub struct AgentCommands {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claude: Option<AgentCommand>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex: Option<AgentCommand>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agy: Option<AgentCommand>,
}

impl AgentCommands {
    /// The command of the agent program `agent`: `claude`, `codex` or `agy`.
    pub fn get(&self, agent: &str) -> Option<&AgentCommand> {
        match agent {
            "claude" => self.claude.as_ref(),
            "codex" => self.codex.as_ref(),
            "agy" => self.agy.as_ref(),
            _ => None,
        }
    }

    /// The commands of the entries `<prefix><agent>` of `entries`, such as
    /// the entries `local:claude` of the settings of the app.
    pub fn of_entries<'a>(
        entries: impl IntoIterator<Item = (&'a String, &'a AgentCommand)>,
        prefix: &str,
    ) -> Self {
        let mut commands = Self::default();
        for (key, command) in entries {
            let slot = match key.strip_prefix(prefix) {
                Some("claude") => &mut commands.claude,
                Some("codex") => &mut commands.codex,
                Some("agy") => &mut commands.agy,
                _ => continue,
            };
            *slot = Some(command.clone());
        }
        commands
    }
}

/// What the owner lets agents launch through `vv ide`
/// (`docs/architecture/limits.md`). Each field has a default, so the policy
/// of an engine without a file is off.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentLaunchPolicy {
    pub enabled: bool,
    /// The launched sessions that run at once: 1 to 4.
    pub max_concurrent: u8,
    pub profiles: LaunchProfiles,
}

impl Default for AgentLaunchPolicy {
    fn default() -> Self {
        Self {
            enabled: false,
            max_concurrent: 2,
            profiles: LaunchProfiles::default(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct LaunchProfiles {
    pub claude: AgentLaunchProfile,
    pub codex: AgentLaunchProfile,
    pub agy: AgentLaunchProfile,
    pub shell: ShellLaunchProfile,
}

/// The models and the efforts that an agent may launch with.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentLaunchProfile {
    pub enabled: bool,
    pub models: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_model: Option<String>,
    pub efforts: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<String>,
}

/// The answer of `agent.setLaunchPolicy`. Since protocol 15.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LaunchPolicySaved {
    /// The policy that the engine keeps: the new one, or, when it refused
    /// the new one, the one before.
    pub policy: AgentLaunchPolicy,
    /// Each reason why the engine refused the new policy, at its field. None
    /// when the engine keeps the new policy.
    pub problems: Vec<LaunchPolicyProblem>,
}

/// A reason why the engine refused a launch policy.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LaunchPolicyProblem {
    /// The profile of the field, or none for a field of the whole policy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<LaunchProfileName>,
    pub field: LaunchPolicyField,
    /// A sentence for the owner.
    pub message: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum LaunchProfileName {
    Claude,
    Codex,
    Agy,
    Shell,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum LaunchPolicyField {
    MaxConcurrent,
    Models,
    DefaultModel,
    Efforts,
    DefaultEffort,
}

/// A shell has no model and no effort.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct ShellLaunchProfile {
    pub enabled: bool,
}

/// Reads the models and the efforts that the agent programs offer.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
pub struct ReadAgentCatalog {
    /// Asks the programs again before the answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh: Option<bool>,
}

/// The models and the efforts of one agent program.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AgentCatalog {
    pub agent: MailAgent,
    /// The version of the program, or none when it was not found.
    pub cli_version: Option<String>,
    /// UTC milliseconds of the last good read, or none.
    pub updated_at: Option<u64>,
    /// Where the last good read came from, or none.
    pub source: Option<AgentCatalogSource>,
    pub models: Vec<CatalogModel>,
    pub efforts: Vec<String>,
    /// The program changed since the last good read.
    #[serde(default)]
    pub stale: bool,
    /// Why the last read failed. The last good read stays.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum AgentCatalogSource {
    /// The program listed its models.
    Cli,
    /// The aliases that the program documents.
    Aliases,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModel {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub is_default: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub efforts: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<String>,
}

/// Sends the IDE events of one workspace to this connection, or with no
/// workspace ends the watch.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WatchIde {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
}

/// The kinds of the binary frames of the terminal output.
pub const FRAME_OUTPUT: u8 = 0;
pub const FRAME_SCREEN: u8 = 1;
/// Output for a terminal that must draw it without answering queries.
pub const FRAME_PASSIVE_OUTPUT: u8 = 2;
/// The bytes of a session id in a binary frame.
pub const SESSION_ID_LENGTH: usize = 16;

/// A binary frame of a session: byte 0 is the kind, and bytes 1 to 16 are the
/// session id. An output frame has the next bytes of the program; a screen
/// frame has the columns and the rows as big-endian numbers, then the screen
/// bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Frame<'a> {
    Output {
        passive: bool,
        session: &'a str,
        bytes: &'a [u8],
    },
    Screen {
        session: &'a str,
        columns: u16,
        rows: u16,
        bytes: &'a [u8],
    },
}

impl<'a> Frame<'a> {
    /// The bytes of the frame. A session id is always 16 ASCII characters.
    pub fn encode(&self) -> Vec<u8> {
        let (kind, session, bytes) = match self {
            Frame::Output {
                session,
                bytes,
                passive,
            } => (
                if *passive {
                    FRAME_PASSIVE_OUTPUT
                } else {
                    FRAME_OUTPUT
                },
                session,
                bytes,
            ),
            Frame::Screen { session, bytes, .. } => (FRAME_SCREEN, session, bytes),
        };
        let mut out = Vec::with_capacity(1 + SESSION_ID_LENGTH + 4 + bytes.len());
        out.push(kind);
        out.extend_from_slice(session.as_bytes());
        if let Frame::Screen { columns, rows, .. } = self {
            out.extend_from_slice(&columns.to_be_bytes());
            out.extend_from_slice(&rows.to_be_bytes());
        }
        out.extend_from_slice(bytes);
        out
    }

    /// Reads a frame, or none for bytes that are not a frame.
    pub fn decode(data: &'a [u8]) -> Option<Frame<'a>> {
        let (&kind, rest) = data.split_first()?;
        if rest.len() < SESSION_ID_LENGTH {
            return None;
        }
        let (session, rest) = rest.split_at(SESSION_ID_LENGTH);
        let session = std::str::from_utf8(session).ok()?;
        match kind {
            FRAME_OUTPUT | FRAME_PASSIVE_OUTPUT => Some(Frame::Output {
                passive: kind == FRAME_PASSIVE_OUTPUT,
                session,
                bytes: rest,
            }),
            FRAME_SCREEN if rest.len() >= 4 => Some(Frame::Screen {
                session,
                columns: u16::from_be_bytes([rest[0], rest[1]]),
                rows: u16::from_be_bytes([rest[2], rest[3]]),
                bytes: &rest[4..],
            }),
            _ => None,
        }
    }
}

/// Reads a text file of a worktree.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadFile {
    /// The absolute path of the worktree, as `folder.open` answered it.
    pub worktree: String,
    /// The file, relative to the worktree, with `/` between the names.
    pub path: String,
}

/// The text of a file, and its version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileText {
    /// The bytes of the file as UTF-8, with nothing changed: the line endings
    /// and a byte order mark stay.
    pub text: String,
    /// The SHA-256 of the bytes, as 64 lowercase hexadecimal characters.
    pub version: String,
}

/// Writes the text of a file of a worktree.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WriteFile {
    /// The absolute path of the worktree, as `folder.open` answered it.
    pub worktree: String,
    /// The file, relative to the worktree, with `/` between the names.
    pub path: String,
    pub text: String,
    /// The version of the file that the text replaces. With none, the engine
    /// makes a new file, and refuses a name that is there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected: Option<String>,
}

/// The version of a file after a write.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileVersion {
    /// The SHA-256 of the bytes, as 64 lowercase hexadecimal characters.
    pub version: String,
}

/// Reads the text of a file in the commit `HEAD` of its worktree, for the
/// diff.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ShowFile {
    /// The absolute path of the worktree, as `folder.open` answered it.
    pub worktree: String,
    /// The file, relative to the worktree, with `/` between the names.
    pub path: String,
}

/// The largest part of a file that one `file.readRange` answers: 1 MiB.
pub const MAX_RANGE: u32 = 1024 * 1024;

/// The largest offset and size of a file in the protocol, which a number of
/// JSON keeps exact: 2^53 − 1.
pub const MAX_OFFSET: u64 = (1 << 53) - 1;

/// Reads a part of a regular file of a worktree, of each size, for a viewer
/// of images, videos, and sounds.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadRange {
    /// The absolute path of the worktree, as `folder.open` answered it.
    pub worktree: String,
    /// The file, relative to the worktree, with `/` between the names.
    pub path: String,
    /// The first byte of the part, at most 2^53 − 1.
    pub offset: u64,
    /// The largest number of bytes of the part, from 0 to 1,048,576.
    pub length: u32,
    /// The revision of an earlier read. The engine refuses the read when the
    /// file has another one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
}

/// A part of a file, its size, and its revision.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileRange {
    /// The bytes of the part, in Base64 (RFC 4648, with padding).
    pub data: String,
    /// The size of the file.
    pub size: u64,
    /// An opaque text that changes when the file is another file, has
    /// another size, or has another time of change.
    pub revision: String,
}

/// A file that a client copies to its own computer: an entry of an open
/// worktree, or the loose file of a token that `entry.locate` gave this
/// connection.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CopySource {
    /// A regular file of an open worktree, as `file.readRange` reads it.
    #[serde(rename_all = "camelCase")]
    Entry {
        /// The absolute path of the worktree, as `folder.open` answered it.
        worktree: String,
        /// The file, relative to the worktree, with `/` between the names.
        path: String,
    },
    /// The loose file of a token of [`Location::Loose`]. The token holds
    /// only on its connection and while the file is the same.
    #[serde(rename_all = "camelCase")]
    Loose { token: String },
}

/// Reads a part of a file for a copy on the computer of the client, with
/// what the client needs to check the copy, and never the path of the file.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadCopyRange {
    pub source: CopySource,
    /// The first byte of the part, at most 2^53 − 1.
    pub offset: u64,
    /// The largest number of bytes of the part, from 0 to 1,048,576.
    pub length: u32,
    /// The revision of an earlier read. The engine refuses the read when the
    /// file has another one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
}

/// A part of a file for a copy, with its size, its revision, its name, its
/// execute bit, and the generation of the connection.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CopyRange {
    /// The bytes of the part, in Base64 (RFC 4648, with padding).
    pub data: String,
    /// The size of the file.
    pub size: u64,
    /// An opaque text that changes when the file is another file, has
    /// another size, or has another time of change.
    pub revision: String,
    /// The name of the file, as the engine found it.
    pub name: String,
    /// Whether the file has an execute bit of Unix, for the owner, the group
    /// or the others. A system with no such bit, as Windows, gives none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub executable: Option<bool>,
    /// An opaque text that stays the same for the whole connection. A change
    /// of what the engine shares ends the connection, so a copy of another
    /// generation may come from a policy that no longer holds.
    pub generation: String,
}

/// Makes a folder in a worktree.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateDirectory {
    /// The absolute path of the worktree, as `folder.open` answered it.
    pub worktree: String,
    /// The new folder, relative to the worktree, with `/` between the names.
    pub path: String,
}

/// Gives a file, a folder, or a symbolic link a new path in its worktree.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenameEntry {
    /// The absolute path of the worktree, as `folder.open` answered it.
    pub worktree: String,
    /// The entry, relative to the worktree.
    pub from: String,
    /// The new path, relative to the worktree.
    pub to: String,
}

/// A snapshot of HEAD and the two columns of git status.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct GitState {
    pub revision: String,
    pub branch: String,
    pub head: String,
    pub changes: Vec<GitChange>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct GitChange {
    pub path: String,
    pub index: String,
    pub working: String,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum GitAction {
    Stage,
    Unstage,
    Commit,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct GitUpdate {
    /// Zero-based rows in the reviewed patch. Omit for whole-file operations.
    pub rows: Option<Vec<u32>>,
    pub worktree: String,
    pub action: GitAction,
    /// One path or a commit message.
    pub value: String,
    pub expected: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct GitHistory {
    pub worktree: String,
    pub path: Option<String>,
    pub line: Option<u32>,
    pub commit: Option<String>,
    pub graph: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct GitSnapshot {
    pub worktree: String,
    pub path: String,
    /// The index, a full commit ID or its first parent.
    pub revision: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct GitCommitFiles {
    pub base: Option<String>,
    pub worktree: String,
    pub commit: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct GitCommit {
    pub parents: Vec<String>,
    pub refs: String,
    pub commit: String,
    pub author: String,
    pub time: i64,
    /// The first line of the message.
    pub summary: String,
    /// The full message, with the summary as its first line. An earlier
    /// engine omits it, and the client then shows the summary.
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct GitPatch {
    pub worktree: String,
    pub path: String,
    pub staged: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct Patch {
    pub revision: String,
    pub patch: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct GitBlame {
    pub worktree: String,
    pub path: String,
    pub line: u32,
    pub version: String,
    /// Only send the live buffer if the editor has unsaved changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contents: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct Attribution {
    pub original: u32,
    pub path: String,
    pub author: String,
    pub time: i64,
    /// Empty for a line that has no commit.
    pub commit: String,
    pub summary: String,
    pub branch: String,
    pub contains: Vec<String>,
}

/// The paths relative to one open worktree.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct FileList {
    pub paths: Vec<String>,
    pub truncated: bool,
}

/// Finds text in the selected files of one open worktree.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SearchText {
    /// The absolute path of the worktree, as `folder.open` answered it.
    pub worktree: String,
    /// 1 to 1,000 characters.
    pub query: String,
    /// Whether the letter case counts.
    pub match_case: bool,
    /// Whether a match is a whole word.
    pub whole_word: bool,
    /// Whether the query is a regular expression of the Rust crate `regex`.
    pub regex: bool,
    #[serde(default)]
    pub include: String,
    #[serde(default)]
    pub exclude: String,
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub include_ignored: bool,
}

/// Confirmed matches in a single snapshot of a file.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct ReplaceMatches {
    pub search: SearchText,
    pub path: String,
    pub replacement: String,
    pub expected: String,
    pub count: u32,
    /// The match to replace, from 0 among the first `count` matches of the
    /// file, or none to replace each of them. With an index, the file needs
    /// at least `count` matches, as a search that stops at its limit finds;
    /// without one, exactly `count`. Since protocol 18.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index: Option<u32>,
}

/// A page of the matches of a search, in the order of the paths and the
/// lines. The matches of a file are on one page. `search.replace` answers the
/// matches of its file after the write, with the search 0 and `done`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    /// The search, for `search.more` and `search.cancel`. Since protocol 15.
    pub search: u32,
    pub matches: Vec<SearchMatch>,
    /// Whether the search ended: no page follows. Since protocol 15.
    pub done: bool,
    /// Whether the search stopped before the end: at its limit of matches,
    /// or because it was stopped.
    pub truncated: bool,
}

/// The text of Quick Open in the open worktrees of a workspace.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SearchFiles {
    /// The absolute path of each worktree, as `folder.open` answered it.
    /// Since protocol 15.
    pub worktrees: Vec<String>,
    /// At most 1,000 characters. An empty text lists the shortest paths.
    /// Since protocol 15.
    #[serde(default)]
    pub query: String,
}

/// The best files of the worktrees for the text of Quick Open, at most 100,
/// the best first. Since protocol 15.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileMatches {
    pub files: Vec<FileMatch>,
}

/// A file of [`FileMatches`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileMatch {
    /// The worktree of the file, as the request named it.
    pub worktree: String,
    /// The file, relative to the worktree, with `/` between the names.
    pub path: String,
    /// The rank of the match, the lowest first: 0 for the name, 1 for the
    /// start of the name, 2 for a part of the name, 3 for a part of the
    /// path, and 4 and more for the letters of the text in order in the
    /// path. Between equal ranks, the shorter path comes first, then the
    /// worktree that the request named first, then the earlier path.
    pub score: u32,
}

/// Names the search of the connection. Since protocol 15.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SearchRef {
    pub search: u32,
}

/// One match of a search. Each column, start, and length counts UTF-16 code
/// units.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub version: String,
    /// The file, relative to the worktree, with `/` between the names.
    pub path: String,
    /// The line, from 1.
    pub line: u32,
    /// The column of the match in the line, from 0.
    pub column: u32,
    /// A part of the line, with at most 200 characters on each side of the
    /// match.
    pub preview: String,
    /// The start of the match in the preview.
    pub start: u32,
    pub length: u32,
}

/// Replaces the watch of this worktree on this connection.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WatchWorktree {
    /// The absolute path of the worktree, as `folder.open` answered it.
    pub worktree: String,
    /// Watch only the Git registrations while no file view needs the tree.
    #[serde(default)]
    pub registrations_only: bool,
}

/// Names an open worktree.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeRef {
    /// The absolute path of the worktree, as `folder.open` answered it.
    pub worktree: String,
}

/// Moves a file, a folder, or a symbolic link to the trash of the machine of
/// the engine.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteEntry {
    /// The absolute path of the worktree, as `folder.open` answered it.
    pub worktree: String,
    /// The entry, relative to the worktree.
    pub path: String,
}

/// A refused or failed request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EngineError {
    pub code: ErrorCode,
    /// A sentence for the user.
    pub message: String,
}

impl EngineError {
    /// An error of `code` with the sentence `message` for the user.
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        EngineError {
            code,
            message: message.into(),
        }
    }

    /// `notFound`: the thing that the request names does not exist.
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::NotFound, message)
    }

    /// `permissionDenied`: the client may not do the request.
    pub fn denied(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::PermissionDenied, message)
    }

    /// `invalidArgument`: the request is not valid.
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidArgument, message)
    }

    /// `failedPrecondition`: the state does not let the request occur.
    pub fn failed(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::FailedPrecondition, message)
    }

    /// `conflict`: the state is not the state that the client read.
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Conflict, message)
    }

    /// `notText`: the file is not text.
    pub fn not_text(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::NotText, message)
    }

    /// `tooLarge`: the thing is larger than the limit of the request.
    pub fn too_large(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::TooLarge, message)
    }

    /// `unavailable`: the client cannot reach the engine now.
    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Unavailable, message)
    }

    /// `connectionRefused`: one side refuses the connection.
    pub fn connection_refused(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::ConnectionRefused, message)
    }
}

/// The sentence for the user: the code is for the program.
impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for EngineError {}

/// The kind of an error: `notFound`, the path does not exist;
/// `permissionDenied`, the path is outside the roots that the engine can
/// reach; `invalidArgument`, the request is not valid, for example a relative
/// path; `failedPrecondition`, the state does not let the request occur, for
/// example git is missing; `conflict`, the state is not the state that the
/// client read, for example a file changed after its read; `notText`, the
/// file is not text; `tooLarge`, the file is larger than the limit of the
/// request; `unavailable`, the client cannot reach the engine, for example
/// when the network is down or no engine listens, and the same request can
/// succeed later. An engine that answers, also with a refusal such as the
/// refusal of another protocol version, never gives `unavailable`;
/// `connectionRefused`, the client of the engine could not open the
/// connection because one side refuses it, for example an engine of another
/// protocol version, a refused token or certificate, or an engine that does
/// not start, and the same request fails again until one side changes. Only
/// the client of the engine gives `unavailable` and `connectionRefused`, and
/// an engine passes them on only to a client after `hello`, which has the
/// protocol of the engine (from 21). The variants have no doc comments of
/// their own, so that the schema keeps them as one plain enum.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    NotFound,
    PermissionDenied,
    InvalidArgument,
    FailedPrecondition,
    Conflict,
    NotText,
    TooLarge,
    Unavailable,
    ConnectionRefused,
}

/// The JSON Schema of each type that the web UI sends or reads, in one document,
/// with each type written in place, so that a generator needs no references.
/// The keyword `x-protocol-version` holds [`PROTOCOL_VERSION`], so that a
/// client can check its own version against it. The envelope of a connection,
/// [`ClientMessage`] and [`ServerMessage`], is not in it: only the app core
/// reads it.
pub fn schema() -> schemars::Schema {
    #[derive(JsonSchema)]
    #[allow(dead_code)]
    struct Protocol {
        request: Request,
        hello: Hello,
        welcome: Welcome,
        read_display: ReadDisplay,
        display_snapshot: DisplaySnapshot,
        publish_display: PublishDisplay,
        invalidate_display: InvalidateDisplay,
        display_version: DisplayVersion,
        list_projects: ListProjects,
        create_project: CreateProject,
        shutdown: Shutdown,
        done: Done,
        project: Project,
        open_folder: OpenFolder,
        repository: Repository,
        browse_folder: BrowseFolder,
        folder_listing: FolderListing,
        folder_row: FolderRow,
        list_directory: ListDirectory,
        directory_entry: DirectoryEntry,
        resolve_entry: ResolveEntry,
        resolved_entry: ResolvedEntry,
        locate_entry: LocateEntry,
        located: Located,
        resolve_loose: ResolveLoose,
        loose_ref: LooseRef,
        write_loose: WriteLoose,
        create_loose: CreateLoose,
        loose_created: LooseCreated,
        read_status: ReadStatus,
        git_state: GitState,
        git_update: GitUpdate,
        git_history: GitHistory,
        git_patch: GitPatch,
        git_snapshot: GitSnapshot,
        git_commit_files: GitCommitFiles,
        git_commit: GitCommit,
        patch: Patch,
        git_blame: GitBlame,
        attribution: Attribution,
        changed_path: ChangedPath,
        create_session: CreateSession,
        list_sessions: ListSessions,
        list_profiles: ListProfiles,
        list_agents: ListAgents,
        read_agent_usage: ReadAgentUsage,
        agent_usage: AgentUsage,
        read_mail: ReadMail,
        mail_snapshot: MailSnapshot,
        read_mail_history: ReadMailHistory,
        clear_mail_history: ClearMailHistory,
        mail_history: MailHistory,
        agent_program: AgentProgram,
        terminal_profile: TerminalProfile,
        session_ref: SessionRef,
        attach_session: AttachSession,
        write_session: WriteSession,
        stage_image: StageImage,
        image_stage: ImageStage,
        finish_image: FinishImage,
        resize_session: ResizeSession,
        session_info: SessionInfo,
        event: Event,
        read_file: ReadFile,
        write_file: WriteFile,
        show_file: ShowFile,
        file_text: FileText,
        file_version: FileVersion,
        read_range: ReadRange,
        read_copy_range: ReadCopyRange,
        copy_range: CopyRange,
        transfer_list: TransferList,
        transfer_page: TransferPage,
        transfer_read: TransferRead,
        transfer_part: TransferPart,
        transfer_read_small: TransferReadSmall,
        transfer_files: TransferFiles,
        transfer_abort_read: TransferAbortRead,
        transfer_begin: TransferBegin,
        transfer_write: TransferWrite,
        transfer_commit: TransferCommit,
        transfer_abort: TransferAbort,
        transfer_put_small: TransferPutSmall,
        transfer_started: TransferStarted,
        transfer_written: TransferWritten,
        file_range: FileRange,
        create_directory: CreateDirectory,
        rename_entry: RenameEntry,
        delete_entry: DeleteEntry,
        worktree_ref: WorktreeRef,
        watch_worktree: WatchWorktree,
        file_list: FileList,
        search_text: SearchText,
        replace_matches: ReplaceMatches,
        search_result: SearchResult,
        search_ref: SearchRef,
        search_files: SearchFiles,
        file_matches: FileMatches,
        open_workspace: OpenWorkspace,
        resume_workspace: ResumeWorkspace,
        resumed: Resumed,
        write_workspace: WriteWorkspace,
        workspace_settings: WorkspaceSettings,
        workspace: Workspace,
        list_recent_workspaces: ListRecentWorkspaces,
        recent_workspace: RecentWorkspace,
        save_workspace_state: SaveWorkspaceState,
        forget_workspace: ForgetWorkspace,
        read_launch_policy: ReadLaunchPolicy,
        agent_launch_policy: AgentLaunchPolicy,
        launch_policy_saved: LaunchPolicySaved,
        agent_commands: AgentCommands,
        read_agent_catalog: ReadAgentCatalog,
        agent_catalog: AgentCatalog,
        watch_ide: WatchIde,
        engine_error: EngineError,
    }
    let mut schema = schemars::generate::SchemaSettings::draft2020_12()
        .with(|settings| settings.inline_subschemas = true)
        .into_generator()
        .into_root_schema_for::<Protocol>();
    schema.insert("x-protocol-version".to_owned(), PROTOCOL_VERSION.into());
    schema
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;
    use serde_json::json;

    /// An argument line and an older list of arguments both stay as they
    /// are, and the commands of an engine come from its entries only.
    #[test]
    fn agent_commands_keep_each_form_and_take_only_their_entries() {
        let entries: std::collections::BTreeMap<String, AgentCommand> =
            serde_json::from_value(json!({
                "local:claude": {"program": "/opt/claude", "args": ["--a", "b c"]},
                "local:codex": {"program": "", "args": "-m gpt"},
                "local:other": {"program": "x", "args": ""},
                "remote-1:agy": {"program": "agy", "args": ""},
            }))
            .unwrap();
        let commands = AgentCommands::of_entries(&entries, "local:");
        assert_eq!(
            commands.get("claude").unwrap().args,
            AgentArguments::List(vec!["--a".into(), "b c".into()])
        );
        assert_eq!(
            commands.get("codex").unwrap().args,
            AgentArguments::Line("-m gpt".into())
        );
        assert_eq!(commands.get("agy"), None);
        assert_eq!(
            serde_json::to_value(&commands).unwrap(),
            json!({
                "claude": {"program": "/opt/claude", "args": ["--a", "b c"]},
                "codex": {"program": "", "args": "-m gpt"},
            })
        );
        assert!(serde_json::from_value::<AgentCommands>(json!({"other": null})).is_err());
        assert!(
            serde_json::from_value::<AgentCommand>(json!({"program": "codex"})).is_err(),
            "a command has its arguments"
        );
    }

    /// Each constructor gives its code and keeps the message, which is also
    /// the text of the error, and the wire form stays the code and the
    /// message.
    #[test]
    fn each_error_constructor_gives_its_code() {
        let message = "A sentence for the user.";
        for (error, code) in [
            (EngineError::not_found(message), ErrorCode::NotFound),
            (EngineError::denied(message), ErrorCode::PermissionDenied),
            (EngineError::invalid(message), ErrorCode::InvalidArgument),
            (EngineError::failed(message), ErrorCode::FailedPrecondition),
            (EngineError::conflict(message), ErrorCode::Conflict),
            (EngineError::not_text(message), ErrorCode::NotText),
            (EngineError::too_large(message), ErrorCode::TooLarge),
            (EngineError::unavailable(message), ErrorCode::Unavailable),
            (
                EngineError::connection_refused(message),
                ErrorCode::ConnectionRefused,
            ),
            (
                EngineError::new(ErrorCode::Conflict, message),
                ErrorCode::Conflict,
            ),
        ] {
            assert_eq!(error.code, code);
            assert_eq!(error.message, message);
            assert_eq!(error.to_string(), message);
        }
        let error: Box<dyn std::error::Error> = Box::new(EngineError::failed(message.to_owned()));
        assert_eq!(error.to_string(), message);
        assert_eq!(
            serde_json::to_value(EngineError::not_found(message)).unwrap(),
            json!({"code": "notFound", "message": message})
        );
    }

    /// Each place of a located path reads back as the same answer, not as
    /// another answer with the same fields.
    #[test]
    fn a_located_path_reads_back_as_itself() {
        for (located, value) in [
            (
                Location::Worktree {
                    worktree: "/r/api".into(),
                    path: "src/a.rs".into(),
                    entry: EntryKind::File,
                },
                json!({"kind": "worktree", "worktree": "/r/api", "path": "src/a.rs", "entry": "file"}),
            ),
            (
                Location::Loose {
                    token: "t".into(),
                    name: "notes.md".into(),
                },
                json!({"kind": "loose", "token": "t", "name": "notes.md"}),
            ),
            (
                Location::Missing {
                    worktree: "/r/api".into(),
                    path: "src/b.rs".into(),
                },
                json!({"kind": "missing", "worktree": "/r/api", "path": "src/b.rs"}),
            ),
            (Location::None, json!({"kind": "none"})),
        ] {
            let value = json!({"located": [value]});
            let response = Response::Located(Located {
                located: vec![located],
            });
            assert_eq!(serde_json::to_value(&response).unwrap(), value);
            assert_eq!(serde_json::from_value::<Response>(value).unwrap(), response);
        }
    }

    /// A folder of the picker reads back as itself, also an empty one, and
    /// a browse of the projects root sends no path.
    #[test]
    fn a_folder_listing_reads_back_as_itself() {
        let request: Request =
            serde_json::from_value(json!({"method": "folder.browse", "params": {}})).unwrap();
        assert!(matches!(
            request,
            Request::BrowseFolder(BrowseFolder {
                path: None,
                child: None
            })
        ));
        for listing in [
            FolderListing {
                key: "/srv".into(),
                path: "/srv".into(),
                parent: Some("/".into()),
                folders: vec![FolderRow {
                    name: "ci".into(),
                    path: "/srv/ci".into(),
                    link: true,
                }],
                truncated: true,
                can_open: true,
                shares_on_open: true,
                folder_version: Some("1:2".into()),
                reason: None,
            },
            FolderListing {
                key: "/".into(),
                path: "/".into(),
                parent: None,
                folders: Vec::new(),
                truncated: false,
                can_open: false,
                shares_on_open: false,
                folder_version: None,
                reason: Some("Hidden.".into()),
            },
        ] {
            let response = Response::FolderListing(listing);
            let value = serde_json::to_value(&response).unwrap();
            assert_eq!(serde_json::from_value::<Response>(value).unwrap(), response);
        }
    }

    #[test]
    fn only_an_explicit_usage_refresh_changes_the_request() {
        let old = json!({"agent":"codex"});
        let mut read: ReadAgentUsage = serde_json::from_value(old.clone()).unwrap();
        assert!(!read.refresh);
        assert_eq!(json!(read), old);
        read.refresh = true;
        assert_eq!(json!(read), json!({"agent":"codex","refresh":true}));
        assert_eq!(
            json!(Event::AgentUsageChanged(AgentUsageChanged {
                agent: read.agent
            })),
            json!({"event":"agent.usageChanged","params":old})
        );
    }

    #[test]
    fn git_update_rejects_branch_operations() {
        for action in ["createBranch", "switchBranch"] {
            let request = json!({
                "id": 1, "method": "git.update",
                "params": {"worktree": "/app", "action": action, "value": "demo", "expected": "v1"}
            });
            assert!(serde_json::from_value::<ClientMessage>(request).is_err());
        }
    }

    #[test]
    fn a_resume_from_021_drops_only_the_old_worktree_hints() {
        let target = json!({"kind":"path","path":"/code/app"});
        for name in ["worktreeRoot", "worktree_root"] {
            let resume:ResumeWorkspace=serde_json::from_value(json!({
                "target":target, (name):"/code/base", "approvals":[{"project":"/code/app","paths":["/other"]}]
            })).unwrap();
            assert_eq!(
                serde_json::to_value(resume).unwrap(),
                json!({"target":target})
            );
        }
        assert!(
            serde_json::from_value::<ResumeWorkspace>(json!({"target":target,"other":true}))
                .is_err()
        );
        let folder: OpenFolder = serde_json::from_value(json!({
            "path":"/code/app","worktreeRoot":"/base","approved":["/other"]
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(folder).unwrap(),
            json!({"path":"/code/app"})
        );
    }

    /// The envelope keeps `method` and `params` next to `id`, as
    /// `docs/architecture.md` shows.
    #[test]
    fn the_envelope_has_the_shape_of_the_architecture() {
        let message = ClientMessage {
            id: 7,
            request: Request::OpenFolder(OpenFolder {
                path: "/code/app".to_owned(),
            }),
        };
        let text = json!({"id": 7, "method": "folder.open", "params": {"path": "/code/app"}});
        assert_eq!(serde_json::to_value(&message).unwrap(), text);
        let read: ClientMessage = serde_json::from_value(text).unwrap();
        assert!(matches!(read.request, Request::OpenFolder(open) if open.path == "/code/app"));

        let done: ServerMessage = ServerMessage::Result {
            id: 7,
            result: Response::Done(Done {}),
        };
        assert_eq!(
            serde_json::to_value(&done).unwrap(),
            json!({"id": 7, "result": {}})
        );
        let refused: ServerMessage = ServerMessage::Error {
            id: 8,
            error: EngineError {
                code: ErrorCode::NotFound,
                message: "gone".to_owned(),
            },
        };
        let text = json!({"id": 8, "error": {"code": "notFound", "message": "gone"}});
        assert_eq!(serde_json::to_value(&refused).unwrap(), text);

        // A client that passes the value on reads it as JSON.
        let read: ServerMessage<serde_json::Value> = serde_json::from_value(text).unwrap();
        assert!(matches!(read, ServerMessage::Error { id: 8, .. }));
        let read: ServerMessage<serde_json::Value> =
            serde_json::from_value(json!({"id": 9, "result": []})).unwrap();
        assert_eq!(
            read,
            ServerMessage::Result {
                id: 9,
                result: json!([])
            }
        );
    }

    /// The frames have the bytes of the architecture, and read back.
    #[test]
    fn the_frames_have_the_shape_of_the_architecture() {
        let session = "5f0c2a9e41b7d386";
        let output = Frame::Output {
            passive: false,
            session,
            bytes: b"ls\r\n",
        };
        let bytes = output.encode();
        assert_eq!(bytes[0], 0);
        assert_eq!(&bytes[1..17], session.as_bytes());
        assert_eq!(&bytes[17..], b"ls\r\n");
        assert_eq!(Frame::decode(&bytes), Some(output));
        let passive = Frame::Output {
            session,
            bytes: b"ls\r\n",
            passive: true,
        };
        let copy = passive.encode();
        assert_eq!(copy[0], 2);
        assert_eq!(&copy[1..], &bytes[1..]);
        assert_eq!(Frame::decode(&copy), Some(passive));
        let screen = Frame::Screen {
            session,
            columns: 300,
            rows: 2,
            bytes: b"x",
        };
        let bytes = screen.encode();
        assert_eq!(&bytes[17..21], &[1, 44, 0, 2]);
        assert_eq!(Frame::decode(&bytes), Some(screen));
        assert_eq!(Frame::decode(b"\x01short"), None);
        let ended = Event::SessionEnded(SessionEnded {
            session: session.to_owned(),
            exit_code: Some(0),
            signal: None,
        });
        assert_eq!(
            serde_json::to_value(&ended).unwrap(),
            json!({"event": "session.ended", "params": {"session": session, "exitCode": 0, "signal": null}})
        );
        // The shape of `shutdown` never changes.
        let shutdown: ClientMessage = serde_json::from_value(
            json!({"id": 1, "method": "shutdown", "params": {"force": true}}),
        )
        .unwrap();
        assert!(matches!(
            shutdown.request,
            Request::Shutdown(Shutdown { force: Some(true) })
        ));
    }

    /// A history request names its ledger or room log with a kind and an ID.
    /// Without a target, it reads the index or clears the whole history.
    #[test]
    fn mail_history_requests_name_a_ledger_or_a_room() {
        let read: ClientMessage = serde_json::from_value(json!({
            "id": 1, "method": "mail.history",
            "params": {"target": {"kind": "room", "id": "test-team"}, "cursor": "c", "limit": 10}
        }))
        .unwrap();
        let Request::ReadMailHistory(read) = read.request else {
            panic!()
        };
        assert_eq!(
            read.target,
            Some(MailHistoryTarget {
                kind: MailHistoryKind::Room,
                id: "test-team".into(),
            })
        );
        assert_eq!((read.cursor.as_deref(), read.limit), (Some("c"), Some(10)));
        let clear: ClientMessage =
            serde_json::from_value(json!({"id": 2, "method": "mail.clear", "params": {}})).unwrap();
        assert!(matches!(
            clear.request,
            Request::ClearMailHistory(ClearMailHistory { target: None })
        ));
        let agent = MailHistoryTarget {
            kind: MailHistoryKind::Agent,
            id: "a1".into(),
        };
        let agent = serde_json::to_value(agent).unwrap();
        assert_eq!(agent, json!({"kind": "agent", "id": "a1"}));
    }

    // Protocol 15: the IDE actions of agents (docs/architecture/protocol.md).
    #[test]
    fn the_ide_requests_and_events_have_their_methods() {
        let parse = |value: serde_json::Value| {
            serde_json::from_value::<ClientMessage>(value)
                .unwrap()
                .request
        };
        assert!(matches!(
            parse(json!({"id": 1, "method": "agent.launchPolicy", "params": {}})),
            Request::ReadLaunchPolicy(ReadLaunchPolicy {})
        ));
        let set = parse(
            json!({"id": 2, "method": "agent.setLaunchPolicy", "params": {
                "enabled": true, "maxConcurrent": 3,
                "profiles": {"claude": {"enabled": true, "models": ["opus"], "defaultModel": "opus",
                    "efforts": ["high"], "defaultEffort": "high"}, "shell": {"enabled": true}}
            }}),
        );
        let Request::SetLaunchPolicy(policy) = set else {
            panic!("not agent.setLaunchPolicy")
        };
        assert!(policy.enabled && policy.max_concurrent == 3);
        assert_eq!(policy.profiles.claude.models, ["opus"]);
        assert!(!policy.profiles.codex.enabled && policy.profiles.shell.enabled);
        assert!(matches!(
            parse(json!({"id": 3, "method": "agent.catalog", "params": {"refresh": true}})),
            Request::ReadAgentCatalog(ReadAgentCatalog {
                refresh: Some(true)
            })
        ));
        assert!(matches!(
            parse(json!({"id": 4, "method": "ide.watch", "params": {}})),
            Request::WatchIde(WatchIde { workspace: None })
        ));
        // A shell runs no model: its profile refuses one.
        assert!(
            serde_json::from_value::<ShellLaunchProfile>(json!({"enabled": true, "models": ["x"]}))
                .is_err()
        );
        // The defaults: off, two at once, and no profile approved.
        let empty: AgentLaunchPolicy = serde_json::from_value(json!({})).unwrap();
        assert!(!empty.enabled && empty.max_concurrent == 2 && !empty.profiles.claude.enabled);
        let events = [
            (
                Event::IdeOpen(IdeOpen {
                    workspace: "w".into(),
                    worktree: "/r".into(),
                    path: "src/a.rs".into(),
                    kind: IdeOpenKind::Diff,
                    line: Some(3),
                    column: None,
                    agent: Some(MailAgent::Codex),
                }),
                json!({"event": "ide.open", "params": {"workspace": "w", "worktree": "/r",
                    "path": "src/a.rs", "kind": "diff", "line": 3, "agent": "codex"}}),
            ),
            (
                Event::LaunchPolicyChanged(LaunchPolicyChanged {}),
                json!({"event": "agent.launchPolicyChanged", "params": {}}),
            ),
            (
                Event::AgentCatalogChanged(AgentCatalogChanged {}),
                json!({"event": "agent.catalogChanged", "params": {}}),
            ),
        ];
        for (event, expected) in events {
            assert_eq!(serde_json::to_value(event).unwrap(), expected);
        }
        let created = serde_json::to_value(Event::SessionCreated(Box::new(SessionInfo {
            id: "s".into(),
            title: "zsh".into(),
            folder: "/r".into(),
            columns: 80,
            rows: 24,
            workspace: None,
            launched: None,
            shell: Some(SessionShell::Posix),
            engine_version: None,
        })))
        .unwrap();
        assert_eq!(created["event"], "session.created");
        assert_eq!(created["params"]["shell"], "posix");
    }

    #[test]
    fn each_shell_kind_has_one_lowercase_word() {
        let kinds = [
            (SessionShell::Posix, "posix"),
            (SessionShell::Fish, "fish"),
            (SessionShell::PowerShell, "powershell"),
            (SessionShell::Cmd, "cmd"),
            (SessionShell::Msys, "msys"),
            (SessionShell::Agent, "agent"),
            (SessionShell::Other, "other"),
        ];
        for (kind, word) in kinds {
            assert_eq!(serde_json::to_value(kind).unwrap(), word);
        }
    }

    // The new fields are optional, so a client of protocol 4 to 14 reads the
    // same values as before.
    #[test]
    fn the_launch_fields_are_optional() {
        let session: SessionInfo = serde_json::from_value(
            json!({"id": "s", "title": "t", "folder": "/r", "columns": 80, "rows": 24}),
        )
        .unwrap();
        assert_eq!(session.launched, None);
        assert_eq!(session.shell, None);
        assert_eq!(session.engine_version, None);
        assert!(
            serde_json::to_value(&session)
                .unwrap()
                .get("launched")
                .is_none()
        );
        let launched = SessionInfo {
            launched: Some(SessionLaunch {
                id: "l".into(),
                parent_id: "p".into(),
                parent_agent: Some("a1".into()),
                parent_program: Some(MailAgent::Claude),
                profile: "codex".into(),
                model: Some("gpt-5".into()),
                effort: None,
                prompt_bytes: Some(3),
                depth: 1,
                launched_ms: 7,
            }),
            ..session
        };
        assert_eq!(
            serde_json::to_value(&launched).unwrap()["launched"],
            json!({"id": "l", "parentId": "p", "parentAgent": "a1", "parentProgram": "claude",
                "profile": "codex", "model": "gpt-5", "promptBytes": 3, "depth": 1, "launchedMs": 7})
        );
        let run = MailRun {
            workspace: None,
            id: "a1".into(),
            agent: MailAgent::Claude,
            remote: None,
            launched_by: None,
            terminal: None,
            launch: None,
        };
        assert_eq!(
            serde_json::to_value(&run).unwrap(),
            json!({"id": "a1", "agent": "claude", "remote": null})
        );
        assert_eq!(
            serde_json::to_value(MailRecordKind::Launch).unwrap(),
            "launch"
        );
        let launch = MailLaunch {
            profile: "claude".into(),
            session: "s".into(),
            folder: "/r".into(),
            model: None,
            effort: Some("high".into()),
            prompt: None,
            child: None,
        };
        assert_eq!(
            serde_json::to_value(&launch).unwrap(),
            json!({"profile": "claude", "session": "s", "folder": "/r", "effort": "high"})
        );
        let old = serde_json::to_value(&launch).unwrap();
        assert_eq!(serde_json::from_value::<MailLaunch>(old).unwrap(), launch);
        let record = MailLaunch {
            prompt: Some("한".into()),
            ..launch
        };
        assert_eq!(serde_json::to_value(record).unwrap()["prompt"], "한");
    }

    /// The committed schema MUST match the types; the TypeScript client is
    /// generated from it. `VVORKFLOW_UPDATE_SCHEMA=1 cargo test` writes it again.
    #[test]
    fn the_committed_schema_is_current() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("schema/protocol.schema.json");
        let current = serde_json::to_string_pretty(&super::schema()).unwrap() + "\n";
        if std::env::var_os("VVORKFLOW_UPDATE_SCHEMA").is_some() {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, &current).unwrap();
        }
        let committed = std::fs::read_to_string(&path).unwrap_or_default();
        assert!(
            committed == current,
            "{} is out of date: run `VVORKFLOW_UPDATE_SCHEMA=1 cargo test -p vvorkflow-protocol`",
            path.display()
        );
    }
}

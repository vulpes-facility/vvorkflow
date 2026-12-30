//! Read only the registration files described in gitrepository-layout.
//! Git's worktree list can look up a target while it checks whether to
//! prune it. Check the spelling and the reach before any such lookup.

use std::ffi::OsStr;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::Dir;
use vvorkflow_protocol::{EngineError, windows_names};

use crate::{RealPath, files, open_dir, sharing};

const MAX_ENTRIES: usize = 4096;
const MAX_BYTES: u64 = 64 * 1024;

// Compare the server and the share as whole names. Both Git and Windows
// can write a UNC path, with different separators and prefixes.
fn share(path: &str) -> Option<(&str, &str)> {
    let rest = path.strip_prefix("//")?;
    let rest = match rest.get(..6) {
        Some(s) if s.eq_ignore_ascii_case("?/UNC/") => &rest[6..],
        _ => rest,
    };
    let mut parts = rest.split('/');
    let server = parts.next()?;
    let name = parts.next()?;
    let valid = |s: &str| !s.is_empty() && !s.ends_with(['.', ' ']) && !s.contains(['?', ':']);
    (valid(server) && valid(name)).then_some((server, name))
}

// A lookup of a UNC path alone can send credentials to a server. Apply
// this test to the original text and again after joining a relative path.
fn permitted(opened: &str, text: &str) -> bool {
    if text.is_empty() || text.contains(['\0', '\r', '\n']) {
        return false;
    }
    let path = text.replace('\\', "/");
    let drive = |s: &str| matches!(s.as_bytes(), [c,b':',b'/',..] if c.is_ascii_alphabetic());
    let plain = path
        .strip_prefix("//?/")
        .filter(|s| drive(s))
        .unwrap_or(&path);
    let windows = cfg!(windows) || drive(plain) || plain.starts_with("//") || text.contains('\\');
    if plain.starts_with("//") {
        let Some((server, name)) = share(plain) else {
            return false;
        };
        if !share(&opened.replace('\\', "/")).is_some_and(|(host, root)| {
            host.eq_ignore_ascii_case(server) && root.eq_ignore_ascii_case(name)
        }) {
            return false;
        }
    } else if plain.starts_with("/??/")
        || plain.starts_with("/Device/")
        || ["/net", "/Network"]
            .iter()
            .any(|root| Path::new(plain).starts_with(root))
    {
        return false;
    }
    let rest = if drive(plain) { &plain[3..] } else { plain };
    !rest.contains("://")
        && !matches!(rest.as_bytes(), [c,b':',..] if c.is_ascii_alphabetic())
        && (!windows
            || !rest
                .split('/')
                .any(|part| part.contains(':') || windows_names::is_device_name(part)))
}

// Git makes relative links with a run of '..' at the start. Never
// collapse a name and '..' across a possible link.
fn pointer(opened: &Path, base: &Path, text: &str) -> Option<PathBuf> {
    let project = opened.to_str()?;
    if !permitted(project, text) {
        return None;
    }
    let target = Path::new(text);
    let mut path = if target.is_absolute() {
        PathBuf::new()
    } else {
        base.to_owned()
    };
    let mut descending = false;
    for part in target.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir if !descending && path.pop() => {}
            Component::Normal(name) => {
                descending = true;
                path.push(name);
            }
            Component::Prefix(_) | Component::RootDir if target.is_absolute() => path.push(part),
            _ => return None,
        }
    }
    (path.is_absolute() && permitted(project, path.to_str()?)).then_some(path)
}

fn lexical(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        crate::paths::windows_lexical(path.to_owned())
    }
    #[cfg(not(windows))]
    {
        path.to_owned()
    }
}

fn same_pointer(a: &Path, b: &Path) -> bool {
    lexical(a) == lexical(b)
}

fn metadata_dir(path: &Path) -> Option<Dir> {
    let dir = open_dir(path).ok()?;
    sharing::check_volume(&dir, "Git metadata").ok()?;
    Some(dir)
}

// Pin each component under the common directory without following links.
fn folder(dir: &Dir, name: &OsStr) -> Option<Dir> {
    let meta = dir.symlink_metadata(name).ok()?;
    if !meta.is_dir() || files::indirect(&meta) {
        return None;
    }
    let child = dir.open_dir_nofollow(name).ok()?;
    if !files::Entry::of(&meta).same_volume(files::Entry::of(&dir.dir_metadata().ok()?)) {
        return None;
    }
    (files::Entry::of(&child.dir_metadata().ok()?) == files::Entry::of(&meta)).then_some(child)
}

fn line(dir: &Dir, name: &str) -> Option<String> {
    String::from_utf8(record(dir, name)?).ok()
}

fn record(dir: &Dir, name: &str) -> Option<Vec<u8>> {
    let meta = dir.symlink_metadata(name).ok()?;
    if !meta.is_file() || files::indirect(&meta) || meta.len() > MAX_BYTES {
        return None;
    }
    let mut options = files::options(false);
    options.follow(FollowSymlinks::No);
    let file = dir.open_with(name, &options).ok()?;
    if !files::Entry::of(&meta).same_volume(files::Entry::of(&dir.dir_metadata().ok()?)) {
        return None;
    }
    if files::file_entry(&file).ok()? != files::Entry::of(&meta) {
        return None;
    }
    let mut value = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut value).ok()?;
    if value.len() as u64 > MAX_BYTES {
        return None;
    }
    if value.ends_with(b"\n") {
        value.pop();
        if value.ends_with(b"\r") {
            value.pop();
        }
    }
    (!value.is_empty() && !value.iter().any(|b| matches!(b, b'\r' | b'\n' | 0))).then_some(value)
}

enum Head {
    Branch(String),
    Unlabelled,
    Reftable,
}

fn head(dir: &Dir) -> Option<Head> {
    let bytes = record(dir, "HEAD")?;
    // A valid symbolic reference may name a tag, or have bytes that the
    // UI cannot show. Only a branch with a UTF-8 name gets a label.
    let text = String::from_utf8_lossy(&bytes);
    if text == "ref: refs/heads/.invalid" {
        return Some(Head::Reftable);
    }
    if matches!(text.len(), 40 | 64) && text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Some(Head::Unlabelled);
    }
    let name = text.strip_prefix("ref: refs/")?;
    if name
        .split('/')
        .any(|part| part.is_empty() || part.starts_with('.') || part.ends_with(".lock"))
        || name.ends_with('.')
        || name.contains("..")
        || name.contains("@{")
        || name.contains([' ', '~', '^', ':', '?', '*', '[', '\\'])
        || name.chars().any(char::is_control)
    {
        return None;
    }
    Some(match (name.strip_prefix("heads/"), &text) {
        (Some(branch), std::borrow::Cow::Borrowed(_)) => Head::Branch(branch.to_owned()),
        _ => Head::Unlabelled,
    })
}

pub(crate) struct Checkout {
    pub path: RealPath,
    pub git_dir: PathBuf,
    head: Option<Head>,
    selected: bool,
    pub main: bool,
}

impl Checkout {
    fn branch(&self) -> Option<String> {
        match self.head.as_ref()? {
            Head::Unlabelled => None,
            Head::Branch(name) => Some(name.clone()),
            Head::Reftable => {
                let output = super::in_worktree(&self.git_dir, self.path.as_path())
                    .args(["symbolic-ref", "--quiet", "HEAD"])
                    .output()
                    .ok()?;
                if !output.status.success() {
                    return None;
                }
                let name = std::str::from_utf8(&output.stdout)
                    .ok()?
                    .trim_end()
                    .strip_prefix("refs/heads/")?;
                (name != ".invalid").then(|| name.to_owned())
            }
        }
    }

    pub fn open(&self) -> Result<(Dir, Option<String>), EngineError> {
        let root = self.path.as_path();
        let dir = open_dir(root)?;
        sharing::check_volume(&dir, self.path.as_str())?;
        if !self.selected {
            let valid = if self.main {
                // The common directory can also belong to a bare repository
                // or a checkout with core.worktree in another folder.
                folder(&dir, ".git".as_ref()).is_some()
                    && super::toplevel(root).as_ref() == Some(&self.path)
            } else {
                self.head.is_some()
                    && line(&dir, ".git")
                        .and_then(|s| pointer(root, root, s.strip_prefix("gitdir: ")?))
                        .is_some_and(|admin| same_pointer(&admin, &self.git_dir))
            };
            if !valid {
                return Err(EngineError::denied(
                    "The worktree no longer belongs to this repository.",
                ));
            }
        }
        Ok((dir, self.branch()))
    }
}

/// The thread that creates a watch pins the checked common directory.
/// The shared watcher only compares names. It never resolves a target.
pub(crate) struct Registry {
    common: PathBuf,
    dir: Dir,
}

impl Registry {
    pub fn open(common: &Path) -> Option<Self> {
        Some(Self {
            common: common.to_owned(),
            dir: metadata_dir(common)?,
        })
    }

    fn visit(&self, opened: &Path, mut found: impl FnMut(&Path, PathBuf, &Dir)) -> Option<()> {
        let registry = folder(&self.dir, "worktrees".as_ref())?;
        for entry in registry.entries().ok()?.take(MAX_ENTRIES).flatten() {
            let name = entry.file_name();
            let Some(admin) = folder(&registry, &name) else {
                continue;
            };
            let git_dir = self.common.join("worktrees").join(name);
            let Some(marker) = line(&admin, "gitdir").and_then(|s| pointer(opened, &git_dir, &s))
            else {
                continue;
            };
            let Some(root) = marker.parent() else {
                continue;
            };
            if marker.file_name() != Some(".git".as_ref())
                || files::refuse_reserved_name(root, "worktree").is_err()
            {
                continue;
            }
            found(root, git_dir, &admin);
        }
        Some(())
    }

    pub fn nested(&self, root: &Path) -> Vec<PathBuf> {
        let mut nested = Vec::new();
        let base = lexical(root);
        self.visit(root, |path, _, _| {
            if let Ok(name) = lexical(path).strip_prefix(&base) {
                nested.push(root.join(name));
            }
        });
        nested
    }
}

pub(crate) fn discover(
    top: &RealPath,
    git_dir: PathBuf,
    common: &Path,
    allowed: impl Fn(&Path) -> bool,
) -> Vec<Checkout> {
    // The user's selection can itself be a submodule or use a separate
    // Git directory. It needs no registration to prove that it is open.
    let selected = Checkout {
        path: top.clone(),
        head: metadata_dir(&git_dir).and_then(|dir| head(&dir)),
        main: same_pointer(&git_dir, common),
        selected: true,
        git_dir,
    };
    let mut trees = Vec::new();
    if !selected.main
        && common.file_name() == Some(".git".as_ref())
        && let Some(root) = common.parent()
        && permitted(top.as_str(), root.to_str().unwrap_or_default())
        && allowed(root)
        && files::refuse_reserved_name(root, "worktree").is_ok()
        && let Ok(path) = RealPath::resolve(root)
        && path != *top
        && files::refuse_reserved_name(path.as_path(), path.as_str()).is_ok()
        && same_pointer(&path.as_path().join(".git"), common)
    {
        trees.push(Checkout {
            path,
            git_dir: common.to_owned(),
            head: metadata_dir(common).and_then(|dir| head(&dir)),
            selected: false,
            main: true,
        });
    }
    trees.push(selected);
    if let Some(registry) = Registry::open(common) {
        registry.visit(top.as_path(), |root, git_dir, admin| {
            if !allowed(root) {
                return;
            }
            let Ok(path) = RealPath::resolve(root) else {
                return;
            };
            if path == *top
                || !permitted(top.as_str(), path.as_str())
                || files::refuse_reserved_name(path.as_path(), path.as_str()).is_err()
            {
                return;
            }
            // Even a broken backlink leaves the nested checkout off limits
            // through the tree around it. Only a complete pair grants a root.
            let head = line(admin, "commondir")
                .and_then(|s| pointer(top.as_path(), &git_dir, &s))
                .filter(|dir| same_pointer(dir, common))
                .and_then(|_| head(admin));
            trees.push(Checkout {
                path,
                git_dir,
                head,
                selected: false,
                main: false,
            });
        });
    }
    trees.sort_by(|a, b| b.main.cmp(&a.main).then_with(|| a.path.cmp(&b.path)));
    trees
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_the_text_of_a_target_before_any_lookup_on_any_system() {
        let here = r"\\?\C:\code\project";
        for path in [
            r"\\server\share\tree",
            r"//server/share/tree",
            r"\/server\share\tree",
            r"\\?\UNC\server\share\tree",
            r"\\.\pipe\test",
            r"\\.\C:\tree",
            r"\??\C:\tree",
            r"\\?\GLOBALROOT\Device\HarddiskVolumeShadowCopy1",
            r"\\?\Volume{1}\tree",
            r"C:elsewhere",
            r"C:\code\NUL.txt",
            r"C:\src\file:stream",
            r"\Device\Mup\host\share",
            "/net/host/share",
            "/Network/Servers/host",
            "smb://host/share",
            "file://host/share",
            "//?/GLOBALROOT/Device/Mup",
            "/a\n/b",
        ] {
            assert!(!permitted(here, path), "{path:?}");
        }
        for path in [
            "../tree/.git",
            "D:/code/topic/.git",
            r"\\?\D:\code\topic\.git",
            "/home/name/a .git/.git",
        ] {
            assert!(permitted(here, path), "{path:?}");
        }
        let shared = r"\\?\UNC\Host\share\folder";
        for target in [
            r"\\host\share\topic",
            "//HOST/SHARE/topic",
            r"\\?\UNC\Host\share\topic",
        ] {
            assert!(permitted(shared, target), "{target:?}");
        }
        for target in [
            r"\\host\shares\topic",
            r"\\other\share\topic",
            r"\\?\UNC\host\other\topic",
            r"\\.\share\folder",
        ] {
            assert!(!permitted(shared, target), "{target:?}");
        }
    }
}

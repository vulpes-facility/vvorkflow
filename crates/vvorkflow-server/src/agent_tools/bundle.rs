//! The sidecar carries the files. Only an explicit local CLI operation can
//! register them. No workspace path, archive, URL or shell command is accepted.
use super::{Locations, plugin};
use serde_json::json;
use std::{
    ffi::OsString,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

pub const MAIL_VERSION: &str = env!("VVORKFLOW_MAIL_VERSION");
pub(super) const NAME: &str = "vpager";
pub(super) const SOURCE: &str = "plugins/vpager";
const HELP: &str = "vv plugin <install|uninstall> <claude|codex|agy>";
type Result<T> = std::result::Result<T, String>;

pub(super) fn market() -> String {
    format!("vvorkflow-ide-{}", MAIL_VERSION.replace('.', "-"))
}

const FILES: &[(&str, &[u8])] = &[
    (
        ".codex-plugin/plugin.json",
        include_bytes!("../../mail/codex.json"),
    ),
    (
        ".claude-plugin/plugin.json",
        include_bytes!("../../mail/claude.json"),
    ),
    (
        ".antigravity-plugin/plugin.json",
        include_bytes!("../../mail/antigravity.json"),
    ),
    (
        "compatibility.json",
        include_bytes!("../../mail/compatibility.json"),
    ),
    ("assets/icon.png", include_bytes!("../../mail/icon.png")),
    (
        "monitors/monitors.json",
        include_bytes!("../../mail/monitors.json"),
    ),
    ("hooks.json", include_bytes!("../../mail/hooks.json")),
    // cmd.exe runs it for the hooks of Antigravity (`hooks.json`).
    (
        "scripts/agy.cmd",
        include_bytes!("../../mail/scripts/agy.cmd"),
    ),
    (
        "skills/vpager/SKILL.md",
        include_bytes!("../../mail/skills/vpager/SKILL.md"),
    ),
    (
        "skills/vpager/agents/openai.yaml",
        include_bytes!("../../mail/skills/vpager/agents/openai.yaml"),
    ),
];

pub(super) fn catalog() -> Vec<(String, Vec<u8>)> {
    let claude = json!({"name":market(),"owner":{"name":"vulpes-facility"},
        "description":"Pager for this vvorkflow installation.",
        "plugins":[{"name":NAME,"source":format!("./{SOURCE}")}]});
    let codex = json!({"name":market(),"plugins":[{
        "name":NAME,"source":{"source":"local","path":format!("./{SOURCE}")},
        "policy":{"installation":"AVAILABLE","authentication":"ON_INSTALL"},"category":"Developer Tools"}]});
    let mut files = vec![
        (
            ".claude-plugin/marketplace.json".to_owned(),
            claude.to_string().into_bytes(),
        ),
        (
            ".agents/plugins/marketplace.json".to_owned(),
            codex.to_string().into_bytes(),
        ),
    ];
    files.extend(
        FILES
            .iter()
            .map(|(path, bytes)| (format!("{SOURCE}/{path}"), bytes.to_vec())),
    );
    files
}

pub(super) fn matches_files(root: &Path, files: &[(String, Vec<u8>)]) -> bool {
    fn check(root: &Path, relative: &Path, files: &[(String, Vec<u8>)]) -> io::Result<usize> {
        let mut count = 0;
        for entry in fs::read_dir(root.join(relative))? {
            let entry = entry?;
            let path = relative.join(entry.file_name());
            let kind = entry.file_type()?;
            if kind.is_dir() && files.iter().any(|(p, _)| Path::new(p).starts_with(&path)) {
                count += check(root, &path, files)?;
            } else if kind.is_file()
                && let Some((_, bytes)) = files.iter().find(|(p, _)| Path::new(p) == path)
                && entry.metadata()?.len() == bytes.len() as u64
                && fs::read(entry.path())? == *bytes
            {
                count += 1;
            } else {
                return Err(io::Error::other("unexpected file"));
            }
        }
        Ok(count)
    }
    root.symlink_metadata().is_ok_and(|m| m.is_dir())
        && check(root, Path::new(""), files).ok() == Some(files.len())
}

pub(super) fn payload() -> Vec<(String, Vec<u8>)> {
    FILES
        .iter()
        .map(|(p, b)| (p.to_string(), b.to_vec()))
        .collect()
}

pub(super) fn matches_payload(root: &Path) -> bool {
    matches_files(root, &payload())
}

fn io_error(error: io::Error) -> String {
    error.to_string()
}

// Publish only complete directories. Never overwrite another version or
// trust a marketplace or cached hooks left by a different source.
pub(super) fn publish(path: &Path, files: &[(String, Vec<u8>)]) -> Result<()> {
    if !path.try_exists().map_err(io_error)? {
        let parent = path.parent().ok_or("No plugin parent directory.")?;
        fs::create_dir_all(parent).map_err(io_error)?;
        let stage = tempfile::tempdir_in(parent).map_err(io_error)?;
        for (name, bytes) in files {
            let out = stage.path().join(name);
            fs::create_dir_all(out.parent().unwrap()).map_err(io_error)?;
            fs::write(out, bytes).map_err(io_error)?;
        }
        fs::rename(stage.path(), path).map_err(io_error)?;
    }
    if !matches_files(path, files) {
        return Err(format!(
            "Unexpected local plugin files in {}. No files replaced.",
            path.display()
        ));
    }
    Ok(())
}

pub(super) fn location(dirs: &Locations) -> PathBuf {
    dirs.home.join(".vvorkflow").join("mail").join(market())
}

// Agents record a folder in their own spelling, such as `\\?\C:\...` from
// Codex on Windows. Compare the folders, not the strings.
pub(super) fn is_location(recorded: Option<&str>, root: &Path) -> bool {
    recorded.map(Path::new).is_some_and(|path| {
        path.is_absolute()
            && (path == root
                || fs::canonicalize(path)
                    .is_ok_and(|path| fs::canonicalize(root).is_ok_and(|root| path == root)))
    })
}

// The installer runs in the terminal of the user. The agent CLI shares it,
// so its output, errors and prompts stay visible there.
fn run(program: &Path, root: &Path, args: &[&str]) -> Result<()> {
    let status = super::foreground(program)
        .current_dir(root)
        .arg("plugin")
        .args(args)
        .status()
        .map_err(io_error)?;
    if !status.success() {
        return Err("The agent could not change Pager.".into());
    }
    Ok(())
}

fn claude(
    dirs: &Locations,
    root: &Path,
    program: &Path,
    previous: Option<&str>,
    install: bool,
) -> Result<()> {
    let target = market();
    let id = format!("{NAME}@{target}");

    if !install {
        return run(
            program,
            &dirs.home,
            &[
                "uninstall",
                previous.ok_or("No active plugin.")?,
                "--scope",
                "user",
                "--keep-data",
            ],
        );
    }
    if let Some(existing) = plugin::claude_marketplace(dirs, &target)
        && (existing["source"]["source"] != "directory"
            || !is_location(existing["installLocation"].as_str(), root)
            || !is_location(existing["source"]["path"].as_str(), root))
    {
        return Err("Claude Code already uses this marketplace name for another source.".into());
    }
    let path = root.to_str().ok_or("Invalid marketplace path.")?;
    let prior = previous.filter(|s| *s != id);
    if let Some(old) = prior {
        run(program, &dirs.home, &["disable", old, "--scope", "user"])?;
        require_inactive(dirs, "claude")?;
    }
    run(
        program,
        &dirs.home,
        &["install", NAME, "--marketplace", path, "--scope", "user"],
    )
}

// Never reactivate a previous registration after an ambiguous native CLI
// failure. The new one might have been enabled before the process failed.
fn require_inactive(dirs: &Locations, agent: &str) -> Result<()> {
    if plugin::inventory(dirs)
        .iter()
        .any(|p| p.command == agent && p.installed)
    {
        return Err("The previous plugin is still active. Check the agent before retrying.".into());
    }
    Ok(())
}

// A native Codex uninstall removes files that live sessions still use.
// Commit only the local source and plugin selection in one TOML edit.
pub(super) fn codex(
    dirs: &Locations,
    root: &Path,
    previous: Option<&str>,
    install: bool,
) -> Result<()> {
    use toml_edit::{DocumentMut, Item, Table, value};
    let path = dirs.codex.join("config.toml");
    let read = || match path.symlink_metadata() {
        Ok(m) if m.is_file() => fs::read_to_string(&path).map(Some).map_err(io_error),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        _ => Err("Codex config.toml is not a regular file.".into()),
    };
    let before = read()?;
    let mut config = before
        .as_deref()
        .unwrap_or_default()
        .parse::<DocumentMut>()
        .map_err(|_| "Cannot read Codex config.toml.")?;
    let target = market();
    let id = format!("{NAME}@{target}");
    let invalid = "Unexpected Codex plugin or marketplace configuration.";
    // Write only the [marketplaces.<name>] and [plugins."<id>"] headers.
    let parent = || {
        let mut table = Table::new();
        table.set_implicit(true);
        Item::Table(table)
    };
    if install {
        let markets = config
            .entry("marketplaces")
            .or_insert_with(parent)
            .as_table_like_mut()
            .ok_or(invalid)?;
        if let Some(existing) = markets.get(&target) {
            if existing.get("source_type").and_then(Item::as_str) != Some("local")
                || !is_location(existing.get("source").and_then(Item::as_str), root)
            {
                return Err(invalid.into());
            }
        } else {
            let mut local = Table::new();
            local["source_type"] = value("local");
            local["source"] = value(root.to_str().ok_or(invalid)?);
            markets.insert(&target, Item::Table(local));
        }
        publish(
            &dirs
                .codex
                .join("plugins/cache")
                .join(&target)
                .join(NAME)
                .join(MAIL_VERSION),
            &payload(),
        )?;
    }
    let plugins = config
        .entry("plugins")
        .or_insert_with(parent)
        .as_table_like_mut()
        .ok_or(invalid)?;
    if let Some(old) = previous {
        plugins.remove(old).ok_or(invalid)?;
    }
    if install {
        let mut selected = Table::new();
        selected["enabled"] = value(true);
        plugins.insert(&id, Item::Table(selected));
    }
    let mut file = tempfile::NamedTempFile::new_in(&dirs.codex).map_err(io_error)?;
    file.write_all(config.to_string().as_bytes())
        .map_err(io_error)?;
    file.as_file().sync_all().map_err(io_error)?;
    if read()? != before {
        return Err("Codex settings changed. Retry the operation.".into());
    }
    if before.is_some() {
        file.persist(path)
    } else {
        file.persist_noclobber(path)
    }
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn apply(
    dirs: &Locations,
    agent: &str,
    program: &Path,
    previous: Option<&str>,
    install: bool,
) -> Result<()> {
    let root = location(dirs);
    if install {
        publish(&root, &catalog())?;
    }
    match agent {
        "claude" => claude(dirs, &root, program, previous, install),
        "codex" => codex(dirs, &root, previous, install),
        "agy" if install => {
            let source = root.join(SOURCE);
            let dest = dirs.gemini.join("config").join(SOURCE);
            if dest.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
                return Err("Unexpected Antigravity plugin path.".into());
            }
            if let Some(old) = previous.filter(|old| *old != NAME) {
                run(program, &dirs.home, &["disable", old])?;
                require_inactive(dirs, "agy")?;
            }
            run(
                program,
                &dirs.home,
                &["install", source.to_str().ok_or("Invalid plugin path.")?],
            )?;
            if !matches_payload(&dest) {
                return Err("Antigravity did not install the bundled files.".into());
            }
            Ok(())
        }
        "agy" => run(
            program,
            &dirs.home,
            &["uninstall", previous.ok_or("No active plugin.")?],
        ),
        _ => Err(HELP.into()),
    }
}

// Windows workspace shells keep a hard link or copy of their original
// server. Never install from that copy after the IDE has been replaced.
#[cfg(any(windows, test))]
fn same_program(a: &Path, b: &Path) -> io::Result<bool> {
    use sha2::{Digest, Sha256};
    fn digest(path: &Path) -> io::Result<[u8; 32]> {
        let mut hash = Sha256::new();
        io::copy(&mut fs::File::open(path)?, &mut hash)?;
        Ok(hash.finalize().into())
    }
    Ok(digest(a)? == digest(b)?)
}

#[cfg(windows)]
fn check_workspace_cli() -> Result<()> {
    let exe = std::env::current_exe().map_err(io_error)?;
    if exe
        .file_stem()
        .is_some_and(|s| s.eq_ignore_ascii_case(std::ffi::OsStr::new("vv")))
    {
        let published = crate::Endpoint::of_user()?.folder().join("mail-cli");
        let path = fs::read_to_string(published).map_err(io_error)?;
        let installed = Path::new(path.trim_end());
        if !installed.is_absolute() || !same_program(&exe, installed).map_err(io_error)? {
            return Err("Open a new workspace terminal in the installed IDE.".into());
        }
    }
    Ok(())
}

pub fn mail_plugin(args: Vec<OsString>) -> Result<()> {
    if args == ["--help"] || args == ["help"] {
        println!("{HELP}\nBundled Pager {MAIL_VERSION}");
        return Ok(());
    }
    let [op, name] = args.as_slice() else {
        return Err(HELP.into());
    };
    let install = match op.to_str() {
        Some("install") => true,
        Some("uninstall") => false,
        _ => return Err(HELP.into()),
    };
    let agent = name
        .to_str()
        .filter(|s| matches!(*s, "codex" | "claude" | "agy"))
        .ok_or(HELP)?;
    #[cfg(windows)]
    check_workspace_cli()?;
    let dirs = Locations::user()?;
    let program = super::program(agent).ok_or("The default agent executable is unavailable.")?;
    let inspect = || {
        plugin::inventory(&dirs)
            .into_iter()
            .find(|p| p.command == agent)
            .ok_or(HELP)
    };
    let current = inspect()?;
    if current.conflict {
        return Err(
            "Resolve duplicate Pager or vvorkflow-mail registrations in the agent first.".into(),
        );
    }
    if (install && current.bundled) || (!install && !current.installed) {
        println!("No change needed.");
        return Ok(());
    }
    println!(
        "vvorkflow {}   {agent}   {} {}",
        crate::ENGINE_VERSION,
        current.registration.as_deref().unwrap_or("Pager"),
        current.version.as_deref().unwrap_or(if current.installed {
            "unknown"
        } else {
            "not installed"
        })
    );
    if install {
        println!(
            "Switch to Pager ({NAME}) {MAIL_VERSION} from this IDE. The previous registration will stop before Pager starts."
        );
        if agent == "codex" {
            println!(
                "Restart Codex. In /hooks, review and approve the six vpager hooks for mail notifications."
            );
        } else if agent == "claude" {
            println!("Restart Claude Code and review any plugin or hook prompts.");
        }
    } else {
        println!("Remove the active workspace mail plugin from this agent.");
    }
    print!("Type yes to continue: ");
    io::stdout().flush().map_err(io_error)?;
    let mut reply = String::new();
    io::stdin().read_line(&mut reply).map_err(io_error)?;
    if reply.trim() != "yes" {
        return Err("Cancelled. No change made.".into());
    }
    if inspect()? != current {
        return Err("The plugin changed. Check it again.".into());
    }
    apply(
        &dirs,
        agent,
        &program,
        current.registration.as_deref(),
        install,
    )?;
    let after = inspect()?;
    if (install && !after.bundled) || (!install && after.installed) {
        return Err("Could not verify the plugin change. Check the agent settings.".into());
    }
    println!("Pager configuration changed. Restart open {agent} sessions when ready.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguish_a_stale_workspace_cli() {
        let tmp = tempfile::tempdir().unwrap();
        let a = tmp.path().join("vv");
        let b = tmp.path().join("vvorkflow-server");
        fs::write(&a, "one").unwrap();
        fs::copy(&a, &b).unwrap();
        assert!(same_program(&a, &b).unwrap());
        fs::write(&b, "two").unwrap();
        assert!(!same_program(&a, &b).unwrap());
    }
    fn dirs(home: &Path) -> Locations {
        Locations {
            home: home.to_owned(),
            codex: home.join(".codex"),
            claude: home.join(".claude"),
            gemini: home.join(".gemini"),
        }
    }
    #[test]
    fn codex_switches_only_the_mail_registration_and_keeps_live_caches() {
        let tmp = tempfile::tempdir().unwrap();
        let dirs = dirs(tmp.path());
        let path = dirs.codex.join("config.toml");
        let old = dirs.codex.join("plugins/cache/vulpes/vvorkflow-mail/1.7.0");
        fs::create_dir_all(&old).unwrap();
        let live = old.join("session");
        fs::write(&live, "keep").unwrap();
        let keep = r#"[plugins."another@vulpes"]
enabled = true
[hooks.test]
approval = "keep""#;
        fs::write(
            &path,
            format!("[plugins.\"vvorkflow-mail@vulpes\"]\nenabled=true\n{keep}\n"),
        )
        .unwrap();
        let root = location(&dirs);
        publish(&root, &catalog()).unwrap();
        codex(&dirs, &root, Some("vvorkflow-mail@vulpes"), true).unwrap();
        let config = fs::read_to_string(&path).unwrap();
        let preserved = |text: &str| {
            let doc = text.parse::<toml_edit::DocumentMut>().unwrap();
            assert_eq!(
                doc["plugins"]["another@vulpes"]["enabled"].as_bool(),
                Some(true)
            );
            assert_eq!(doc["hooks"]["test"]["approval"].as_str(), Some("keep"));
            assert!(!text.contains("vvorkflow-mail@vulpes"));
        };
        preserved(&config);
        let row = &plugin::inventory(&dirs)[1];
        assert!(row.bundled && !row.conflict);
        let current = dirs
            .codex
            .join("plugins/cache")
            .join(market())
            .join(NAME)
            .join(MAIL_VERSION);
        assert!(matches_payload(&current));
        codex(&dirs, &root, Some(&format!("{NAME}@{}", market())), false).unwrap();
        assert!(!plugin::inventory(&dirs)[1].installed);
        assert!(matches_payload(&current));
        assert_eq!(fs::read_to_string(live).unwrap(), "keep");
        preserved(&fs::read_to_string(path).unwrap());
    }

    // The check after `agy install` refuses an installed folder without the
    // script that the hooks of Antigravity run in cmd.exe.
    #[test]
    fn an_antigravity_install_without_the_hook_script_is_not_the_bundle() {
        let tmp = tempfile::tempdir().unwrap();
        let installed = tmp.path().join(NAME);
        publish(&installed, &payload()).unwrap();
        assert!(installed.join("scripts").join("agy.cmd").is_file());
        assert!(matches_payload(&installed));
        fs::remove_file(installed.join("scripts").join("agy.cmd")).unwrap();
        assert!(!matches_payload(&installed));
    }

    #[test]
    fn reject_an_extra_file_a_modified_hook_or_a_redirected_source() {
        let tmp = tempfile::tempdir().unwrap();
        let dirs = dirs(tmp.path());
        let root = location(&dirs);
        publish(&root, &catalog()).unwrap();
        publish(&root, &catalog()).unwrap();
        fs::write(root.join("other"), "extra").unwrap();
        assert!(publish(&root, &catalog()).is_err());
        fs::remove_file(root.join("other")).unwrap();
        fs::write(root.join(SOURCE).join("hooks.json"), "changed").unwrap();
        assert!(publish(&root, &catalog()).is_err());
        fs::create_dir_all(&dirs.codex).unwrap();
        let path = dirs.codex.join("config.toml");
        let original = format!(
            "[marketplaces.{}]\nsource_type='git'\nsource='untrusted'",
            market()
        );
        fs::write(&path, &original).unwrap();
        assert!(codex(&dirs, &root, None, true).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), original);
    }

    #[test]
    fn migrate_local_sources_and_block_duplicates() {
        let tmp = tempfile::tempdir().unwrap();
        let dirs = dirs(tmp.path());
        fs::create_dir_all(&dirs.codex).unwrap();
        let config = dirs.codex.join("config.toml");
        let local = r#"[plugins."vvorkflow-mail@my.local-market"]
enabled=true"#;
        fs::write(
            &config,
            format!("{local}\n[plugins.\"vpager@vvorkflow-ide-1-8-1\"]\nenabled=true"),
        )
        .unwrap();
        assert!(plugin::inventory(&dirs)[1].conflict);
        fs::write(&config, local).unwrap();
        let active = &plugin::inventory(&dirs)[1];
        assert_eq!(
            active.registration.as_deref(),
            Some("vvorkflow-mail@my.local-market")
        );
        apply(
            &dirs,
            "codex",
            Path::new("unused"),
            active.registration.as_deref(),
            true,
        )
        .unwrap();
        let switched = &plugin::inventory(&dirs)[1];
        assert!(switched.bundled && !switched.conflict);
        let config = dirs.gemini.join("config");
        fs::create_dir_all(config.join("plugins/vvorkflow-mail")).unwrap();
        assert!(require_inactive(&dirs, "agy").is_err());
        fs::write(
            config.join("config.json"),
            r#"{"plugins":{"vvorkflow-mail":{"enabled":false}}}"#,
        )
        .unwrap();
        require_inactive(&dirs, "agy").unwrap();
        publish(&config.join(SOURCE), &payload()).unwrap();
        assert!(plugin::inventory(&dirs)[2].bundled);
        fs::write(config.join("config.json"), "{}").unwrap();
        assert!(plugin::inventory(&dirs)[2].conflict);
    }

    #[test]
    fn recognize_the_bundled_folder_in_any_spelling() {
        let tmp = tempfile::tempdir().unwrap();
        let dirs = dirs(tmp.path());
        let root = location(&dirs);
        publish(&root, &catalog()).unwrap();
        let cache = dirs.codex.join("plugins/cache").join(market());
        publish(&cache.join(NAME).join(MAIL_VERSION), &payload()).unwrap();
        let id = format!("{NAME}@{}", market());
        fs::create_dir_all(dirs.claude.join("plugins")).unwrap();
        fs::write(
            dirs.claude.join("plugins/installed_plugins.json"),
            json!({"plugins": {id.clone(): [{"scope": "user", "version": MAIL_VERSION}]}})
                .to_string(),
        )
        .unwrap();
        // Codex records `\\?\C:\...` on Windows, and a temporary folder can be
        // a symbolic link on macOS. Windows also accepts forward slashes.
        let spellings = [
            fs::canonicalize(&root).unwrap().display().to_string(),
            root.display().to_string().replace('\\', "/"),
        ];
        let config = dirs.codex.join("config.toml");
        for spelling in spellings {
            let source = json!({"source": "directory", "path": spelling});
            fs::write(
                dirs.claude.join("plugins/known_marketplaces.json"),
                json!({market(): {"source": source, "installLocation": spelling}}).to_string(),
            )
            .unwrap();
            let marketplace = format!(
                "[marketplaces.{}]\nsource_type = \"local\"\nsource = {}\n",
                market(),
                toml_edit::Value::from(spelling.as_str())
            );
            fs::write(
                &config,
                format!("{marketplace}[plugins.\"{id}\"]\nenabled = true\n"),
            )
            .unwrap();
            let rows = plugin::inventory(&dirs);
            assert!(rows[0].bundled && rows[1].bundled, "{spelling}");
            codex(&dirs, &root, Some(&id), false).unwrap();
            assert!(!plugin::inventory(&dirs)[1].installed);
            codex(&dirs, &root, None, true).unwrap();
            assert!(plugin::inventory(&dirs)[1].bundled);
            assert!(
                fs::read_to_string(&config)
                    .unwrap()
                    .starts_with(&marketplace)
            );
        }
        assert!(!is_location(Some(tmp.path().to_str().unwrap()), &root));
        assert!(!is_location(Some("relative"), &root));
    }

    #[test]
    fn write_only_the_headers_of_the_registration() {
        let tmp = tempfile::tempdir().unwrap();
        let dirs = dirs(tmp.path());
        let root = location(&dirs);
        publish(&root, &catalog()).unwrap();
        fs::create_dir_all(&dirs.codex).unwrap();
        codex(&dirs, &root, None, true).unwrap();
        let text = fs::read_to_string(dirs.codex.join("config.toml")).unwrap();
        let headers: Vec<_> = text.lines().filter(|l| l.starts_with('[')).collect();
        assert_eq!(
            headers,
            [
                format!("[marketplaces.{}]", market()),
                format!("[plugins.\"{NAME}@{}\"]", market())
            ]
        );
        #[cfg(windows)]
        assert!(!text.contains('/'), "{text}");
    }

    #[test]
    fn an_older_ide_can_select_its_own_version() {
        let tmp = tempfile::tempdir().unwrap();
        let dirs = dirs(tmp.path());
        fs::create_dir_all(&dirs.codex).unwrap();
        fs::write(
            dirs.codex.join("config.toml"),
            "[plugins.\"vpager@vvorkflow-ide-99-0-0\"]\nenabled=true",
        )
        .unwrap();
        let before = &plugin::inventory(&dirs)[1];
        assert!(before.installed && !before.bundled);
        apply(
            &dirs,
            "codex",
            Path::new("unused"),
            before.registration.as_deref(),
            true,
        )
        .unwrap();
        assert!(plugin::inventory(&dirs)[1].bundled);
    }
}

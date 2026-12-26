//! Files shared by installs and the handover between releases.
mod command;

use super::{ENGINE_VERSION, Unit, error, instance};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;

const TEMPLATE: &str = include_str!("../../vvorkflow-engine@.service");
const NAME: &str = "vvorkflow-engine@.service";
const SERVER: &str = "vvorkflow-server";
const OVERRIDE: &str = "[Service]\nExecStart=\nExecStart=/usr/lib/vvorkflow/%i/vvorkflow-server --service --app-settings \"%E/io.github.vulpes-facility.vvorkflow/settings.json\"\n";

pub(super) struct Layout {
    units: PathBuf,
    pub(super) data: PathBuf,
    home: PathBuf,
}

/// The same steps can run again after an interruption. Pin the candidate
/// and the exact previous instance before the candidate can take ownership.
#[derive(Serialize, Deserialize)]
pub(super) struct Switch {
    release: String,
    digest: String,
    root: PathBuf,
    pub previous: Option<String>,
    pub phase: Phase,
}

#[derive(Serialize, Deserialize)]
pub(super) enum Phase {
    Start,
    Enable,
    Disable,
}

fn read(path: &Path) -> Result<Option<String>, String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Ok(m) if m.is_file() => fs::read_to_string(path).map(Some).map_err(error),
        _ => Err(format!("Expected a regular file at {}.", path.display())),
    }
}

fn install(path: &Path, contents: &str) -> Result<(), String> {
    if let Some(current) = read(path)? {
        if current == contents {
            return Ok(());
        }
        return Err(format!(
            "Keep your changes to {}. Check its contents before installing.",
            path.display()
        ));
    }
    let parent = path.parent().ok_or("Missing parent folder.")?;
    fs::create_dir_all(parent).map_err(error)?;
    let mut temp = NamedTempFile::new_in(parent).map_err(error)?;
    temp.write_all(contents.as_bytes()).map_err(error)?;
    temp.persist_noclobber(path).map_err(error)?;
    Ok(())
}

fn environment(root: &Path) -> Result<String, String> {
    let text = root.to_str().ok_or("Use a UTF-8 projects root.")?;
    if !root.is_absolute() || text.chars().any(char::is_control) {
        return Err("Use an absolute projects root without control characters.".into());
    }
    let mut value = String::new();
    for c in text.chars() {
        if matches!(c, '"' | '\\' | '$' | '`') {
            value.push('\\');
        }
        value.push(c);
    }
    Ok(format!("VVORKFLOW_ROOT=\"{value}\"\n"))
}

pub(super) fn previous_release(name: &str) -> bool {
    semver::Version::parse(name).is_ok_and(|v| v < semver::Version::parse(ENGINE_VERSION).unwrap())
}

fn drop_ins_match(paths: &str, version: &str, expected: Option<&Path>) -> bool {
    let template = format!("{NAME}.d");
    let unit = format!("{}.d", instance(version));
    // systemd includes policies for all services in DropInPaths.
    let mut specific = paths.split_whitespace().map(Path::new).filter(|path| {
        path.parent()
            .and_then(Path::file_name)
            .is_some_and(|dir| dir == template.as_str() || dir == unit.as_str())
    });
    specific.next() == expected && specific.next().is_none()
}

impl Layout {
    pub fn new() -> Result<Self, String> {
        let config = dirs::config_dir().ok_or("Missing configuration directory.")?;
        let home = std::env::home_dir().ok_or("Missing home directory.")?;
        Ok(Self::under(home, config))
    }

    pub(super) fn under(home: PathBuf, config: PathBuf) -> Self {
        Self {
            units: config.join("systemd/user"),
            data: config.join("vvorkflow"),
            home,
        }
    }

    pub fn lock(&self) -> Result<File, String> {
        self.try_lock()?.ok_or_else(|| {
            "Cannot lock the service installation. Another operation is in progress.".into()
        })
    }

    pub fn try_lock(&self) -> Result<Option<File>, String> {
        fs::create_dir_all(&self.data).map_err(error)?;
        let file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(self.data.join("update.lock"))
            .map_err(error)?;
        match file.try_lock() {
            Ok(()) => Ok(Some(file)),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(e) => Err(format!("Cannot lock the service installation: {e}")),
        }
    }

    fn override_path(&self, version: &str) -> PathBuf {
        self.units
            .join(format!("{}.d/10-binary.conf", instance(version)))
    }

    pub(super) fn binary(&self, version: &str, deb: bool) -> PathBuf {
        let base = if deb {
            PathBuf::from("/usr/lib")
        } else {
            self.home.join(".local/lib")
        };
        base.join("vvorkflow").join(version).join(SERVER)
    }

    pub fn candidate(&self) -> Result<bool, String> {
        let exe = fs::metadata("/proc/self/exe").map_err(error)?;
        for deb in [false, true] {
            let file = self.binary(ENGINE_VERSION, deb);
            if fs::symlink_metadata(&file).is_ok_and(|m| {
                m.is_file() && m.mode() & 0o111 != 0 && (m.dev(), m.ino()) == (exe.dev(), exe.ino())
            }) {
                return Ok(deb);
            }
        }
        Err(format!(
            "Run this command from {} or the versioned package binary.",
            self.binary(ENGINE_VERSION, false).display()
        ))
    }

    pub fn check_loaded(&self, unit: &Unit, version: &str) -> Result<(), String> {
        let path = self.override_path(version);
        let deb = read(&path)?.is_some();
        if unit.load != "loaded"
            || Path::new(&unit.fragment) != self.units.join(NAME)
            || read(&self.units.join(NAME))?.as_deref() != Some(TEMPLATE)
            || !drop_ins_match(&unit.overrides, version, deb.then_some(path.as_path()))
            || (deb && read(&path)?.as_deref() != Some(OVERRIDE))
        {
            return Err(format!(
                "Unexpected unit or user edits for {}. Inspect systemctl --user cat {}.",
                instance(version),
                instance(version)
            ));
        }
        Ok(())
    }

    /// Only an instance whose owner was checked can lose automatic start.
    /// A stopped, enabled service has no socket to prove ownership.
    pub fn check_enabled(&self, switch: &Switch) -> Result<(), String> {
        let wanted = self.units.join("default.target.wants");
        let entries = match fs::read_dir(wanted) {
            Ok(entries) => entries,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(error(e)),
        };
        for entry in entries {
            let name = entry.map_err(error)?.file_name();
            let Some(version) = name
                .to_str()
                .and_then(|s| s.strip_prefix("vvorkflow-engine@"))
                .and_then(|s| s.strip_suffix(".service"))
            else {
                continue;
            };
            if version != ENGINE_VERSION && switch.previous.as_deref() != Some(version) {
                return Err(format!(
                    "{} is enabled but its ownership is unknown. Check service status before changing releases.",
                    instance(version)
                ));
            }
        }
        Ok(())
    }

    pub fn check_binary(&self, unit: &Unit) -> Result<(), String> {
        let installed = self.binary(
            ENGINE_VERSION,
            self.override_path(ENGINE_VERSION)
                .try_exists()
                .map_err(error)?,
        );
        let expected = fs::metadata(&installed).map_err(error)?;
        let running = fs::metadata(format!("/proc/{}/exe", unit.pid)).map_err(error)?;
        if (running.dev(), running.ino()) != (expected.dev(), expected.ino()) {
            return Err(format!("MainPID does not run {}.", installed.display()));
        }
        Ok(())
    }

    pub fn check_root(&self, root: &Path) -> Result<(), String> {
        let env = self.data.join("engine.env");
        if read(&env)?.as_deref() != Some(&environment(root)?)
            || fs::metadata(&env).map_err(error)?.mode() & 0o077 != 0
        {
            return Err(format!(
                "Check VVORKFLOW_ROOT and private permissions in {}. The file was preserved.",
                env.display()
            ));
        }
        Ok(())
    }

    pub fn prepare(&self, root: &Path, deb: bool) -> Result<(), String> {
        let path = self.override_path(ENGINE_VERSION);
        if !deb && read(&path)?.is_some() {
            return Err(
                "A package override exists for this release. Check the installed service.".into(),
            );
        }
        let env = self.data.join("engine.env");
        let contents = environment(root)?;
        if env.try_exists().map_err(error)? {
            self.check_root(root)?;
        }
        install(&self.units.join(NAME), TEMPLATE)?;
        install(&env, &contents)?;
        if deb {
            install(&path, OVERRIDE)?;
        }
        Ok(())
    }

    pub fn archive_only(&self) -> Result<(), String> {
        if self.candidate()? || read(&self.override_path(ENGINE_VERSION))?.is_some() {
            return Err(super::auto::DEBIAN.into());
        }
        if !self.selected_archive()? {
            return Err("Run service install to select the user archive first.".into());
        }
        Ok(())
    }

    pub fn schedule_files(&self, create: bool) -> Result<bool, String> {
        use super::systemd::{TIMER, UPDATER};
        let units = [
            (
                UPDATER,
                include_str!("../../vvorkflow-engine-update.service"),
            ),
            (TIMER, include_str!("../../vvorkflow-engine-update.timer")),
        ];
        let mut present = 0;
        for (name, contents) in units {
            let path = self.units.join(name);
            match read(&path)? {
                Some(text) if text == contents => present += 1,
                Some(_) => return Err(format!("Preserved changed unit {}.", path.display())),
                None => {}
            }
        }
        if create {
            for (name, contents) in units {
                install(&self.units.join(name), contents)?;
            }
            return Ok(true);
        }
        if present == 1 {
            return Err("Incomplete update units. Run update auto on to repair them.".into());
        }
        Ok(present == units.len())
    }

    fn timer_wants(&self) -> PathBuf {
        self.units
            .join("timers.target.wants")
            .join(super::systemd::TIMER)
    }

    pub fn timer_link(&self) -> Result<bool, String> {
        match fs::read_link(self.timer_wants()) {
            Ok(target) if target == self.unit_path(super::systemd::TIMER) => Ok(true),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
            _ => Err("Preserved an unknown link in timers.target.wants.".into()),
        }
    }

    pub fn remove_timer_link(&self) -> Result<(), String> {
        if self.timer_link()? {
            fs::remove_file(self.timer_wants()).map_err(error)?;
        }
        Ok(())
    }

    pub fn unit_path(&self, name: &str) -> PathBuf {
        self.units.join(name)
    }

    pub fn remove_override(&self) -> Result<(), String> {
        let path = self.override_path(ENGINE_VERSION);
        if read(&path)?.as_deref() == Some(OVERRIDE) {
            fs::remove_file(&path).map_err(error)?;
            let _ = fs::remove_dir(path.parent().unwrap());
        }
        Ok(())
    }

    fn phase(&self) -> PathBuf {
        self.data.join("service-switch.json")
    }

    pub fn switch(&self, root: &Path, previous: Option<String>) -> Result<Switch, String> {
        let mut hash = Sha256::new();
        io::copy(&mut File::open("/proc/self/exe").map_err(error)?, &mut hash).map_err(error)?;
        let digest = format!("{:x}", hash.finalize());
        if let Some(data) = read(&self.phase())?
            && fs::metadata(self.phase()).is_ok_and(|m| m.mode() & 0o077 == 0)
            && let Ok(saved) = serde_json::from_str::<Switch>(&data)
            && saved.release == ENGINE_VERSION
            && saved.digest == digest
            && saved.root == root
            && saved.previous.as_deref().is_none_or(previous_release)
            && (previous.is_none() || previous == saved.previous)
        {
            return Ok(saved);
        }
        Ok(Switch {
            release: ENGINE_VERSION.to_owned(),
            digest,
            root: root.to_owned(),
            previous,
            phase: Phase::Start,
        })
    }

    pub fn save(&self, step: &Switch) -> Result<(), String> {
        self.persist(&self.phase(), step)
    }

    pub(super) fn persist(&self, path: &Path, step: &impl Serialize) -> Result<(), String> {
        let mut file = NamedTempFile::new_in(&self.data).map_err(error)?;
        serde_json::to_writer(&mut file, step).map_err(error)?;
        file.as_file().sync_all().map_err(error)?;
        file.persist(path).map_err(error)?;
        self.sync_data()
    }

    fn sync_data(&self) -> Result<(), String> {
        File::open(&self.data)
            .and_then(|folder| folder.sync_all())
            .map_err(error)
    }

    /// The phase file is shared. Uninstall must preserve a different release's switch.
    pub fn cancel_switch(&self) -> Result<(), String> {
        if let Some(data) = read(&self.phase())?
            && serde_json::from_str::<Switch>(&data).is_ok_and(|s| s.release == ENGINE_VERSION)
        {
            self.finish()?;
        }
        Ok(())
    }

    pub fn finish(&self) -> Result<(), String> {
        fs::remove_file(self.phase()).map_err(error)?;
        self.sync_data()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place() -> (tempfile::TempDir, Layout) {
        let folder = tempfile::tempdir().unwrap();
        let home = folder.path().to_owned();
        let layout = Layout {
            units: home.join("units"),
            data: home.join("data"),
            home,
        };
        (folder, layout)
    }

    #[test]
    fn generic_policies_can_accompany_only_the_managed_override() {
        let policy = "/usr/lib/systemd/user/service.d/10-timeout-abort.conf";
        let user = "/home/test/.config/systemd/user/vvorkflow-engine@.service.d/custom.conf";
        let package =
            "/home/test/.config/systemd/user/vvorkflow-engine@1.0.0.service.d/10-binary.conf";
        let expected = Some(Path::new(package));
        assert!(drop_ins_match(policy, "1.0.0", None));
        assert!(drop_ins_match(
            &format!("{policy} {package}"),
            "1.0.0",
            expected
        ));
        assert!(!drop_ins_match(policy, "1.0.0", expected));
        assert!(!drop_ins_match(&format!("{policy} {user}"), "1.0.0", None));
        assert!(!drop_ins_match(
            &format!("{package} {user}"),
            "1.0.0",
            expected
        ));
        assert!(!drop_ins_match(
            &package.replace("/home/test/.config", "/etc"),
            "1.0.0",
            expected
        ));
    }

    #[test]
    fn uninstall_cancels_only_this_releases_switch() {
        let (_folder, layout) = place();
        let _lock = layout.lock().unwrap();
        let root = Path::new("/projects");
        let mut step = layout.switch(root, Some("0.0.1".into())).unwrap();
        layout.save(&step).unwrap();
        layout.cancel_switch().unwrap();
        assert!(layout.switch(root, None).unwrap().previous.is_none());
        step.release = "0.0.1".into();
        layout.save(&step).unwrap();
        layout.cancel_switch().unwrap();
        assert!(layout.phase().exists());
    }

    #[test]
    fn one_assignment_preserves_the_root_and_refuses_another_line() {
        assert_eq!(
            environment(Path::new("/a b/\"$x\\%i")).unwrap(),
            "VVORKFLOW_ROOT=\"/a b/\\\"\\$x\\\\%i\"\n"
        );
        for invalid in ["relative", "/root\nOTHER=1", "/root\r"] {
            assert!(environment(Path::new(invalid)).is_err());
        }
    }

    #[test]
    fn the_template_and_package_start_only_the_named_release() {
        for text in [TEMPLATE, OVERRIDE] {
            assert!(text.contains("/vvorkflow/%i/vvorkflow-server"));
            assert!(text.contains(
                "--service --app-settings \"%E/io.github.vulpes-facility.vvorkflow/settings.json\""
            ));
        }
        for rule in [
            "Type=exec",
            "RestartPreventExitStatus=73 78",
            "KillMode=mixed",
            "TimeoutStopSec=10",
            "UnsetEnvironment=VVORKFLOW_DIRECT_ADDR VVORKFLOW_REMOTE_PORT VVORKFLOW_TOKEN",
        ] {
            assert!(TEMPLATE.lines().any(|line| line == rule));
        }
    }

    #[test]
    fn installs_are_exclusive_and_preserve_edits() {
        let (_folder, layout) = place();
        let _lock = layout.lock().unwrap();
        assert!(layout.lock().is_err());
        let root = Path::new("/projects");
        layout.prepare(root, true).unwrap();
        layout.prepare(root, true).unwrap();
        let env = layout.data.join("engine.env");
        assert_eq!(fs::metadata(&env).unwrap().mode() & 0o777, 0o600);
        assert!(layout.prepare(Path::new("/other"), true).is_err());
        let file = layout.override_path(ENGINE_VERSION);
        fs::write(&file, "local").unwrap();
        assert!(layout.prepare(root, true).is_err());
        layout.remove_override().unwrap();
        assert_eq!(fs::read_to_string(file).unwrap(), "local");
        assert_eq!(fs::read_to_string(env).unwrap(), environment(root).unwrap());
    }

    #[test]
    fn resume_requires_the_exact_binary_root_and_previous_release() {
        let (_folder, layout) = place();
        let _lock = layout.lock().unwrap();
        let root = Path::new("/projects");
        let previous = Some("0.0.1".to_owned());
        let mut step = layout.switch(root, previous.clone()).unwrap();
        let wants = layout.units.join("default.target.wants");
        fs::create_dir_all(&wants).unwrap();
        fs::write(wants.join(instance("0.0.1")), "").unwrap();
        for phase in [Phase::Start, Phase::Enable, Phase::Disable] {
            step.phase = phase;
            layout.save(&step).unwrap();
            let resumed = layout.switch(root, None).unwrap();
            assert_eq!(resumed.previous, previous);
            layout.check_enabled(&resumed).unwrap();
        }
        assert_eq!(fs::metadata(layout.phase()).unwrap().mode() & 0o777, 0o600);
        assert!(
            layout
                .switch(Path::new("/other"), None)
                .unwrap()
                .previous
                .is_none()
        );
        step.digest.clear();
        layout.save(&step).unwrap();
        let fresh = layout.switch(root, None).unwrap();
        assert!(fresh.previous.is_none());
        assert!(layout.check_enabled(&fresh).is_err());
    }
}

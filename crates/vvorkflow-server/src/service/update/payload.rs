//! Publish complete, immutable release folders. Never unpack paths from the archive.
use super::{Layout, error, release::Asset, systemd};
use flate2::bufread::GzDecoder;
use rustix::fs::{CWD, RenameFlags, renameat_with};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions, Permissions};
use std::io::{self, Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

const EXPANDED: u64 = 128 * 1024 * 1024;
const SERVER: &str = "vvorkflow-server";

fn directory(path: &Path) -> Result<(), String> {
    if !fs::symlink_metadata(path).map_err(error)?.is_dir() {
        return Err(format!("Expected a directory at {}.", path.display()));
    }
    Ok(())
}

fn checked(path: &Path, hash: &str, executable: bool) -> Result<File, String> {
    directory(path.parent().unwrap())?;
    let mut file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(error)?;
    let info = file.metadata().map_err(error)?;
    if !info.is_file()
        || info.len() > EXPANDED
        || info.mode() & 0o6022 != 0
        || executable && info.mode() & 0o111 == 0
    {
        return Err(format!(
            "Unexpected file or permissions at {}.",
            path.display()
        ));
    }
    let mut digest = Sha256::new();
    io::copy(&mut (&mut file).take(EXPANDED + 1), &mut digest).map_err(error)?;
    if format!("{:x}", digest.finalize()) != hash {
        return Err(format!("Wrong digest at {}.", path.display()));
    }
    Ok(file)
}

fn write(path: &Path, mut reader: impl Read, size: u64, mode: u32) -> Result<(), String> {
    let mut out = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(path)
        .map_err(error)?;
    if io::copy(&mut reader, &mut out).map_err(error)? != size {
        return Err("Truncated release file.".into());
    }
    out.flush().map_err(error)?;
    out.set_permissions(Permissions::from_mode(mode))
        .map_err(error)?;
    out.sync_all().map_err(error)
}

fn extract(folder: &Path, bytes: &[u8], binary: &str) -> Result<(), String> {
    let mut archive = tar::Archive::new(GzDecoder::new(bytes).take(EXPANDED + 1));
    let mut names = vec![SERVER, "vvorkflow-engine@.service", "LICENSE"];
    for entry in archive.entries().map_err(error)?.raw(true) {
        let entry = entry.map_err(error)?;
        let size = entry.size();
        if !entry.header().entry_type().is_file()
            || !(1..=EXPANDED).contains(&size)
            || entry.link_name_bytes().is_some()
        {
            return Err("Unexpected release archive entry.".into());
        }
        let index = names
            .iter()
            .position(|name| name.as_bytes() == entry.path_bytes().as_ref())
            .ok_or("Unexpected or duplicate release path.")?;
        let name = names.swap_remove(index);
        write(
            &folder.join(name),
            entry,
            size,
            if name == SERVER { 0o755 } else { 0o644 },
        )?;
    }
    // Finish the gzip checksum and reject another member or hidden entries.
    let mut stream = archive.into_inner();
    let mut padding = Vec::new();
    (&mut stream)
        .take(64 * 1024 + 1)
        .read_to_end(&mut padding)
        .map_err(error)?;
    if !names.is_empty()
        || stream.limit() == 0
        || padding.len() > 64 * 1024
        || padding.iter().any(|b| *b != 0)
        || !stream.into_inner().into_inner().is_empty()
    {
        return Err("Incomplete or oversized release archive.".into());
    }
    checked(&folder.join(SERVER), binary, true)?;
    Ok(())
}

pub(super) fn destination(layout: &Layout, v: &str, deb: bool) -> PathBuf {
    if deb {
        layout.data.join(format!("packages-{v}"))
    } else {
        layout.binary(v, false).parent().unwrap().to_owned()
    }
}

pub(super) fn prepare(
    path: &Path,
    files: &[(&Asset, Vec<u8>)],
) -> Result<tempfile::TempDir, String> {
    let parent = path.parent().ok_or("Missing release parent.")?;
    fs::create_dir_all(parent).map_err(error)?;
    directory(parent)?;
    let temp = tempfile::Builder::new()
        .permissions(Permissions::from_mode(0o700))
        .tempdir_in(parent)
        .map_err(error)?;
    let folder = temp.path();
    match files {
        [(archive, data)] => extract(folder, data, archive.binary()?),
        [_, _] => {
            for (asset, data) in files {
                write(
                    &folder.join(&asset.name),
                    data.as_slice(),
                    asset.size as u64,
                    0o600,
                )?;
            }
            Ok(())
        }
        _ => Err("Invalid release selection.".into()),
    }?;
    File::open(temp.path())
        .and_then(|f| f.sync_all())
        .map_err(error)?;
    Ok(temp)
}

pub(super) fn publish(temp: tempfile::TempDir, path: &Path) -> Result<(), String> {
    let parent = path.parent().ok_or("Missing release parent.")?;
    renameat_with(CWD, temp.path(), CWD, path, RenameFlags::NOREPLACE).map_err(error)?;
    File::open(parent).and_then(|f| f.sync_all()).map_err(error)
}

fn quote(path: &Path) -> Result<String, String> {
    let text = path.to_str().ok_or("Use a UTF-8 installation path.")?;
    if !path.is_absolute() || text.chars().any(char::is_control) {
        return Err("Unsafe package path.".into());
    }
    Ok(format!("'{}'", text.replace('\'', "'\\''")))
}

pub(super) fn instructions(path: &Path, assets: &[&Asset], v: &str) -> Result<(), String> {
    let mut args = String::new();
    for asset in assets {
        let file = path.join(&asset.name);
        checked(&file, &asset.sha256, false)?;
        args.push(' ');
        args.push_str(&quote(&file)?);
    }
    println!(
        "Install the verified packages manually, then repeat update apply as your login user.\nsudo dpkg -i{args}\nsudo apt-mark manual {SERVER}-{v}"
    );
    Ok(())
}

async fn packages(v: &str, path: &Path) -> Result<(), String> {
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "amd64",
        _ => return Err("Unsupported Debian architecture.".into()),
    };
    let versioned = format!("{SERVER}-{v}");
    for package in [&versioned[..], SERVER] {
        let fields = systemd::run(
            "/usr/bin/dpkg-query",
            &["-W", "-f=${Status}\\t${Version}\\t${Architecture}", package],
        )
        .await?;
        if fields != format!("install ok installed\t{v}\t{arch}") {
            return Err(format!("Expected installed {package} {v} {arch}."));
        }
    }
    let name = path.to_str().ok_or("Invalid package path.")?;
    let owner = systemd::run("/usr/bin/dpkg-query", &["-S", name]).await?;
    if owner.trim_end() != format!("{versioned}: {name}") {
        return Err("The expected package does not own the executable.".into());
    }
    Ok(())
}

pub(super) async fn installed(
    layout: &Layout,
    v: &str,
    deb: bool,
    binary: &str,
) -> Result<File, String> {
    let path = layout.binary(v, deb);
    if deb {
        packages(v, &path).await?;
    }
    checked(&path, binary, true)
}

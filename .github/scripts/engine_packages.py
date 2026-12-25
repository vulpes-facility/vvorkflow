"""Build the native Linux packages and describe both builds for the updater."""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

SERVER = "vvorkflow-server"
UNIT = "vvorkflow-engine@.service"
CONFIG = Path("apps/desktop/src-tauri/tauri.conf.json")
PROTOCOL = Path("crates/vvorkflow-protocol/src/lib.rs")
HOMEPAGE = "https://github.com/vulpes-facility/vvorkflow"
# The notices of the third-party crates in the engine (third-party/notices.mjs).
NOTICES = Path("target/notices/engine/third-party-notices.txt")
RELEASES = f"{HOMEPAGE}/releases/download"
# Rust architecture, archive suffix, Debian architecture, readelf machine.
TARGETS = {
    "x86_64": ("x64", "amd64", "Advanced Micro Devices X86-64"),
    "aarch64": ("arm64", "arm64", "AArch64"),
}


def version(tag):
    value = json.loads(CONFIG.read_text())["version"]
    if not re.fullmatch(r"(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){2}", value) or tag != f"v{value}":
        raise ValueError("The engine tag must match the stable desktop version")
    return value


def protocol(name):
    return int(re.search(rf"^pub const {name}: u32 = (\d+);$", PROTOCOL.read_text(), re.M)[1])


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def names(arch, release):
    suffix, deb, _ = TARGETS[arch]
    return {
        "tar.gz": f"{SERVER}_{release}_linux-{suffix}.tar.gz",
        "deb": f"{SERVER}-{release}_{release}_{deb}.deb",
        "deb-meta": f"{SERVER}_{release}_{deb}.deb",
    }


def license_text(release):
    """The project license, then the third-party notices of the engine.

    The updater accepts only three files in the archive, so the notices are
    part of LICENSE and not a file of their own.
    """
    notices = NOTICES.read_bytes()
    if not notices.startswith(f"Third-party software in vvorkflow {release}, Linux engine\n".encode()):
        raise ValueError(f"{NOTICES} is not the notices of the engine {release}")
    return Path("LICENSE").read_bytes() + b"\n" + notices


def check_license(text, release):
    """A packaged LICENSE: the project license, then the notices of this release."""
    head = Path("LICENSE").read_bytes() + f"\nThird-party software in vvorkflow {release}, Linux engine\n".encode()
    if not text.startswith(head) or b"\n- tokio " not in text:
        raise ValueError("The license of the package has no third-party notices")


def check_binary(binary, arch):
    _, _, machine = TARGETS[arch]
    elf = subprocess.check_output(["readelf", "-Whld", binary], text=True, env={**os.environ, "LC_ALL": "C"})
    if (not re.search(r"Class:\s+ELF64\b", elf) or
            not re.search(rf"Machine:\s+{re.escape(machine)}\s*$", elf, re.M) or
            re.search(r"^\s*INTERP\b|\(NEEDED\)", elf, re.M)):
        raise ValueError(f"Expected a static {arch} executable")


def set_modes(root, executables=()):
    """Give the folder and each path in it a fixed mode, whatever the umask
    of the build: 0755 for a directory and an executable, 0644 for any other
    file. Explicit modes and not a umask, because copytree copies the modes
    of its source and an archive takes the modes of its files."""
    for path in (root, *root.rglob("*")):
        executable = path.is_dir() or path.relative_to(root).as_posix() in executables
        path.chmod(0o755 if executable else 0o644)


def prepare_payload(payload, binary, release):
    """The three files of the archive and of the versioned package."""
    shutil.copyfile(binary, payload / SERVER)
    shutil.copyfile(Path("crates") / SERVER / UNIT, payload / UNIT)
    (payload / "LICENSE").write_bytes(license_text(release))
    set_modes(payload, {SERVER})


def debian_root(root, arch, release, payload, meta):
    """The files of a Debian package. The metapackage owns no executable or service path."""
    versioned = f"{SERVER}-{release}"
    package = SERVER if meta else versioned
    control = root / "DEBIAN/control"
    control.parent.mkdir()
    fields = [
        f"Package: {package}", f"Version: {release}", f"Architecture: {TARGETS[arch][1]}",
        "Section: devel", "Priority: optional",
        "Maintainer: vvorkflow contributors <vulpes-facility@users.noreply.github.com>",
        f"Homepage: {HOMEPAGE}",
        "Description: vvorkflow engine for Linux workspace sessions",
    ]
    if meta:
        fields.append(f"Depends: {versioned} (= {release})")
    else:
        shutil.copytree(payload, root / "usr/lib/vvorkflow" / release)
    control.write_text("\n".join(fields) + "\n")
    docs = root / "usr/share/doc" / package
    docs.mkdir(parents=True)
    shutil.copyfile(payload / "LICENSE", docs / "copyright")
    set_modes(root, set() if meta else {f"usr/lib/vvorkflow/{release}/{SERVER}"})


def debian(dest, arch, release, payload, meta):
    with tempfile.TemporaryDirectory() as tmp:
        debian_root(Path(tmp), arch, release, payload, meta)
        subprocess.run(["dpkg-deb", "--root-owner-group", "-Zgzip", "--build", tmp, dest], check=True)


def check_modes(deb, executable):
    """The mode of each path of a Debian package: rwxr-xr-x for a directory
    and the executable, rw-r--r-- for any other file."""
    for line in subprocess.check_output(["dpkg-deb", "--contents", deb], text=True).splitlines():
        mode, path = line.split()[0], line.split()[-1]
        wanted = ("d" if mode.startswith("d") else "-") + (
            "rwxr-xr-x" if mode.startswith("d") or path == f"./{executable}" else "rw-r--r--")
        if mode != wanted:
            raise ValueError(f"{path} has the mode {mode} in {deb}")


def package(binary, arch, release, out):
    check_binary(binary, arch)
    files = names(arch, release)
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        payload = Path(tmp)
        prepare_payload(payload, binary, release)
        with tarfile.open(out / files["tar.gz"], "w:gz", format=tarfile.USTAR_FORMAT) as archive:
            for name in (SERVER, UNIT, "LICENSE"):
                archive.add(payload / name, arcname=name)
        for fmt in ("deb", "deb-meta"):
            debian(out / files[fmt], arch, release, payload, fmt == "deb-meta")
    verify(out, arch, release, digest(binary))


def verify(folder, arch, release, expected=None):
    """Check the files again after the transfer between the build and signing jobs."""
    files = names(arch, release)
    with tempfile.TemporaryDirectory() as tmp:
        binary = Path(tmp) / SERVER
        with tarfile.open(folder / files["tar.gz"]) as archive:
            if (sorted(archive.getnames()) != sorted([SERVER, UNIT, "LICENSE"]) or
                    any(not item.isfile() for item in archive) or
                    archive.getmember(SERVER).mode != 0o755 or
                    archive.getmember(UNIT).mode != 0o644 or
                    archive.getmember("LICENSE").mode != 0o644):
                raise ValueError("Unexpected archive contents")
            if archive.extractfile(UNIT).read() != (Path("crates") / SERVER / UNIT).read_bytes():
                raise ValueError("The service template changed")
            license = archive.extractfile("LICENSE").read()
            check_license(license, release)
            if expected is not None and license != license_text(release):
                raise ValueError("The archive license differs from the notices of the build")
            with binary.open("wb") as stream:
                shutil.copyfileobj(archive.extractfile(SERVER), stream)
        check_binary(binary, arch)
        sha = digest(binary)
        if expected is not None and sha != expected:
            raise ValueError("Packaged executable differs from the build")
        for fmt in ("deb", "deb-meta"):
            deb = folder / files[fmt]
            package = SERVER if fmt == "deb-meta" else f"{SERVER}-{release}"
            fields = {"Package": package, "Version": release, "Architecture": TARGETS[arch][1]}
            if fmt == "deb-meta":
                fields["Depends"] = f"{SERVER}-{release} (= {release})"
            for key, value in fields.items():
                if subprocess.check_output(["dpkg-deb", "-f", deb, key], text=True).strip() != value:
                    raise ValueError(f"Wrong {key} in {deb}")
            check_modes(deb, f"usr/lib/vvorkflow/{release}/{SERVER}")
            root = Path(tmp) / fmt
            subprocess.run(["dpkg-deb", "-x", deb, root], check=True)
            payload = root / "usr/lib/vvorkflow" / release
            wanted = {root / "usr/share/doc" / package / "copyright"}
            if fmt == "deb":
                wanted.update(payload / name for name in (SERVER, UNIT, "LICENSE"))
            if {p for p in root.rglob("*") if not p.is_dir()} != wanted:
                raise ValueError(f"Unexpected paths in {deb}")
            if (root / "usr/share/doc" / package / "copyright").read_bytes() != license:
                raise ValueError(f"The copyright file of {deb} differs from the archive license")
            if fmt == "deb" and (digest(payload / SERVER) != sha or
                                 (payload / SERVER).stat().st_mode & 0o777 != 0o755 or
                                 payload.stat().st_mode & 0o777 != 0o755 or
                                 (payload / UNIT).read_bytes() != (Path("crates") / SERVER / UNIT).read_bytes() or
                                 (payload / "LICENSE").read_bytes() != license):
                raise ValueError("The Debian payload differs from the archive")
        return sha


def manifest(folder, release):
    def asset(name):
        path = folder / name
        return {"name": name, "size": path.stat().st_size, "sha256": digest(path),
                "url": f"{RELEASES}/v{release}/{name}", "signature": name + ".sig"}

    assets = []
    for arch in TARGETS:
        sha = verify(folder, arch, release)
        for fmt, name in names(arch, release).items():
            item = asset(name)
            item.update(target=f"{arch}-unknown-linux-musl", format=fmt)
            if fmt != "deb-meta":
                item["binarySha256"] = sha
            assets.append(item)
    if {p.name for p in folder.iterdir()} != {a["name"] for a in assets}:
        raise ValueError("Expected exactly two sets of engine packages")
    (folder / "SHA256SUMS").write_text("".join(f"{a['sha256']}  {a['name']}\n" for a in assets))
    data = {"schema": 1, "product": SERVER, "version": release,
            "protocol": protocol("PROTOCOL_VERSION"),
            "firstSessionProtocol": protocol("FIRST_SESSION_PROTOCOL"),
            "checksums": asset("SHA256SUMS"), "assets": assets}
    (folder / "engine.json").write_text(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    release = version(os.environ["VVORKFLOW_RELEASE_TAG"])
    if sys.argv[1:] == ["manifest"]:
        manifest(Path("target/engine"), release)
    else:
        _, arch, binary = sys.argv
        package(Path(binary), arch, release, Path("target/engine"))

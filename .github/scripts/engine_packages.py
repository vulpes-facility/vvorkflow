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


def check_binary(binary, arch):
    _, _, machine = TARGETS[arch]
    elf = subprocess.check_output(["readelf", "-Whld", binary], text=True, env={**os.environ, "LC_ALL": "C"})
    if (not re.search(r"Class:\s+ELF64\b", elf) or
            not re.search(rf"Machine:\s+{re.escape(machine)}\s*$", elf, re.M) or
            re.search(r"^\s*INTERP\b|\(NEEDED\)", elf, re.M)):
        raise ValueError(f"Expected a static {arch} executable")


def debian(dest, arch, release, payload, meta):
    """The metapackage owns no executable or service path."""
    versioned = f"{SERVER}-{release}"
    package = SERVER if meta else versioned
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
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
            shutil.copytree(payload, root / "usr/lib/vvorkflow" / release).chmod(0o755)
        control.write_text("\n".join(fields) + "\n")
        docs = root / "usr/share/doc" / package
        docs.mkdir(parents=True)
        shutil.copyfile("LICENSE", docs / "copyright")
        subprocess.run(["dpkg-deb", "--root-owner-group", "-Zgzip", "--build", root, dest], check=True)


def package(binary, arch, release, out):
    check_binary(binary, arch)
    files = names(arch, release)
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        payload = Path(tmp)
        shutil.copyfile(binary, payload / SERVER)
        (payload / SERVER).chmod(0o755)
        shutil.copyfile(Path("crates") / SERVER / UNIT, payload / UNIT)
        shutil.copyfile("LICENSE", payload / "LICENSE")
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
                    archive.getmember(SERVER).mode != 0o755):
                raise ValueError("Unexpected archive contents")
            if (archive.extractfile(UNIT).read() != (Path("crates") / SERVER / UNIT).read_bytes() or
                    archive.extractfile("LICENSE").read() != Path("LICENSE").read_bytes()):
                raise ValueError("The service template or license changed")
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
            root = Path(tmp) / fmt
            subprocess.run(["dpkg-deb", "-x", deb, root], check=True)
            payload = root / "usr/lib/vvorkflow" / release
            wanted = {root / "usr/share/doc" / package / "copyright"}
            if fmt == "deb":
                wanted.update(payload / name for name in (SERVER, UNIT, "LICENSE"))
            if {p for p in root.rglob("*") if not p.is_dir()} != wanted:
                raise ValueError(f"Unexpected paths in {deb}")
            if fmt == "deb" and (digest(payload / SERVER) != sha or
                                 (payload / SERVER).stat().st_mode & 0o777 != 0o755 or
                                 payload.stat().st_mode & 0o777 != 0o755 or
                                 (payload / UNIT).read_bytes() != (Path("crates") / SERVER / UNIT).read_bytes() or
                                 (payload / "LICENSE").read_bytes() != Path("LICENSE").read_bytes()):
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

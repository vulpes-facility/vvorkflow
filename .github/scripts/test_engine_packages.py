"""Check the updater contract without release credentials or a network request."""

import json
import os
import platform
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import engine_packages as engine


class EnginePackages(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.out = Path(folder.name)
        self.release = json.loads(engine.CONFIG.read_text())["version"]

    def test_tag_is_exact(self):
        self.assertEqual(engine.version("v" + self.release), self.release)
        for tag in (self.release, "v" + self.release + "-rc.1", "v" + self.release + ".0"):
            with self.assertRaises(ValueError):
                engine.version(tag)

    def test_wrong_machine_interpreter_and_dynamic_dependencies_fail(self):
        base = "Class: ELF64\nMachine: AArch64\n"
        for extra in ("  INTERP 0x0000\n", "  0x01 (NEEDED) libc.so\n"):
            with patch("subprocess.check_output", return_value=base + extra):
                with self.assertRaises(ValueError):
                    engine.check_binary("test", "aarch64")
        with patch("subprocess.check_output", return_value=base):
            with self.assertRaises(ValueError):
                engine.check_binary("test", "x86_64")

    def test_the_license_carries_the_third_party_notices_of_the_release(self):
        notices = self.out / "notices.txt"
        head = f"Third-party software in vvorkflow {self.release}, Linux engine\n"
        notices.write_bytes((head + "\n- tokio 1.0.0\n").encode())
        with patch.object(engine, "NOTICES", notices):
            text = engine.license_text(self.release)
        self.assertEqual(text, Path("LICENSE").read_bytes() + b"\n" + notices.read_bytes())
        engine.check_license(text, self.release)
        for wrong in (Path("LICENSE").read_bytes(), text.replace(b"- tokio", b"- other"),
                      text.replace(self.release.encode(), b"0.0.0")):
            with self.assertRaises(ValueError):
                engine.check_license(wrong, self.release)
        notices.write_bytes(head.replace(self.release, "0.0.0").encode())
        with patch.object(engine, "NOTICES", notices), self.assertRaises(ValueError):
            engine.license_text(self.release)

    @unittest.skipIf(os.name == "nt", "Windows has no POSIX modes")
    def test_each_path_of_the_packages_has_a_fixed_mode_under_any_umask(self):
        notices = self.out / "notices.txt"
        notices.write_bytes(f"Third-party software in vvorkflow {self.release}, Linux engine\n".encode())
        binary = self.out / "binary"
        binary.write_bytes(b"\x7fELF")
        server = f"usr/lib/vvorkflow/{self.release}/{engine.SERVER}"
        previous = os.umask(0)
        try:
            payload = self.out / "payload"
            payload.mkdir()
            with patch.object(engine, "NOTICES", notices):
                engine.prepare_payload(payload, binary, self.release)
            roots = {"payload": (payload, {engine.SERVER})}
            for meta in (False, True):
                root = self.out / f"root-{meta}"
                root.mkdir()
                engine.debian_root(root, "x86_64", self.release, payload, meta)
                roots[f"root-{meta}"] = (root, set() if meta else {server})
        finally:
            os.umask(previous)
        for name, (root, executables) in roots.items():
            for path in (root, *root.rglob("*")):
                relative = path.relative_to(root).as_posix()
                wanted = 0o755 if path.is_dir() or relative in executables else 0o644
                self.assertEqual(path.stat().st_mode & 0o777, wanted, f"{name}: {relative}")

    @unittest.skipUnless(platform.system() == "Linux" and shutil.which("dpkg-deb") and
                         list(Path("target").glob("*-unknown-linux-musl/release/vvorkflow-server")),
                         "the native build supplies the executable")
    def test_packages_built_under_umask_zero_pass_their_check(self):
        binary = Path("target") / f"{platform.machine()}-unknown-linux-musl/release" / engine.SERVER
        previous = os.umask(0)
        try:
            # package() checks each file of the packages with verify().
            engine.package(binary, platform.machine(), self.release, self.out)
        finally:
            os.umask(previous)

    @unittest.skipUnless(Path("target/engine").exists() and platform.system() == "Linux",
                         "the native build supplies the packages")
    def test_real_payload_cannot_be_omitted_or_replaced_by_meta(self):
        arch = platform.machine()
        files = engine.names(arch, self.release)
        for name in files.values():
            shutil.copyfile(Path("target/engine") / name, self.out / name)
        engine.verify(self.out, arch, self.release)
        with self.assertRaises(FileNotFoundError):
            engine.manifest(self.out, self.release)
        self.assertFalse((self.out / "engine.json").exists())
        shutil.copyfile(self.out / files["deb-meta"], self.out / files["deb"])
        with self.assertRaises(ValueError):
            engine.verify(self.out, arch, self.release)

    @patch("engine_packages.verify", return_value="b" * 64)
    def test_six_unique_assets_with_exact_urls_digests_and_signatures(self, verify):
        for arch in engine.TARGETS:
            for name in engine.names(arch, self.release).values():
                (self.out / name).write_bytes(name.encode())
        engine.manifest(self.out, self.release)
        self.assertEqual(verify.call_count, 2)
        data = json.loads((self.out / "engine.json").read_text())
        self.assertEqual(data["product"], "vvorkflow-server")
        self.assertEqual(data["version"], self.release)
        self.assertLessEqual(data["firstSessionProtocol"], data["protocol"])
        self.assertEqual(len({a["name"] for a in data["assets"]}), 6)
        self.assertEqual({(a["target"], a["format"]) for a in data["assets"]},
                         {(f"{arch}-unknown-linux-musl", fmt) for arch in engine.TARGETS
                          for fmt in ("tar.gz", "deb", "deb-meta")})
        for item in [*data["assets"], data["checksums"]]:
            name = item["name"]
            self.assertEqual(item["signature"], name + ".sig")
            self.assertEqual(item["size"], (self.out / name).stat().st_size)
            self.assertEqual(item["sha256"], engine.digest(self.out / name))
            self.assertEqual(item["url"], f"{engine.RELEASES}/v{self.release}/{name}")
            if item.get("format") in ("deb", "tar.gz"):
                self.assertEqual(item["binarySha256"], "b" * 64)
        sums = (self.out / "SHA256SUMS").read_text().splitlines()
        self.assertEqual(sums, [f"{a['sha256']}  {a['name']}" for a in data["assets"]])

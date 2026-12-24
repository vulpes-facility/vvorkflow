"""Check the updater contract without release credentials or a network request."""

import json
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

import json
import posixpath
import re
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

import ci_plan as ci


class SelectTests(unittest.TestCase):
    def test_metadata_edit_and_base_change_are_distinct(self):
        event = {"action": "edited", "changes": {"title": {}}}
        self.assertEqual(ci.plan(event, True, ""), "metadata")
        event.update(changes={"base": {}}, pull_request={"base": {"sha": "0" * 40, "ref": "main"}})
        self.assertEqual(ci.plan(event, True, ""), "full")

    @patch("ci_plan.git", return_value='{"version":"1.1.2"}')
    @patch("ci_plan.Path.read_text", return_value='{"version":"1.1.10"}')
    def test_mail_changes_invalidate_the_affected_agent_caches(self, read, git):
        root = "crates/vvorkflow-server/mail/"
        ci.mail_versions({root + "SKILL.md"}, "before")
        self.assertEqual(git.call_count, 3)
        git.reset_mock()
        ci.mail_versions({root + "monitors.json", "README.md"}, "before")
        git.assert_called_once_with("show", "before:" + root + "claude.json")
        for version in ("1.1.2", "1.0.9", "1.1.03"):
            read.return_value = json.dumps({"version": version})
            with self.assertRaisesRegex(ValueError, "codex"):
                ci.mail_versions({root + "codex.json"}, "before")
        with self.assertRaisesRegex(ValueError, "antigravity"):
            ci.mail_versions({root + "hooks.json"}, "before")

    def test_select_by_scope(self):
        engine = {"crates/vvorkflow-engine/src/session.rs"}
        self.assertEqual(ci.select(engine, "", True), "native")
        self.assertEqual(ci.select(engine, "", False), "full")
        self.assertEqual(ci.select({"docs/architecture.md"}, "", True), "docs")
        self.assertEqual(ci.select({"README.md", "docs/images/workbench.png"}, "", True), "docs")
        self.assertEqual(ci.select({"docs/images/script.py"}, "", True), "full")
        for path in ("apps/desktop/src/page.tsx", ".github/workflows/ci.yml",
                     "crates/vvorkflow-protocol/src/lib.rs", "pnpm-lock.yaml"):
            self.assertEqual(ci.select(engine | {path}, "", True), "full")

    @patch("ci_plan.git", return_value='{"version":"0.10.0","name":"app"}')
    @patch("ci_plan.Path.read_text")
    def test_only_release_metadata_can_take_the_version_path(self, read, _git):
        app = {"version": "0.11.0", "name": "app"}
        read.side_effect = [json.dumps(app), '{".":"0.11.0"}', '# Changelog\n## [0.11.0](url)']
        self.assertEqual(ci.select(ci.VERSION_FILES, "base", True), "version")
        read.side_effect = [json.dumps(app | {"name": "changed"})]
        self.assertEqual(ci.select(ci.VERSION_FILES, "base", True), "full")
        read.side_effect = [json.dumps(app), '{".":"0.12.0"}', '## [0.11.0](url)']
        with self.assertRaises(ValueError):
            ci.select(ci.VERSION_FILES, "base", True)

    @patch("ci_plan.api")
    def test_require_matching_recent_full_success(self, api):
        run = {"id": 9, "head_repository": {"full_name": "repo"}, "event": "pull_request",
               "created_at": datetime.now(timezone.utc).isoformat()}
        jobs = [{"name": name, "conclusion": "success", "steps": []} for name in ci.JOBS]
        plan = next(j for j in jobs if j["name"] == "plan")
        plan["steps"].append({"name": "Test tree abc", "conclusion": "success"})

        def check(tree="abc"):
            api.side_effect = [{"workflow_runs": [run]}, {"jobs": jobs}]
            return ci.verified("sha", tree, "repo")

        self.assertTrue(check())
        self.assertFalse(check("different"))
        # A partial run cannot vouch for a later skip.
        for name in ("screens", "android", "engine (ubuntu-24.04)", "engine (ubuntu-24.04-arm)"):
            job = next(j for j in jobs if j["name"] == name)
            job["conclusion"] = "skipped"
            self.assertFalse(check())
            job["conclusion"] = "success"
        jobs[0]["conclusion"] = "skipped"
        self.assertFalse(check())
        jobs[0]["conclusion"] = "success"
        run["head_repository"]["full_name"] = "fork"
        self.assertFalse(check())
        run["head_repository"]["full_name"] = "repo"
        run["created_at"] = "2020-01-01T00:00:00Z"
        self.assertFalse(check())
        api.side_effect = OSError("offline")
        self.assertFalse(ci.verified("sha", "abc", "repo"))

    @patch("ci_plan.verified")
    @patch("ci_plan.git")
    def test_develop_never_runs_the_full_suite(self, git, verified):
        for event, is_pr in (({"action": "synchronize", "pull_request": {"base": {"sha": "base", "ref": "develop"}}}, True),
                             ({"ref": "refs/heads/develop", "before": "base"}, False)):
            git.side_effect = ["apps/desktop/src/page.tsx\0.github/workflows/ci.yml\0"]
            self.assertEqual(ci.plan(event, is_pr, "tree"), "changed")
            git.side_effect = ["crates/vvorkflow-engine/src/session.rs\0"]
            self.assertEqual(ci.plan(event, is_pr, "tree"), "native" if is_pr else "changed")
            git.side_effect = ["docs/architecture.md\0"]
            self.assertEqual(ci.plan(event, is_pr, "tree"), "docs")
        # The first push of develop has no base to select the browser tests
        # from, and Playwright refuses the zero commit, so it skips them.
        git.side_effect = None
        self.assertEqual(ci.plan({"ref": "refs/heads/develop", "before": "0" * 40}, False, "tree"),
                         "native")
        verified.assert_not_called()

    @patch("ci_plan.verified")
    @patch("ci_plan.git")
    def test_pull_requests_into_main_always_run_the_full_suite(self, git, verified):
        event = {"action": "synchronize", "pull_request": {"base": {"sha": "main", "ref": "main"}}}
        for paths in ("docs/architecture.md\0", "crates/vvorkflow-engine/src/session.rs\0",
                      "apps/desktop/src/page.tsx\0"):
            git.side_effect = [paths]
            self.assertEqual(ci.plan(event, True, "tree"), "full")
        verified.assert_not_called()
        self.assertEqual(ci.plan(dict(event, action="edited", changes={"title": {}}), True, "tree"),
                         "metadata")

    @patch("ci_plan.version_only", return_value=True)
    @patch("ci_plan.git")
    def test_only_the_release_please_pull_request_keeps_its_version_mode(self, git, _version):
        for head, mode in (("release-please--branches--main--components--vvorkflow", "version"),
                           ("release/0.16.0", "full"), ("hotfix/0.16.0", "full")):
            git.side_effect = ["\0".join(sorted(ci.VERSION_FILES)) + "\0"]
            event = {"action": "synchronize",
                     "pull_request": {"base": {"sha": "main", "ref": "main"}, "head": {"ref": head}}}
            self.assertEqual(ci.plan(event, True, "tree"), mode, head)

    @patch.dict("os.environ", GITHUB_REPOSITORY="repo")
    @patch("ci_plan.verified", side_effect=[False, True])
    @patch("ci_plan.git")
    def test_release_can_reuse_feature_tests_through_a_develop_merge(self, git, verified):
        git.side_effect = ["app.tsx\0", "main develop", "tree", "base feature", "tree"]
        push = {"ref": "refs/heads/main", "before": "main"}
        self.assertEqual(ci.plan(push, False, "tree"), "verified")
        verified.assert_called_with("feature", "tree", "repo")
        git.side_effect = ["app.tsx\0", "main develop", "old"]
        self.assertEqual(ci.plan(push, False, "tree"), "full")


class EngineTests(unittest.TestCase):
    def test_both_native_builds_follow_their_inputs(self):
        for mode in ("native", "changed"):
            self.assertTrue(ci.engine(mode, None))
            for path in ("apps/desktop/src-tauri/tauri.bundle.json",
                         "crates/vvorkflow-engine/src/lib.rs", "crates/vvorkflow-protocol/src/lib.rs",
                         "crates/vvorkflow-server/vvorkflow-engine@.service", "Cargo.toml",
                         "Cargo.lock", "rust-toolchain.toml", "LICENSE", ".github/actions/engine/action.yml",
                         ".github/scripts/engine_packages.py", ".github/scripts/test_engine_packages.py",
                         ".github/scripts/check-engine.sh", ".github/scripts/sign-engine.sh",
                         ".github/workflows/ci.yml", ".github/scripts/ci_plan.py"):
                self.assertTrue(ci.engine(mode, {"README.md", path}), (mode, path))
            self.assertFalse(ci.engine(mode, {"apps/desktop/src-tauri/src/lib.rs",
                                              "apps/desktop/src/app/main.tsx", "README.md"}))

    def test_only_full_ignores_the_input_list(self):
        self.assertTrue(ci.engine("full", set()))
        for mode in ("metadata", "docs", "version", "verified"):
            self.assertFalse(ci.engine(mode, {"Cargo.lock"}), mode)

    def test_every_engine_pattern_matches_a_file(self):
        files = ci.git("ls-files", "-z").split("\0")[:-1]
        for pattern in ci.ENGINE:
            self.assertTrue(any(ci.glob(pattern).fullmatch(path) for path in files), pattern)


class AndroidTests(unittest.TestCase):
    """The Android job runs for the changes that reach the Android app."""

    def test_the_android_job_runs_for_a_change_that_reaches_the_android_app(self):
        for path in ("apps/desktop/src/app/android.tsx", "apps/desktop/src/pages/android/ui/terminals.tsx",
                     "apps/desktop/src/shared/ui/terminal-surface.tsx",
                     "apps/desktop/src/app/styles/tokens.css", "apps/desktop/vite.config.ts",
                     "apps/desktop/src-tauri/src/android.rs", "apps/desktop/src-tauri/src/lib.rs",
                     "apps/desktop/src-tauri/src/android/copies.rs",
                     "apps/desktop/src-tauri/src/pc_transfers.rs",
                     "apps/desktop/src-tauri/tauri.android.conf.json",
                     "apps/desktop/src-tauri/capabilities/android.json",
                     "apps/desktop/src-tauri/gen/android/app/build.gradle.kts",
                     "apps/desktop/e2e-app/android.test.ts", "apps/desktop/package.json",
                     "apps/desktop/tsconfig.app.json", "apps/desktop/src-tauri/icons/icon.png",
                     "apps/desktop/src-tauri/src/links.rs",
                     "apps/desktop/src-tauri/src/release_page.rs",
                     "apps/desktop/src-tauri/src/pc_requests.rs",
                     "apps/desktop/src-tauri/src/release_check.rs",
                     "crates/vvorkflow-engine/src/session.rs",
                     "crates/vvorkflow-protocol/src/lib.rs", "crates/vvorkflow-server/src/lib.rs",
                     "Cargo.toml", "package.json", "pnpm-workspace.yaml",
                     "pnpm-lock.yaml", "Cargo.lock", "rust-toolchain.toml", "LICENSE",
                     ".github/workflows/ci.yml", ".github/actions/android/action.yml",
                     ".github/scripts/ci_plan.py"):
            for mode in ("changed", "native"):
                self.assertTrue(ci.android(mode, {"README.md", path}), (mode, path))

    def test_the_android_job_skips_a_change_that_does_not_reach_the_android_app(self):
        for path in ("apps/desktop/src/pages/workbench/ui/search/search-view.tsx",
                     "apps/desktop/src/app/main.tsx", "apps/desktop/src-tauri/src/desktop.rs",
                     "apps/desktop/src-tauri/capabilities/default.json",
                     "apps/desktop/src-tauri/src/settings.rs",
                     "apps/desktop/e2e/android-ime.spec.ts", "apps/desktop/e2e-app/app.test.ts",
                     ".github/workflows/release.yml", "docs/architecture/android.md"):
            self.assertFalse(ci.android("changed", {path}), path)

    def test_the_full_suite_runs_the_android_job_and_the_other_modes_do_not(self):
        android = {"apps/desktop/src/app/android.tsx"}
        self.assertTrue(ci.android("full", set()))
        for mode in ("docs", "version", "metadata", "verified"):
            self.assertFalse(ci.android(mode, android), mode)
        # The first push of develop has no base to select from.
        self.assertTrue(ci.android("native", None))

    def test_each_module_of_the_android_app_core_is_in_the_list(self):
        # A module of lib.rs without `not(target_os = "android")` compiles for Android.
        lib = ci.Path(ci.DESKTOP + "src-tauri/src/lib.rs").read_text().splitlines()
        modules = []
        for number, line in enumerate(lib):
            found = re.match(r"(?:pub )?mod (\w+);", line)
            if not found:
                continue
            attributes = []
            for previous in reversed(lib[:number]):
                if not previous.startswith("#["):
                    break
                attributes.append(previous)
            if any('not(target_os = "android")' in attribute for attribute in attributes):
                continue
            modules.append(found.group(1))
        self.assertIn("android", modules)
        for name in modules:
            self.assertTrue(ci.android("changed", {f"{ci.DESKTOP}src-tauri/src/{name}.rs"}), name)

    def test_every_android_pattern_matches_a_file(self):
        files = ci.git("ls-files", "-z").split("\0")[:-1]
        for pattern in ci.ANDROID:
            self.assertTrue(any(ci.glob(pattern).fullmatch(path) for path in files), pattern)


class ScreenShardTests(unittest.TestCase):
    def test_full_suite_and_full_selection_use_four_runners(self):
        for mode, paths in (("full", None), ("changed", {ci.SPEC_MAP})):
            specs = ci.screen_selection(mode, paths)
            self.assertEqual(specs, "full")
            self.assertEqual(ci.screen_shards(specs), [1, 2, 3, 4])
            ci.check_screens(specs, "success", {f"shard{i}": "success" for i in range(1, 5)})

    def test_selected_specs_stay_together(self):
        paths = {ci.DESKTOP + spec for spec in ("e2e/search.spec.ts", "e2e/edit-menu.spec.ts")}
        specs = ci.screen_selection("changed", paths)
        self.assertEqual(specs, "e2e/edit-menu.spec.ts e2e/search.spec.ts")
        self.assertEqual(ci.screen_shards(specs), [1])
        ci.check_screens(specs, "success", {"shard1": "success"})

    def test_no_specs_skip_the_matrix(self):
        for mode in ("changed", "native", "metadata", "version", "verified", "docs"):
            specs = ci.screen_selection(mode, {".github/workflows/ci.yml"})
            self.assertEqual(specs, "", mode)
            self.assertEqual(ci.screen_shards(specs), [])
            ci.check_screens(specs, "skipped", {})

    def test_failed_cancelled_or_skipped_matrix_cannot_pass(self):
        for specs in ("full", "e2e/search.spec.ts"):
            outputs = {f"shard{i}": "success" for i in ci.screen_shards(specs)}
            for result in ("failure", "cancelled", "skipped"):
                with self.subTest(specs=specs, result=result), self.assertRaises(ValueError):
                    ci.check_screens(specs, result, outputs)

    def test_success_requires_every_expected_runner(self):
        for specs in ("full", "e2e/search.spec.ts"):
            for index in ci.screen_shards(specs):
                outputs = {f"shard{i}": "success" for i in ci.screen_shards(specs) if i != index}
                with self.subTest(specs=specs, missing=index), self.assertRaises(ValueError):
                    ci.check_screens(specs, "success", outputs)
                for result in ("failure", "cancelled", "skipped"):
                    outputs[f"shard{index}"] = result
                    with self.subTest(specs=specs, index=index, result=result), self.assertRaises(ValueError):
                        ci.check_screens(specs, "success", outputs)


class ScreenSpecTests(unittest.TestCase):
    """The map of the browser specs stays complete and alive."""

    @classmethod
    def setUpClass(cls):
        cls.map = json.loads(ci.Path(ci.SPEC_MAP).read_text())
        cls.files = ci.desktop_files()
        cls.specs = {path for path in cls.files if ci.SPEC.fullmatch(path)}
        cls.globs = (cls.map["full"] + cls.map["noBrowser"] + cls.map["fullOnly"] +
                     [g for entry in cls.map["entries"] for g in entry["sources"] + entry["specs"]])

    def select(self, *paths):
        return ci.screen_specs({ci.DESKTOP + path for path in paths}, self.map, self.files)

    def test_every_spec_belongs_to_an_entry_or_runs_only_in_the_full_suite(self):
        for spec in sorted(self.specs):
            self.assertTrue(ci.matches(spec, self.map["fullOnly"]) or any(
                ci.matches(spec, entry["specs"]) for entry in self.map["entries"]), spec)

    def test_every_glob_matches_a_file(self):
        for pattern in self.globs:
            self.assertTrue(any(ci.glob(pattern).fullmatch(path) for path in self.files), pattern)

    def test_the_full_suite_and_the_files_with_no_spec_share_no_file_with_an_entry(self):
        for path in sorted(self.files):
            if ci.matches(path, self.map["full"] + self.map["noBrowser"]):
                self.assertFalse(any(ci.matches(path, entry["sources"])
                                     for entry in self.map["entries"]), path)

    def test_the_full_suite_and_the_files_with_no_spec_share_no_file(self):
        # screen_specs reads `noBrowser` first, so a file in both runs no spec.
        for path in sorted(self.files):
            self.assertFalse(ci.matches(path, self.map["full"]) and
                             ci.matches(path, self.map["noBrowser"]), path)

    def test_no_spec_path_has_white_space(self):
        # ci.yml passes the list of specs to Playwright as separate words.
        for spec in sorted(self.specs):
            self.assertIsNone(re.search(r"\s", spec), spec)

    def test_spec_imports_reach_only_full_helpers_or_mapped_fixtures(self):
        # Playwright selects the specs that import a changed file. The map
        # covers that graph when a spec imports only packages, the helpers of
        # `full`, and fixtures of an entry that lists the spec.
        # Static imports and re-exports, side-effect imports and dynamic
        # imports, with either quote; `@/` is the alias of `src/`.
        imports = re.compile(r"""(?:\bfrom|\bimport)\s*\(?\s*(['"])([^'"]+)\1""")
        for spec in sorted(self.specs):
            text = ci.Path(ci.DESKTOP + spec).read_text()
            for _, target in imports.findall(text):
                if target.startswith("@/"):
                    path = "src/" + target[2:]
                elif target.startswith("."):
                    path = posixpath.normpath(posixpath.join("e2e", target))
                else:
                    continue
                path = path.removesuffix(".js")
                path = next((path + end for end in ("", ".ts", ".tsx", "/index.ts", "/index.tsx")
                             if path + end in self.files), path)
                self.assertIn(path, self.files, f"{spec} imports {target}")
                self.assertTrue(ci.matches(path, self.map["full"]) or any(
                    ci.matches(path, entry["sources"]) and ci.matches(spec, entry["specs"])
                    for entry in self.map["entries"]), f"{spec} imports {path}")

    def test_the_import_guard_reads_each_form_of_import(self):
        imports = re.compile(r"""(?:\bfrom|\bimport)\s*\(?\s*(['"])([^'"]+)\1""")
        text = """import { a } from './a.js'
import type { B } from "../fixtures/b.js"
import './side.js'
export * from '@/shared/lib'
const c = await import("./c.js")
"""
        self.assertEqual([target for _, target in imports.findall(text)],
                         ["./a.js", "../fixtures/b.js", "./side.js", "@/shared/lib", "./c.js"])

    def test_the_change_of_pull_request_295_runs_the_hangul_spec(self):
        selected = self.select(
            "src/pages/workbench/model/terminal-keys.ts",
            "src/pages/workbench/ui/terminal/terminal-bindings.ts",
            "tests/keyboard-layouts.test.ts", "tests/terminal-keys.test.ts",
            "e2e/terminal-control-keys.spec.ts")
        self.assertIn("e2e/terminal-hangul.spec.ts", selected)
        self.assertIn("e2e/terminal-control-keys.spec.ts", selected)
        self.assertNotIn("e2e/screens.spec.ts", selected)

    def test_unmatched_and_shared_files_select_the_full_suite(self):
        for path in ("src/pages/workbench/model/new-model.ts", "src/new-root.ts",
                     "stories/screens/new.stories.tsx", "fixtures/new.ts", "e2e/new-helper.ts",
                     "src/shared/lib/utils.ts", "src/app/styles/tokens.css", "vite.config.ts",
                     "e2e/spec-map.json",
                     # The shell that each tab kind and view goes through.
                     "src/pages/workbench/ui/editor-area/tabs.ts",
                     "src/pages/workbench/ui/status-bar/status-bar.tsx",
                     "src/pages/workbench/model/settings.ts"):
            self.assertEqual(self.select(path), "full", path)

    def test_changed_specs_run_and_files_with_no_spec_select_nothing(self):
        self.assertEqual(self.select("e2e/screens.spec.ts"), ["e2e/screens.spec.ts"])
        self.assertEqual(self.select("e2e/removed.spec.ts"), [])
        self.assertEqual(self.select("tests/terminal-keys.test.ts", "src-tauri/src/lib.rs"), [])
        self.assertEqual(ci.screen_specs({"crates/vvorkflow-engine/src/lib.rs", "README.md"},
                                         self.map, self.files), [])
        self.assertEqual(self.select("src/pages/workbench/ui/search/search-view.tsx"),
                         ["e2e/edit-menu.spec.ts", "e2e/preview-tabs.spec.ts", "e2e/search.spec.ts"])

    def test_globs(self):
        self.assertTrue(ci.glob("src/**").fullmatch("src/a/b.ts"))
        self.assertTrue(ci.glob("src/**/b.ts").fullmatch("src/b.ts"))
        self.assertTrue(ci.glob("e2e/terminal*.spec.ts").fullmatch("e2e/terminal-paste.spec.ts"))
        self.assertFalse(ci.glob("e2e/*.ts").fullmatch("e2e/a/b.ts"))
        self.assertFalse(ci.glob("index.html").fullmatch("indexXhtml"))

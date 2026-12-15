import json
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

import ci_plan as ci


class SelectTests(unittest.TestCase):
    def test_metadata_edit_and_base_change_are_distinct(self):
        event = {"action": "edited", "changes": {"title": {}}}
        self.assertEqual(ci.plan(event, True, ""), "metadata")
        event.update(changes={"base": {}}, pull_request={"base": {"sha": "0" * 40}})
        self.assertEqual(ci.plan(event, True, ""), "full")

    @patch("ci_plan.git", return_value='{"version":"1.1.2"}')
    @patch("ci_plan.Path.read_text", return_value='{"version":"1.1.10"}')
    def test_mail_changes_invalidate_the_affected_agent_caches(self, read, git):
        root = "plugins/vvorkflow-mail/"
        ci.mail_versions({root + "skills/vvorkflow-mail/SKILL.md"}, "before")
        self.assertEqual(git.call_count, 3)
        git.reset_mock()
        ci.mail_versions({root + "monitors/monitors.json", "README.md"}, "before")
        git.assert_called_once_with("show", "before:" + root + ".claude-plugin/plugin.json")
        for version in ("1.1.2", "1.0.9", "1.1.03"):
            read.return_value = json.dumps({"version": version})
            with self.assertRaisesRegex(ValueError, "codex"):
                ci.mail_versions({root + ".codex-plugin/plugin.json"}, "before")
        with self.assertRaisesRegex(ValueError, "antigravity"):
            ci.mail_versions({root + "hooks.json"}, "before")

    def test_select_by_scope(self):
        engine = {"crates/vvorkflow-engine/src/session.rs"}
        self.assertEqual(ci.select(engine, "", True), "native")
        self.assertEqual(ci.select(engine, "", False), "full")
        self.assertEqual(ci.select({"docs/architecture.md"}, "", True), "docs")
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

    @patch.dict("os.environ", GITHUB_REPOSITORY="repo")
    @patch("ci_plan.verified", side_effect=[False, True])
    @patch("ci_plan.git")
    def test_release_can_reuse_feature_tests_through_a_develop_merge(self, git, verified):
        git.side_effect = ["app.tsx\0", "main develop", "tree", "base feature", "tree"]
        self.assertEqual(ci.plan({"before": "main"}, False, "tree"), "verified")
        verified.assert_called_with("feature", "tree", "repo")
        git.side_effect = ["app.tsx\0", "main develop", "old"]
        self.assertEqual(ci.plan({"before": "main"}, False, "tree"), "full")

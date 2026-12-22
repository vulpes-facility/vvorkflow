"""Select CI jobs for the checked-out merge result, independent of the PR title."""

import json
import os
import re
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

APP = "apps/desktop/src-tauri/tauri.conf.json"
MANIFEST = ".release-please-manifest.json"
CHANGELOG = "CHANGELOG.md"
VERSION_FILES = {APP, MANIFEST, CHANGELOG}
# The branch of the release pull request of release-please.
RELEASE_PLEASE = "release-please--branches--main--components--vvorkflow"
JOBS = {"plan", "checks", "video", "app", "app-windows", "app-macos",
        "crates (macos-15)", "crates (windows-2025)", "screens"}


def git(*args):
    return subprocess.check_output(["git", *args], text=True)


def newer_version(current, previous):
    return (re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)", current)
            and tuple(map(int, current.split("."))) > tuple(map(int, previous.split("."))))


def mail_versions(paths, base):
    """Plugin caches use the agent manifest version even for shared skill changes."""
    legacy = "plugins/vvorkflow-mail"
    if any(p.startswith(legacy + "/") for p in paths):
        if git("rev-parse", "HEAD:" + legacy).strip() != "f99d3a1b3b264ecbac9aa1066e5f04444d11afee":
            raise ValueError("Keep the legacy marketplace directory at its v0.15.0 tree")
    root = "crates/vvorkflow-server/mail/"
    owners = {"codex.json": "codex", "claude.json": "claude",
              "antigravity.json": "antigravity", "hooks.json": "antigravity",
              "monitors.json": "claude"}
    affected = set()
    for path in paths:
        if path.startswith(root):
            owner = owners.get(path[len(root):].split("/")[0])
            affected.update([owner] if owner else owners.values())
    for agent in sorted(affected):
        manifest = f"{root}{agent}.json"
        try:
            previous = json.loads(git("show", f"{base}:{manifest}"))["version"]
        except subprocess.CalledProcessError:
            previous = json.loads(git("show", f"{base}:{legacy}/.{agent}-plugin/plugin.json"))["version"]
        current = json.loads(Path(manifest).read_text())["version"]
        if not newer_version(current, previous):
            raise ValueError(f"Increase the {agent} mail plugin version in {manifest} from {previous}")


def version_only(base):
    previous = json.loads(git("show", f"{base}:{APP}"))
    current = json.loads(Path(APP).read_text())
    old = previous.pop("version")
    version = current.pop("version")
    if current != previous:
        return False
    manifest = json.loads(Path(MANIFEST).read_text())
    heading = next((line for line in Path(CHANGELOG).read_text().splitlines()
                    if line.startswith("## ")), "")
    if not (newer_version(version, old)
            and manifest == {".": version}
            and heading.startswith(f"## [{version}](")):
        raise ValueError("Check the app version, release manifest and first changelog heading")
    return True


def api(path):
    return json.loads(subprocess.check_output(
        ["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/{path}"],
        timeout=15,
    ))


def verified(head, tree, repo):
    # Only a successful full run can be reused. A skipped run cannot vouch for
    # another skip. Test the merge tree, since the base can move after review.
    try:
        runs = api(f"workflows/ci.yml/runs?head_sha={head}&status=success&per_page=10")
        for run in runs["workflow_runs"]:
            if run["head_repository"]["full_name"] != repo:
                continue
            protected = run["event"] == "push" and run["head_branch"] in ("develop", "main")
            if not protected and run["event"] != "pull_request":
                continue
            if datetime.fromisoformat(run["created_at"].replace("Z", "+00:00")) < (
                datetime.now(timezone.utc) - timedelta(days=1)
            ):
                continue
            jobs = api(f"runs/{run['id']}/jobs")["jobs"]
            passed = {job["name"] for job in jobs if job["conclusion"] == "success"}
            if JOBS <= passed and any(
                step["name"] == f"Test tree {tree}" and step["conclusion"] == "success"
                for job in jobs if job["name"] == "plan" for step in job["steps"]
            ):
                print(f"Full CI passed for this tree in run {run['id']}")
                return True
    except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError):
        print("CI evidence unavailable. Run the checks.")
    return False


def select(paths, base, is_pr):
    if not paths:
        return "full"
    if paths == VERSION_FILES and version_only(base):
        return "version"
    if all(p in ("README.md", "AGENTS.md", "CLAUDE.md") or
           (p.startswith("docs/") and p.endswith(".md")) for p in paths):
        return "docs"
    if is_pr and all(p.startswith(("crates/vvorkflow-engine/", "crates/vvorkflow-server/",
                                   "apps/desktop/src-tauri/src/", "apps/desktop/e2e-app/"))
                     or p == "Cargo.lock" for p in paths):
        return "native"
    return "full"


def plan(event, is_pr, tree):
    if is_pr and event.get("action") == "edited" and "base" not in event.get("changes", {}):
        return "metadata"
    target = (event["pull_request"]["base"]["ref"] if is_pr
              else event.get("ref", "").removeprefix("refs/heads/"))
    base = event["pull_request"]["base"]["sha"] if is_pr else event["before"]
    if not base.strip("0"):
        # The first push of develop has no base to select the browser tests
        # from, so it runs every other job of the changed mode.
        return "native" if target == "develop" else "full"
    paths = set(git("diff", "--name-only", "--no-renames", "-z", base, "HEAD").split("\0")[:-1])
    mail_versions(paths, base)
    if is_pr and target == "main":
        # A release or a hotfix is the verification on all systems: it runs
        # the full suite and never reuses another run. Only the pull request
        # of release-please can change only the version.
        release_please = event["pull_request"].get("head", {}).get("ref") == RELEASE_PLEASE
        return ("version" if release_please and paths == VERSION_FILES and version_only(base)
                else "full")
    mode = select(paths, base, is_pr)
    if target == "develop":
        # The integration branch never runs the full suite. The browser tests
        # run only for the tests that the change touches.
        return "changed" if mode == "full" else mode
    if mode != "full":
        return mode

    # A release can point to a develop merge which reused the feature PR.
    # Look up the original tests, never a chain of successful skips.
    commit = "HEAD"
    for _ in range(2):
        parents = git("show", "-s", "--format=%P", commit).split()
        if len(parents) != 2:
            break
        commit = parents[1]
        if git("rev-parse", f"{commit}^{{tree}}").strip() != tree:
            break
        if verified(commit, tree, os.environ["GITHUB_REPOSITORY"]):
            return "verified"
    return "full"


if __name__ == "__main__":
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    tree = git("rev-parse", "HEAD^{tree}").strip()
    mode = plan(event, os.environ["GITHUB_EVENT_NAME"] == "pull_request", tree)
    print(f"CI plan: {mode} for tree {tree}")
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print(f"mode={mode}\ntree={tree}", file=output)

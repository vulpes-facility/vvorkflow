"""Select CI jobs for the checked-out merge result, independent of the PR title."""

import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

APP = "apps/desktop/src-tauri/tauri.conf.json"
MANIFEST = ".release-please-manifest.json"
CHANGELOG = "CHANGELOG.md"
VERSION_FILES = {APP, MANIFEST, CHANGELOG}
DOC_IMAGES = (".png", ".jpg", ".jpeg", ".webp", ".svg")
# The branch of the release pull request of release-please.
RELEASE_PLEASE = "release-please--branches--main--components--vvorkflow"
JOBS = {"plan", "checks", "notices", "video", "app", "app-windows", "app-macos",
        "engine (ubuntu-24.04)", "engine (ubuntu-24.04-arm)",
        "crates (macos-15)", "crates (windows-2025)", "screens", "android"}
DESKTOP = "apps/desktop/"
# The browser specs that a change of a source reaches (docs/conventions/git.md).
SPEC_MAP = DESKTOP + "e2e/spec-map.json"
SPEC = re.compile(r"e2e/[^/]+\.spec\.ts")
# The files that the Android app and its emulator check read: the web entry
# and the code that it imports, the TypeScript configurations, the Rust files
# of its app core and its icons, the Gradle project, the crates of the app
# core and of the PC engine, the third-party notices that the APK carries
# with the license of the repository,
# the workspace manifests, the locks, and CI itself
# with the setup of the Android toolchain (docs/conventions/git.md).
ANDROID = [
    *(DESKTOP + path for path in (
        "index.html", "vite.config.ts", "package.json", "tsconfig*.json",
        "src/app/android.tsx", "src/app/styles/**", "src/pages/android/**", "src/shared/**",
        "src-tauri/build.rs", "src-tauri/Cargo.toml", "src-tauri/tauri.conf.json",
        "src-tauri/tauri.android.conf.json", "src-tauri/capabilities/android.json",
        "src-tauri/icons/**", "src-tauri/src/links.rs", "src-tauri/src/remote_copies/**",
        "src-tauri/src/android/**", "src-tauri/src/pc_transfers.rs",
        *(f"src-tauri/src/{name}.rs"
          for name in ("lib", "android", "pc", "pc_pins", "pc_requests", "drafts", "stream",
                       "remote_copies", "release_page", "release_check", "notices",
                       "blocking", "worker_policy")),
        "src-tauri/block-worker.csp", "scripts/worker-policy.ts",
        "src-tauri/gen/android/**", "e2e-app/android.test.ts", "e2e-app/webdriver.ts",
    )),
    "crates/vvorkflow-engine/**", "crates/vvorkflow-protocol/**", "crates/vvorkflow-server/**",
    "third-party/**", "LICENSE", "Cargo.toml", "package.json", "pnpm-workspace.yaml",
    "pnpm-lock.yaml", "Cargo.lock", "rust-toolchain.toml",
    ".github/workflows/ci.yml", ".github/actions/android/**", ".github/scripts/ci_plan.py",
]

# The unit template and the embedded plugin are in the server crate, and the
# license of each package carries the notices of `third-party/` and `LICENSE`.
ENGINE = [
    "apps/desktop/src-tauri/tauri.bundle.json",
    "crates/**", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "third-party/**", "LICENSE",
    ".github/actions/engine/**", ".github/workflows/ci.yml",
    *(f".github/scripts/{name}" for name in (
        "ci_plan.py", "engine_packages.py", "test_engine_packages.py",
        "check-engine.sh", "sign-engine.sh")),
]


def git(*args):
    return subprocess.check_output(["git", *args], text=True)


def newer_version(current, previous):
    return (re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)", current)
            and tuple(map(int, current.split("."))) > tuple(map(int, previous.split("."))))


def mail_versions(paths, base):
    """Plugin caches use the agent manifest version even for shared skill changes."""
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
        previous = json.loads(git("show", f"{base}:{manifest}"))["version"]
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


def glob(pattern):
    """A regular expression for a path glob: `*` within a folder, `**` across folders."""
    parts = re.split(r"(\*\*/|\*\*|\*)", pattern)
    wildcards = {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*"}
    return re.compile("".join(wildcards.get(part, re.escape(part)) for part in parts))


def matches(path, patterns):
    return any(glob(pattern).fullmatch(path) for pattern in patterns)


def desktop_files():
    return {path[len(DESKTOP):] for path in git("ls-files", "-z", DESKTOP).split("\0")[:-1]}


def screen_specs(paths, spec_map=None, files=None):
    """The browser specs of a change on develop: "full", or the sorted specs,
    relative to apps/desktop, of the changed specs and of each entry of the
    map whose sources match a changed file. Playwright follows the imports of
    the specs, which reach only the helpers in `full` and the fixtures of the
    map, so the map covers its `--only-changed` too."""
    spec_map = spec_map or json.loads(Path(SPEC_MAP).read_text())
    files = desktop_files() if files is None else files
    specs = {path for path in files if SPEC.fullmatch(path)}
    selected = set()
    for path in sorted(paths):
        if not path.startswith(DESKTOP):
            continue
        path = path[len(DESKTOP):]
        if SPEC.fullmatch(path):
            selected.update({path} & specs)
            continue
        if matches(path, spec_map["noBrowser"]):
            continue
        entries = [entry for entry in spec_map["entries"] if matches(path, entry["sources"])]
        if not entries or matches(path, spec_map["full"]):
            return "full"
        for entry in entries:
            selected.update(spec for spec in specs if matches(spec, entry["specs"]))
    return sorted(selected)


def screen_selection(mode, paths):
    if mode == "full":
        return "full"
    if mode != "changed":
        return ""
    specs = screen_specs(paths)
    return specs if specs == "full" else " ".join(specs)


def screen_shards(specs):
    """Only full browser selections justify four runner setups."""
    if not specs:
        return []
    return [1, 2, 3, 4] if specs == "full" else [1]


def check_screens(specs, result, outputs):
    """Require the matrix result and a distinct success from each expected runner."""
    expected = {f"shard{i}": "success" for i in screen_shards(specs)}
    if result != ("success" if expected else "skipped") or outputs != expected:
        raise ValueError(f"Expected {expected}, got {result} with {outputs}")


def engine(mode, paths):
    """Run both native Linux targets for a full suite or a change to their inputs."""
    return mode == "full" or (mode in ("changed", "native") and
                              (paths is None or any(matches(path, ENGINE) for path in paths)))


def android(mode, paths):
    """Whether the Android job runs: in the full suite, and for a change of
    code that reaches the Android app. Without a base, `paths` is None and
    the job runs as the other jobs of the mode do."""
    if mode == "full":
        return True
    if mode not in ("changed", "native"):
        return False
    return paths is None or any(matches(path, ANDROID) for path in paths)


def changed(base):
    return set(git("diff", "--name-only", "--no-renames", "-z", base, "HEAD").split("\0")[:-1])


def base_of(event, is_pr):
    return event["pull_request"]["base"]["sha"] if is_pr else event["before"]


def select(paths, base, is_pr):
    if not paths:
        return "full"
    if paths == VERSION_FILES and version_only(base):
        return "version"
    if all(p in ("README.md", "AGENTS.md", "CLAUDE.md") or
           (p.startswith("docs/") and p.endswith(".md")) or
           (p.startswith("docs/images/") and p.endswith(DOC_IMAGES)) for p in paths):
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
    base = base_of(event, is_pr)
    if not base.strip("0"):
        # The first push of develop has no base to select the browser tests
        # from, so it runs every other job of the changed mode.
        return "native" if target == "develop" else "full"
    paths = changed(base)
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
        # run only for the specs that the change reaches (`screen_specs`).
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


def write_plan():
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    tree = git("rev-parse", "HEAD^{tree}").strip()
    is_pr = os.environ["GITHUB_EVENT_NAME"] == "pull_request"
    mode = plan(event, is_pr, tree)
    base = base_of(event, is_pr)
    paths = changed(base) if mode in ("changed", "native") and base.strip("0") else None
    specs = screen_selection(mode, paths)
    phone = "true" if android(mode, paths) else "false"
    packages = "true" if engine(mode, paths) else "false"
    print(f"CI plan: {mode} for tree {tree}, browser specs: {specs or 'none'}, Android: {phone}, engine: {packages}")
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print(f"shards={json.dumps(screen_shards(specs))}", file=output)
        print(f"mode={mode}\ntree={tree}\nspecs={specs}\nandroid={phone}\nengine={packages}", file=output)


if __name__ == "__main__":
    if sys.argv[1:] == ["--check-screens"]:
        check_screens(os.environ["SPECS"], os.environ["RESULT"], json.loads(os.environ["SHARDS"]))
    else:
        write_plan()

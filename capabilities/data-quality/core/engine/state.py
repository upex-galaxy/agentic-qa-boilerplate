import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from core.fixtures import BaselineStore

EXPECTED_SCHEMA = "dq-state/1"


def carry_forward(snapshot: dict, previous: dict | None) -> dict:
    if not previous:
        return snapshot
    merged = json.loads(json.dumps(snapshot))
    for name, suite in merged["suites"].items():
        if suite["verdict"] == "ERROR" and name in previous.get("suites", {}):
            kept = json.loads(json.dumps(previous["suites"][name]))
            kept["carriedFrom"] = previous["suites"][name].get("carriedFrom") or previous.get("endedAt")
            merged["suites"][name] = kept
    return merged


def read_state(path: Path) -> tuple[dict | None, str]:
    target = Path(path)
    if not target.exists():
        return None, "missing"
    try:
        data = json.loads(target.read_text())
    except (OSError, json.JSONDecodeError):
        return None, "unreadable"
    if not isinstance(data, dict) or data.get("schema") != EXPECTED_SCHEMA or not isinstance(data.get("suites"), dict):
        return None, "unreadable"
    return data, "ok"


def write_state(run_dir: Path, store: BaselineStore) -> Path | None:
    snapshot, status = read_state(Path(run_dir) / "snapshot.json")
    if snapshot is None:
        raise ValueError(f"no readable snapshot.json in {run_dir} ({status})")
    if snapshot["fixedReferenceDate"]:
        return None
    previous, _ = read_state(store.path(snapshot["env"], snapshot["scope"]))
    return store.write(snapshot["env"], snapshot["scope"], carry_forward(snapshot, previous))


def _git(args: list[str], cwd: Path, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=check)


def push_state(run_dir: Path, remote_url: str, branch: str, state_dir: str, allow_local: bool = False) -> str:
    if os.environ.get("GITHUB_ACTIONS") != "true" and not allow_local:
        raise PermissionError("state push runs in CI only; pass --allow-local to test it against a scratch remote")
    scratch = Path(tempfile.mkdtemp(prefix="dq-state-"))
    try:
        listed = subprocess.run(["git", "ls-remote", "--heads", remote_url, branch], capture_output=True, text=True, check=True)
        if listed.stdout.strip():
            _git(["clone", "--quiet", "--branch", branch, "--single-branch", remote_url, str(scratch / "repo")], scratch)
        else:
            (scratch / "repo").mkdir()
            _git(["init", "--quiet", "--initial-branch", branch], scratch / "repo")
            _git(["remote", "add", "origin", remote_url], scratch / "repo")
        repo = scratch / "repo"
        store = BaselineStore(repo / state_dir)
        written = write_state(run_dir, store)
        if written is None:
            return "not recorded: the run used a fixed reference date"
        _git(["add", str(written.relative_to(repo))], repo)
        if not _git(["status", "--porcelain"], repo).stdout.strip():
            return "unchanged"
        message = f"chore(dq-state): record {written.name}\n\nWorktree: ci\nSession: dq-state"
        _git(
            ["-c", "user.name=dq-state", "-c", "user.email=dq-state@users.noreply.github.com", "commit", "--quiet", "-m", message],
            repo,
        )
        _git(["push", "--quiet", "origin", f"HEAD:refs/heads/{branch}"], repo)
        return f"recorded {written.name}"
    finally:
        shutil.rmtree(scratch, ignore_errors=True)

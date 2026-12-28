#!/usr/bin/env python3
"""Run pytest with the given arguments and record every case as a CI result document.

The document has the fields that scripts/ci-results/vitest-reporter.ts writes. DSH_CI_RESULTS_DIR
selects the directory as scripts/ci-results/results.mjs describes. Recording errors warn and never change the exit code.
"""
from __future__ import annotations

import json
import os
import secrets
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def results_directory(env: dict) -> Path | None:
    """Resolve DSH_CI_RESULTS_DIR; in GitHub Actions it must stay inside RUNNER_TEMP."""
    raw = env.pop("DSH_CI_RESULTS_DIR", "")
    if not raw:
        return None
    base = Path(env.get("RUNNER_TEMP") or tempfile.gettempdir())
    if env.get("GITHUB_ACTIONS") != "true":
        return base / raw
    try:
        root = base.resolve(strict=False)
        resolved = (base / raw).resolve(strict=False)
    except (OSError, RuntimeError):
        root = resolved = None
    if root is not None and resolved is not None and (resolved == root or root in resolved.parents):
        return resolved
    print("ci-results: DSH_CI_RESULTS_DIR must resolve inside RUNNER_TEMP in CI; results are disabled.", file=sys.stderr)
    return None


class CiResults:
    """Pytest plugin that owns one document."""

    def __init__(self, directory: Path) -> None:
        self.file = directory / f"pytest-{os.getpid()}-{secrets.token_hex(4)}.json"
        self.head = {"kind": "pytest", "startedAt": now()}
        self.tests: dict[str, dict] = {}
        self.write({"outcome": "started"})

    def write(self, body: dict) -> None:
        temporary = self.file.with_suffix(".tmp")
        try:
            self.file.parent.mkdir(parents=True, exist_ok=True)
            temporary.write_text(json.dumps({**self.head, "updatedAt": now(), **body}), encoding="utf-8")
            temporary.replace(self.file)
        except OSError as error:
            print(f"ci-results: a pytest document was not written ({type(error).__name__})", file=sys.stderr)

    def pytest_configure(self, config) -> None:
        self.rootdir = config.rootpath

    def pytest_collectreport(self, report) -> None:
        if report.failed:
            self.pytest_runtest_logreport(report)

    def pytest_runtest_logreport(self, report) -> None:
        # Pytest turns an exception in a plugin hook into an internal error, which would change the exit code.
        try:
            self.record(report)
        except Exception as error:
            print(f"ci-results: a pytest case was not recorded ({type(error).__name__})", file=sys.stderr)

    def record(self, report) -> None:
        file, line, _ = report.location
        path = (self.rootdir / file).resolve()
        test = self.tests.setdefault(report.nodeid, {
            "file": path.relative_to(ROOT).as_posix() if path.is_relative_to(ROOT) else None,
            "name": report.nodeid.split("::", 1)[1] if "::" in report.nodeid else "(file)",
            "line": None if line is None else line + 1,
            "column": None,
            "status": "passed",
            "durationMs": 0,
            "retryCount": None,
        })
        test["durationMs"] += report.duration * 1000 if hasattr(report, "duration") else 0
        if report.failed:
            test["status"] = "failed"
        elif report.skipped and test["status"] == "passed" and type(report).__name__ != "SubtestReport":
            test["status"] = "skipped"

    def pytest_sessionfinish(self, exitstatus) -> None:
        outcome = "passed" if exitstatus == 0 else "failed"
        self.write({"outcome": outcome, "exitCode": int(exitstatus), "tests": list(self.tests.values())})


if __name__ == "__main__":
    # Tests start child processes; those must not add documents to this run's results.
    directory = results_directory(os.environ)
    sys.exit(pytest.main(sys.argv[1:], plugins=[CiResults(directory)] if directory else []))

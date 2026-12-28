"""Tests for scripts/ci-results/run-pytest.py; the Python suite of ci-python.yml collects this file."""
import json
import os
import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "run-pytest.py"

CASES = '''
import os
import unittest
import pytest

@pytest.mark.parametrize("command", ["/model", "/compact"])
def test_parameter(command): pass
def test_fails(): assert False
@pytest.mark.skip
def test_skipped(): pass
@pytest.mark.xfail
def test_expected_failure(): assert False
@pytest.fixture
def broken(): raise RuntimeError
def test_setup_error(broken): pass
def test_children_do_not_record(): assert "DSH_CI_RESULTS_DIR" not in os.environ
class Unit(unittest.TestCase):
    def test_unit(self): pass
'''


def run(directory: Path, source: str, results: Path, env: dict | None = None) -> "subprocess.CompletedProcess[str]":
    (directory / "cases.py").write_text(source, encoding="utf-8")
    return subprocess.run(
        [sys.executable, str(SCRIPT), "-p", "no:cacheprovider", "--rootdir", str(directory), "cases.py"],
        cwd=directory, env={**os.environ, "RUNNER_TEMP": str(directory), "DSH_CI_RESULTS_DIR": str(results), **(env or {})},
        capture_output=True, text=True, timeout=60, check=False,
    )


def read(results: Path) -> dict:
    [file] = results.iterdir()
    return json.loads(file.read_text(encoding="utf-8"))


def test_records_every_case(tmp_path: Path) -> None:
    results = tmp_path / "results"
    assert run(tmp_path, CASES, results).returncode == 1
    document = read(results)
    assert (document["kind"], document["outcome"], document["exitCode"]) == ("pytest", "failed", 1)
    assert [(test["name"], test["line"], test["status"]) for test in document["tests"]] == [
        ("test_parameter[/model]", 6, "passed"),
        ("test_parameter[/compact]", 6, "passed"),
        ("test_fails", 8, "failed"),
        ("test_skipped", 9, "skipped"),
        ("test_expected_failure", 11, "skipped"),
        ("test_setup_error", 15, "failed"),
        ("test_children_do_not_record", 16, "passed"),
        ("Unit::test_unit", 18, "passed"),
    ]


def test_records_a_file_that_cannot_load(tmp_path: Path) -> None:
    results = tmp_path / "results"
    assert run(tmp_path, "raise RuntimeError", results).returncode == 2
    assert [(test["name"], test["status"]) for test in read(results)["tests"]] == [("(file)", "failed")]


def test_keeps_the_exit_code_when_the_document_cannot_be_written(tmp_path: Path) -> None:
    (tmp_path / "file").write_text("", encoding="utf-8")
    completed = run(tmp_path, "def test_passes(): pass", tmp_path / "file" / "results")
    assert completed.returncode == 0
    assert "ci-results: a pytest document was not written" in completed.stderr


def test_in_github_actions_results_must_resolve_inside_runner_temp(tmp_path: Path) -> None:
    outside = tmp_path.parent / (tmp_path.name + "-outside")
    completed = run(tmp_path, "def test_passes(): pass", outside, {"GITHUB_ACTIONS": "true"})
    assert completed.returncode == 0
    assert not outside.exists()
    assert "DSH_CI_RESULTS_DIR must resolve inside RUNNER_TEMP" in completed.stderr

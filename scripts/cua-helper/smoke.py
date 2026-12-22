"""Query a distributed helper without requesting system permissions or inspecting applications."""
import hashlib
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time


def report_output(stdout, stderr):
    """Render captured bytes for diagnostics without changing protocol input."""
    for label, output in [("stdout", stdout), ("stderr", stderr)]:
        if output:
            text = output.decode("utf-8", errors="replace") if isinstance(output, bytes) else output
            print(f"CUA smoke command {label}:\n{text}", file=sys.stderr, flush=True)


def run_checked(command, timeout):
    """Return captured bytes and preserve native diagnostics on failure or timeout."""
    try:
        return subprocess.run(command, check=True, capture_output=True, timeout=timeout)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        report_output(error.stdout, error.stderr)
        raise


def parse_startup_reply(result):
    """Retain both output streams when a successful command returns an unreadable reply."""
    try:
        return json.loads(result.stdout.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        report_output(result.stdout, result.stderr)
        raise


def wait_for_exit(pid, seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        time.sleep(0.025)
    return False


def check_permissions(values):
    """Either permission can be denied on the Mac running the smoke check."""
    for name in ("accessibility", "screenRecording"):
        assert isinstance(values[name], bool), f"Expected a boolean for {name}"


def check_session(connection, key, pid, application_name):
    """Check the native replies and require cleanup after closing the write side."""
    with connection.makefile("rb") as stream:
        hello = {"type": "hello", "protocol": 1, "runtimeKey": key, "config": {
            "maxRequestBytes": 1048576, "maxResponseBytes": 33554432, "axTimeoutMs": 3000,
            "textEventIntervalMs": 0.25, "maxClickHoldMs": 5000, "screenshotTimeoutMs": 5000,
            "timeoutMs": 30000, "graceMs": 5000, "recentActivityWindowMs": 30000,
        }}
        connection.sendall((json.dumps(hello) + "\n").encode())
        admitted = json.loads(stream.readline())
        assert admitted["type"] == "ready" and admitted["pid"] == pid, admitted

        def query(method):
            connection.sendall((json.dumps({"id": method, "method": method, "params": {}}) + "\n").encode())
            response = json.loads(stream.readline())
            assert response["id"] == method and "result" in response, response
            return response["result"]

        capabilities = query("getCapabilities")
        check_permissions(capabilities["permissions"])
        locked = capabilities["sessionLocked"]
        assert locked is None or isinstance(locked, bool), "Expected a boolean or null for sessionLocked"

        status = query("permissionStatus")
        assert status["platform"] == "darwin", status["platform"]
        assert status["launchApplication"]["name"] == application_name, status["launchApplication"]["name"]
        check_permissions(status)
        connection.shutdown(socket.SHUT_WR)
        assert stream.read() == b"", "helper did not acknowledge connection cleanup"


def main():
    executable = Path(sys.argv[1]).resolve(strict=True)
    key = hashlib.sha256(executable.read_bytes()).hexdigest()
    pid = None
    with tempfile.TemporaryDirectory(prefix="cua-smoke-", dir="/tmp") as directory:
        os.chmod(directory, 0o700)
        try:
            started = run_checked([str(executable), "--ensure-shared", "--runtime-key", key,
                                   "--runtime-directory", directory, "--startup-timeout-ms", "15000"], 25)
            ready = parse_startup_reply(started)
            assert ready["runtimeKey"] == key and ready["type"] == "ready", ready
            pid = ready["pid"]
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
                connection.settimeout(20)
                connection.connect(f"{directory}/{key}.sock")
                check_session(connection, key, pid, executable.parents[2].name)
            assert wait_for_exit(pid, 10), "helper remained alive after its final connection closed"
            pid = None
            print("CUA distribution smoke: capabilities, helper identity and cleanup passed")
        finally:
            if pid is not None:
                for action in [signal.SIGTERM, signal.SIGKILL]:
                    try:
                        os.kill(pid, action)
                    except ProcessLookupError:
                        break
                    if wait_for_exit(pid, 5):
                        break
                else:
                    raise RuntimeError("failed helper did not exit during cleanup")
            run_checked(["/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
                         "-u", str(executable.parents[2])], 10)


if __name__ == "__main__":
    main()

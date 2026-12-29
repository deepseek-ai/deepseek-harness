#!/usr/bin/env python3
"""Run the native CDP fixture with a private profile, removed after Electron exits."""

import argparse
from contextlib import contextmanager, nullcontext
from importlib.util import find_spec
import json
import os
from pathlib import Path
from shutil import which
import signal
import subprocess
import sys
import tempfile


@contextmanager
def desktop_lock():
    if os.name != "nt":
        yield
        return
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.ProcessIdToSessionId.argtypes = (wintypes.DWORD, ctypes.POINTER(wintypes.DWORD))
    kernel.ProcessIdToSessionId.restype = wintypes.BOOL
    kernel.CreateMutexW.argtypes = (ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.ReleaseMutex.argtypes = (wintypes.HANDLE,)
    kernel.ReleaseMutex.restype = wintypes.BOOL
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel.CloseHandle.restype = wintypes.BOOL
    session = wintypes.DWORD()
    if not kernel.ProcessIdToSessionId(os.getpid(), ctypes.byref(session)):
        raise ctypes.WinError(ctypes.get_last_error())
    handle = kernel.CreateMutexW(None, False, f"Local\\DSH-IAB-Focus-Acceptance-{session.value}")
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    owned = False
    try:
        result = kernel.WaitForSingleObject(handle, 0)
        if result == 0xFFFFFFFF:
            raise ctypes.WinError(ctypes.get_last_error())
        if result not in (0, 0x80):
            raise RuntimeError("Another IAB focus experiment owns this interactive desktop")
        owned = True
        yield
    finally:
        if owned:
            kernel.ReleaseMutex(handle)
        kernel.CloseHandle(handle)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("electron", type=Path)
    parser.add_argument("--output", type=Path, help="retain a new evidence directory instead of removing the profile")
    parser.add_argument("--wayland", action="store_true", help="use a private Mutter display even without a Wayland desktop")
    args = parser.parse_args()
    if args.wayland and sys.platform != "linux":
        parser.error("--wayland requires Linux")
    wayland = sys.platform == "linux" and (
        args.wayland or bool(os.environ.get("WAYLAND_DISPLAY")) or os.environ.get("XDG_SESSION_TYPE") == "wayland"
    )
    if wayland:
        missing = [name for name in ("dbus-run-session", "mutter") if not which(name)]
        if find_spec("dbus") is None:
            missing.append(f"the dbus module for {sys.executable}")
        if missing:
            parser.error("The private Wayland display requires " + " and ".join(missing))
    executable = args.electron.resolve(strict=True)
    if args.output is not None:
        args.output.mkdir(parents=True, exist_ok=False)
    profile = (tempfile.TemporaryDirectory(prefix="iab-native-") if args.output is None
               else nullcontext(str(args.output.resolve())))
    runtime = tempfile.TemporaryDirectory(prefix="iab-wayland-") if wayland else nullcontext()
    with desktop_lock(), profile as root, runtime as display_root:
        environment = dict(os.environ, IAB_NATIVE_USER_DATA=root, ELECTRON_ENABLE_LOGGING="1",
                           ELECTRON_LOG_FILE=str(Path(root) / "electron.log"))
        environment.pop("ELECTRON_RUN_AS_NODE", None)
        environment.pop("IAB_NATIVE_SWITCH_FD", None)
        command = [str(executable), "--enable-logging=file", f"--log-file={Path(root) / 'electron.log'}",
                   str(Path(__file__).with_name("native-smoke.cjs").resolve())]
        if wayland:
            for key in ("DISPLAY", "WAYLAND_DISPLAY", "WAYLAND_SOCKET", "DBUS_SESSION_BUS_ADDRESS"):
                environment.pop(key, None)
            environment.update(XDG_RUNTIME_DIR=display_root, XDG_SESSION_TYPE="wayland", GSETTINGS_BACKEND="memory")
            command = [
                "dbus-run-session", "--", "mutter", "--headless", "--wayland", "--no-x11",
                "--sm-disable", "--virtual-monitor=1600x1000", "--",
                sys.executable, str(Path(__file__).with_name("wayland-switch.py").resolve()), *command,
            ]
        with subprocess.Popen(command, env=environment, start_new_session=os.name != "nt") as process:
            try:
                result = process.wait(timeout=90)
            except BaseException:
                if process.poll() is None:
                    if os.name == "nt":
                        subprocess.run(["taskkill.exe", "/PID", str(process.pid), "/T", "/F"], check=True)
                    else:
                        os.killpg(process.pid, signal.SIGKILL)
                process.wait()
                raise
        print(f"Native fixture exit: {result}; evidence: {root}")
        if result != 0:
            raise SystemExit(result)
        records = (Path(root) / "native.jsonl").read_text(encoding="utf-8").splitlines()
        if not records or json.loads(records[-1]) != {"failures": []}:
            raise RuntimeError("Electron exited without completing the native focus assertions")


if __name__ == "__main__":
    main()

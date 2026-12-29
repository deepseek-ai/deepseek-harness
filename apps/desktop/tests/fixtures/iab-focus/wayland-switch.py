"""Keep one virtual keyboard on the fixture's private Mutter display for both window switches."""

import os
from pathlib import Path
import socket
import subprocess
import sys

import dbus


def open_keyboard():
    """Only the headless compositor that launched this driver may receive keys."""
    bus = dbus.SessionBus()
    interface = "org.gnome.Mutter.RemoteDesktop"
    owner = bus.get_name_owner(interface)
    daemon = dbus.Interface(bus.get_object("org.freedesktop.DBus", "/org/freedesktop/DBus"), "org.freedesktop.DBus")
    pid = daemon.GetConnectionUnixProcessID(owner)
    if pid != os.getppid() or b"--headless" not in Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0"):
        raise RuntimeError("Run the Wayland focus test through run-native-smoke.py with a private Mutter display")
    manager = dbus.Interface(bus.get_object(owner, "/org/gnome/Mutter/RemoteDesktop"), interface)
    session = dbus.Interface(bus.get_object(owner, manager.CreateSession()), interface + ".Session")
    session.Start()
    return session


def run(electron, *args):
    """Electron observes the focus change before requesting another Alt+Esc."""
    keyboard = open_keyboard()
    try:
        # Attach the seat before any window has focus. Attaching it later can cause a blur.
        left_shift, left_alt, escape = 42, 56, 1
        keyboard.NotifyKeyboardKeycode(left_shift, True)
        keyboard.NotifyKeyboardKeycode(left_shift, False)
        reader, writer = socket.socketpair()
        with reader, writer, subprocess.Popen(
            [electron, "--ozone-platform=wayland", *args],
            env=dict(os.environ, IAB_NATIVE_SWITCH_FD=str(writer.fileno())),
            pass_fds=(writer.fileno(),),
        ) as process:
            writer.close()
            try:
                while request := reader.recv(1):
                    if request != b"S":
                        raise RuntimeError("Unexpected window switch request")
                    keyboard.NotifyKeyboardKeycode(left_alt, True)
                    keyboard.NotifyKeyboardKeycode(escape, True)
                    keyboard.NotifyKeyboardKeycode(escape, False)
                    keyboard.NotifyKeyboardKeycode(left_alt, False)
                return process.wait()
            except BaseException:
                process.kill()
                raise
    finally:
        keyboard.Stop()


if __name__ == "__main__":
    sys.exit(run(*sys.argv[1:]))

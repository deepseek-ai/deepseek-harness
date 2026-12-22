"""Reject system-pointer input and pointer presses under a visible Dock with their cause, covered area and executable alternatives, and deliver window-directed clicks there."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import signal
import subprocess
import tempfile
import time

from native_test_support import ROOT, NativeHelper, line, run_cleanup, stop

AREA = re.compile(r'It covers the window at normalized x (\d+)-(\d+), y (\d+)-(\d+)\.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', type=Path, help='Existing native helper executable')
    args = parser.parse_args()
    if os.uname().sysname != 'Darwin':
        raise RuntimeError('This check requires macOS')
    dock = subprocess.run(['defaults', 'read', 'com.apple.dock', 'autohide'], capture_output=True, text=True)
    orientation = subprocess.run(['defaults', 'read', 'com.apple.dock', 'orientation'], capture_output=True, text=True)
    if dock.stdout.strip() not in ('', '0') or orientation.stdout.strip() not in ('', 'bottom'):
        raise RuntimeError('This check requires a Dock that stays visible at the bottom of the primary display')
    helper = NativeHelper([], args.helper)
    fixture = None
    try:
        capabilities = helper.call('getCapabilities', {})
        if capabilities['sessionLocked'] is not False or capabilities['permissions']['accessibility'] is not True:
            raise RuntimeError('An unlocked Mac with an Accessibility grant is required')
        with tempfile.TemporaryDirectory(prefix='dsh-dock-obscured-') as directory:
            root = Path(directory)
            contents = root / 'DockFixture.app/Contents'
            (contents / 'MacOS').mkdir(parents=True)
            (contents / 'Info.plist').write_bytes(plistlib.dumps({
                'CFBundleIdentifier': 'org.deepseek-harness.' + root.name,
                'CFBundleExecutable': 'fixture', 'CFBundleName': 'Dock fixture', 'CFBundlePackageType': 'APPL',
            }))
            binary = contents / 'MacOS/fixture'
            subprocess.run(['swiftc', str(ROOT / 'tests/DockObscuredFixture.swift'), '-o', str(binary)], check=True)
            state_path = root / 'state.json'
            fixture = subprocess.Popen([str(binary), str(state_path)], stdout=subprocess.PIPE, text=True)
            try:
                assert line(fixture).strip() == 'READY'

                def wait_state(predicate, message):
                    deadline = time.monotonic() + 10
                    while True:
                        state = json.loads(state_path.read_text())
                        assert state['pid'] == fixture.pid, state
                        if predicate(state):
                            return state
                        if time.monotonic() >= deadline:
                            raise AssertionError(message + ': ' + json.dumps(state))
                        time.sleep(0.025)

                owner = {'appHandle': helper.call('getApp', {'selector': str(fixture.pid)})['appHandle']}
                helper.call('activate', owner)
                state = wait_state(lambda value: value['active'] and value['dockPoint'] and value['openPointReceivesPointer'],
                                   'The fixture did not reach the foreground under the Dock')
                window = {**owner, 'windowId': state['windowId']}
                helper.call('getState', {**window, 'maxElements': 50, 'maxDepth': 10})
                (x, y), (open_x, open_y) = state['dockPoint'], state['openPoint']
                width, height = state['size']
                covered = {**window, 'x': x, 'y': y, 'useSystemInput': True}

                error = helper.call('click', covered, 'WINDOW_OBSCURED')
                assert error['message'].startswith('The Dock covers the target point.'), error
                assert 'Activating the application does not move the Dock.' in error['message'], error
                assert 'repeat the call without useSystemInput' in error['message'], error
                area = AREA.search(error['message'])
                assert area, error
                left, right, top, bottom = map(int, area.groups())
                assert left <= int(x / width * 1000) <= right and top <= int(y / height * 1000) <= bottom == 999, error
                assert top > int(open_y / height * 1000), error
                helper.call('mouseMove', covered, 'WINDOW_OBSCURED')
                helper.call('drag', {**window, 'fromX': x, 'fromY': y, 'toX': x + 40, 'toY': y, 'durationMs': 100,
                                     'steps': 2, 'useSystemInput': True}, 'WINDOW_OBSCURED')
                os.kill(fixture.pid, signal.SIGUSR1)
                wait_state(lambda value: value['pointerAtDock'], 'The fixture did not move the pointer under the Dock')
                for system in (False, True):
                    error = helper.call('toggleMouse', {**window, 'mouseButton': 'left', 'direction': 'down',
                                                        **({'useSystemInput': True} if system else {})}, 'WINDOW_OBSCURED')
                    assert error['message'].startswith('The Dock covers the target point.'), error
                    assert 'Before pressing, move the pointer outside that area with mouseMove and useSystemInput: true' in error['message'], error
                    assert 'without useSystemInput' not in error['message'] and 'Choose a target' not in error['message'], error
                time.sleep(0.2)
                assert json.loads(state_path.read_text())['presses'] == [], 'Rejected system input reached the window'

                helper.call('click', {**window, 'x': x, 'y': y})
                pressed = wait_state(lambda value: len(value['presses']) == 1, 'Window-directed click under the Dock was not received')
                assert all(abs(actual - expected) <= 1 for actual, expected in zip(pressed['presses'][0], (x, y))), pressed
                helper.call('click', {**window, 'x': open_x, 'y': open_y, 'useSystemInput': True})
                pressed = wait_state(lambda value: len(value['presses']) == 2, 'System click outside the Dock was not received')
                assert all(abs(actual - expected) <= 1 for actual, expected in zip(pressed['presses'][1], (open_x, open_y))), pressed
                helper.eof()
                print('PASS: Dock-covered system click, hover, drag and both toggleMouse routes rejected with the covered area; window-directed and uncovered system clicks received')
            finally:
                stop(fixture)
                fixture.stdout.close()
                fixture = None
    finally:
        run_cleanup(lambda: stop(fixture) if fixture is not None else None, helper.stop)


if __name__ == '__main__':
    main()

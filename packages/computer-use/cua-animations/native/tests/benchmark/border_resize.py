"""Play the production macOS border's entrance and reverse resizes and export layer previews on an unlocked Mac."""
import argparse
from pathlib import Path
import subprocess
import tempfile

native = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("shader", type=Path, help="WindowBorder.metal that the native build leaves beside the animator")
parser.add_argument("output", type=Path, help="directory for entrance.gif and resize.gif")
args = parser.parse_args()
args.output.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory() as work:
    root = Path(work)
    swift = native / "macos"
    subprocess.run(["xcrun", "swiftc", "-O", "-swift-version", "6",
                    swift / "WindowBorder.swift", swift / "BorderLighting.swift",
                    native / "tests/swift/BorderPixels.swift",
                    Path(__file__).with_name("BorderResize.swift"), "-o", root / "bench"], check=True)
    subprocess.run([root / "bench", args.shader.resolve(), args.output.resolve()], check=True)

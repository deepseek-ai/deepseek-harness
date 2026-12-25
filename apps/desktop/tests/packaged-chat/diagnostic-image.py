"""Capture a labeled diagnostics page when the smoke job has no application image."""
import html
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path(sys.argv[1]).resolve()
if any(root.glob("*/window.png")):
    sys.exit(0)
report_path = next(root.glob("*/report.json"), root / "report.json")
report_path.parent.mkdir(parents=True, exist_ok=True)
if report_path.exists():
    report = json.loads(report_path.read_text(encoding="utf-8"))
else:
    report = dict(status="failed", failureStage="runner setup or test entry",
                  run=os.environ["PACKAGE_RUN"], attempt=os.environ["PACKAGE_ATTEMPT"])
report["screenshot"] = "diagnostic.png"
report["imageKind"] = "diagnostics page (application screenshot unavailable)"
report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
chrome = shutil.which("google-chrome") or {
    "darwin": "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "win32": str(Path(os.environ.get("PROGRAMFILES", "")) / "Google/Chrome/Application/chrome.exe"),
}.get(sys.platform)
image = report_path.with_name("diagnostic.png")
with tempfile.TemporaryDirectory() as temp:
    page = Path(temp) / "failure.html"
    page.write_text('<meta charset="utf-8"><h1>Desktop smoke diagnostics</h1>'
                    '<p>Application screenshot unavailable</p><pre style="white-space:pre-wrap">'
                    + html.escape(json.dumps(report, indent=2)) + '</pre>', encoding="utf-8")
    subprocess.run([chrome, "--headless", "--disable-gpu", "--no-first-run",
                    "--user-data-dir=" + str(Path(temp) / "profile"),
                    "--window-size=1200,900", "--screenshot=" + str(image),
                    page.as_uri()], check=True, timeout=30)
if not image.is_file():
    raise RuntimeError("Missing diagnostic screenshot")
print(image)

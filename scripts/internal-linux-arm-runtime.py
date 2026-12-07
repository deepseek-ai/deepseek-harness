"""Download this Devtron build's prepared input on the internal network bridge."""
from __future__ import annotations

import hashlib
import os
import re
import shutil
import urllib.request
from pathlib import Path


def main() -> None:
    identity = os.environ["BUILD_ID"]
    if not re.fullmatch(r"[0-9a-f]{32}", identity):
        raise ValueError("Invalid internal build ID")
    base = os.environ["DSH_INTERNAL_API_URL"].rstrip("/")
    request = urllib.request.Request(
        base + "/v1/builds/" + identity + "/linux-arm64/input",
        headers={"Authorization": "Bearer " + os.environ["DSH_PACKAGE_API_TOKEN"]},
    )
    directory = Path(os.environ["RUNNER_TEMP"]) / ("dsh-native-" + identity)
    directory.mkdir(parents=True, exist_ok=True)
    archive = directory / "input.tar.gz"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=600) as response:
        if response.status != 200:
            raise ValueError("The service must prepare ARM input before dispatching this workflow")
        checksum = response.headers["X-Content-SHA256"]
        with archive.open("wb") as output:
            shutil.copyfileobj(response, output)
    actual = hashlib.sha256()
    with archive.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            actual.update(block)
    if actual.hexdigest() != checksum:
        raise ValueError("Native ARM input checksum mismatch")
    print("Native ARM input ready:", identity, checksum, flush=True)


if __name__ == "__main__":
    main()

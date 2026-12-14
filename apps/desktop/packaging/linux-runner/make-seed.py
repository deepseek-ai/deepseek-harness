"""Build an Ubuntu NoCloud seed ISO on a Linux or macOS maintenance machine."""
import argparse
import ipaddress
import json
import re
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
for option in ["hostname", "public-key", "uplink-mac", "management-mac", "guest-cidr", "output"]:
    parser.add_argument("--" + option, required=True)
args = parser.parse_args()
output = Path(args.output).resolve()
if output.exists() or not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", args.hostname):
    parser.error("Choose a valid hostname and an unused ISO output path")
key = Path(args.public_key).read_text().strip().split()
if len(key) < 2 or key[0] != "ssh-ed25519" or not re.fullmatch(r"[A-Za-z0-9+/=]+", key[1]):
    parser.error("Supply an OpenSSH Ed25519 public key")
def mac(value):
    value = value.replace(":", "").lower()
    if not re.fullmatch(r"[0-9a-f]{12}", value) or int(value[:2], 16) & 1:
        parser.error("Supply a unicast MAC")
    return ":".join(value[i:i+2] for i in range(0, 12, 2))
uplink, management = mac(args.uplink_mac), mac(args.management_mac)
if uplink == management:
    parser.error("Use different MACs for the two interfaces")
address = str(ipaddress.IPv4Interface(args.guest_cidr))
packages = ["build-essential", "pkg-config", "zip", "unzip", "curl", "ca-certificates",
            "git", "libnss3", "libatk-bridge2.0-0t64", "libgtk-3-0t64", "libgbm1",
            "libasound2t64", "libfuse2t64", "libicu74"]
user = {"users": [{"name": "runner", "shell": "/bin/bash", "lock_passwd": True,
                   "ssh_authorized_keys": [" ".join(key[:2])]}], "ssh_pwauth": False,
        "package_update": True, "packages": packages, "swap": {"filename": "/swapfile",
        "size": 8*1024**3, "maxsize": 8*1024**3}, "runcmd": [["loginctl", "enable-linger", "runner"]]}
with tempfile.TemporaryDirectory() as tmp:
    directory = Path(tmp)
    (directory/"meta-data").write_text(json.dumps({"instance-id": str(uuid.uuid4()), "local-hostname": args.hostname}))
    (directory/"network-config").write_text(json.dumps({"version": 2, "ethernets": {
        "uplink": {"match": {"macaddress": uplink}, "dhcp4": True},
        "management": {"match": {"macaddress": management}, "dhcp4": False, "dhcp6": False,
                       "accept-ra": False, "addresses": [address]}}}))
    (directory/"user-data").write_text("#cloud-config\n" + json.dumps(user) + "\n")
    if shutil.which("xorriso"):
        command = ["xorriso", "-as", "mkisofs", "-V", "cidata", "-J", "-r", "-o", str(output), tmp]
    else:
        command = ["hdiutil", "makehybrid", "-iso", "-joliet", "-default-volume-name", "cidata", "-o", str(output), tmp]
    subprocess.run(command, check=True)

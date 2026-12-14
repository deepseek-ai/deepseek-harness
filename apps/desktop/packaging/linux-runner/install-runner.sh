#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
: "${RUNNER_VERSION:?use a repository-approved runner version}"
: "${RUNNER_SHA256:?use the published linux-x64 archive checksum}"
: "${RUNNER_REPOSITORY:?use the target repository HTTPS URL}"
: "${RUNNER_NAME:?choose the registered machine name}"
: "${RUNNER_LABELS:?supply the runner registration labels}"
fail() {
  echo "$1" >&2
  exit 1
}
[[ $(id -un) == runner ]] || fail 'Run this installer as the runner user.'
[[ $(uname -m) == x86_64 ]] || fail 'This installer requires an x86_64 guest.'
[[ $RUNNER_VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Set RUNNER_VERSION to a numeric major.minor.patch version.'
[[ $RUNNER_SHA256 =~ ^[[:xdigit:]]{64}$ ]] || fail 'Set RUNNER_SHA256 to the 64-digit hexadecimal archive checksum.'
[[ $RUNNER_REPOSITORY =~ ^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail 'Set RUNNER_REPOSITORY to the HTTPS GitHub repository URL.'
cloud-init status --wait || fail 'Inspect cloud-init status --long before installing the runner.'
command -v cc >/dev/null || fail 'Install build-essential to provide cc.'
[[ $(awk 'NR>1 {s+=$3} END {print s+0}' /proc/swaps) -ge 8388604 ]] || fail 'Enable the 8 GiB guest swap file before installing the runner.'
config="$HOME/dsh-ci/packaging"
[[ -s "$config/presets/test.env" ]] || { echo 'Restore the private test preset first.' >&2; exit 1; }
dir="$HOME/actions-runner"
mkdir -p "$dir" "$HOME/.config/systemd/user" "$HOME/.config/dsh-runner"
chmod 700 "$dir" "$HOME/.config/dsh-runner"
chmod 600 "$config/presets/test.env"
if [[ -f "$HOME/.config/dsh-runner/network.env" ]]; then chmod 600 "$HOME/.config/dsh-runner/network.env"; fi
cd "$dir"
if [[ -e .runner ]]; then
  python3 - "$RUNNER_REPOSITORY" "$RUNNER_NAME" <<'PYTHON'
import json, sys
with open(".runner", encoding="utf-8-sig") as file:
    settings = json.load(file)
if settings.get("gitHubUrl", "").rstrip("/").lower() != sys.argv[1].lower() or settings.get("agentName") != sys.argv[2]:
    sys.exit("Existing registration differs from the requested repository or runner name")
PYTHON
else
  archive=$(mktemp)
  trap 'rm -f "$archive"' EXIT
  curl --fail --location --retry 3 --output "$archive" "https://github.com/actions/runner/releases/download/v$RUNNER_VERSION/actions-runner-linux-x64-$RUNNER_VERSION.tar.gz"
  printf '%s  %s\n' "$RUNNER_SHA256" "$archive" | sha256sum --check --status
  tar -xzf "$archive"
  read -rsp 'Repository registration token: ' ACTIONS_RUNNER_INPUT_TOKEN
  printf '\n'
  export ACTIONS_RUNNER_INPUT_TOKEN
  ./config.sh --unattended --url "$RUNNER_REPOSITORY" --name "$RUNNER_NAME" --labels "$RUNNER_LABELS" --work _work
  unset ACTIONS_RUNNER_INPUT_TOKEN
fi
cat > "$HOME/.config/systemd/user/dsh-actions-runner.service" <<'UNIT'
[Unit]
Description=GitHub Actions packaging runner

[Service]
WorkingDirectory=%h/actions-runner
ExecStart=%h/actions-runner/run.sh
Environment=NODE_OPTIONS=--max-old-space-size=4096
Environment=DSH_PACKAGING_CONFIG_DIR=%h/dsh-ci/packaging
EnvironmentFile=-%h/.config/dsh-runner/network.env
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable --now dsh-actions-runner.service

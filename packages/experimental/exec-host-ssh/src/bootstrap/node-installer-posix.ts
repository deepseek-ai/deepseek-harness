/** The static POSIX shell body that installs Node on an SSH destination. */

/**
 * Node installer for POSIX shells, run as `sh -c <installer> <name> <arguments>`. Arguments:
 * `probe <url> <seconds>`, `manifest <url> <seconds> <limit>`, `cached <key> <digest>`, and
 * `install <key> <version> <digest> <limit> <member> <platform/arch> <url> <seconds> <idle>`, where an empty URL reads the
 * payload from standard input.
 */
export const POSIX_NODE_INSTALLER = `set -eu
umask 077
fail() { printf '%s\\n' "$1" >&2; exit 1; }
fetch() {
  fetch_url=$1; fetch_seconds=$2; shift 2
  curl -q --fail --silent --show-error --globoff --location --max-redirs 5 --proto =https --proto-redir =https --max-time "$fetch_seconds" "$@" --url "$fetch_url"
}
receive() {
  head -c "$(($1 + 1))" > "$asset"
  [ "$(wc -c < "$asset")" -le "$1" ] || fail 'Node runtime payload is too large'
}
download() {
  download_url=$1; download_seconds=$2; download_limit=$3; download_idle=$4
  set -- --max-filesize "$download_limit" --output -
  [ -z "$download_idle" ] || set -- --connect-timeout "$download_idle" --speed-limit 1 --speed-time "$download_idle" "$@"
  # Old curl versions do not enforce --max-filesize when the response omits Content-Length.
  (
    status=0
    fetch "$download_url" "$download_seconds" "$@" || status=$?
    printf '%s' "$status" > "$work/curl-status"
  ) | receive "$download_limit"
  status=$(cat "$work/curl-status")
  [ "$status" = 0 ] || fail "Node runtime download failed (curl exit $status)"
}
hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then sum=$(sha256sum < "$1") || return 1
  else sum=$(shasum -a 256 < "$1") || return 1
  fi
  printf '%s' "\${sum%% *}"
}
stage() {
  work=$(mktemp -d "$1/.stage.XXXXXXXXXX")
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM
  asset="$work/asset"
}
operation=$1
shift
case "$operation" in
  probe) fetch "$1" "$2" --head --output /dev/null || exit 1; exit 0 ;;
  manifest) stage "\${TMPDIR:-/tmp}"; download "$1" "$2" "$3" ''; cat "$asset"; exit 0 ;;
  cached|install) ;;
  *) fail "Unknown Node runtime operation $operation" ;;
esac
case "$HOME" in /*) ;; *) fail 'Remote HOME is not absolute' ;; esac
root="$HOME/.cache/dsh/daemon/node"
key=$1
exe="$root/$key/node"
receipt="$exe.sha256"
if [ "$operation" = cached ]; then
  if [ ! -L "$root/$key" ] && [ -f "$exe" ] && [ -x "$exe" ] && [ ! -L "$exe" ] && [ -f "$receipt" ] && [ ! -L "$receipt" ] && [ "$(wc -c < "$receipt")" -eq 64 ]; then
    hash=$(hash_file "$exe") || fail 'Cannot verify cached Node runtime'
    if [ "$hash" = "$(cat "$receipt")" ] && { [ -z "$2" ] || [ "$hash" = "$2" ]; }; then printf '%s\\n' "$exe"; fi
  fi
  exit 0
fi
version=$2; digest=$3; limit=$4; member=$5; machine=$6; url=$7; seconds=$8; idle=$9
[ ! -L "$root/$key" ] || fail 'Node runtime directory is a symlink'
mkdir -p "$root/$key"
chmod 700 "$root/$key"
stage "$root/$key"
if [ -n "$url" ]; then download "$url" "$seconds" "$limit" "$idle"; else receive "$limit"; fi
[ "$(hash_file "$asset")" = "$digest" ] || fail 'Node runtime payload SHA-256 mismatch'
candidate="$work/node"
if [ -n "$member" ]; then
  tar -xOzf "$asset" -- "$member" > "$candidate" || fail 'Cannot extract Node runtime executable'
else
  mv "$asset" "$candidate"
fi
chmod 700 "$candidate"
actual=$("$candidate" --version) && [ "$actual" = "v$version" ] || fail 'Node runtime executable did not report the requested version'
actual=$("$candidate" -p "process.platform + '/' + process.arch") && [ "$actual" = "$machine" ] || fail 'Node runtime executable does not match the target platform and architecture'
hash_file "$candidate" > "$work/node.sha256"
[ ! -d "$exe" ] && [ ! -d "$receipt" ] || fail 'Node runtime destination is a directory'
mv -f "$candidate" "$exe"
mv -f "$work/node.sha256" "$receipt"
printf '%s\\n' "$exe"
`

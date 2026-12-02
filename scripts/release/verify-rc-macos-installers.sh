#!/bin/bash
set -euo pipefail

if [[ $# != 3 || ! "$2" =~ ^darwin-(arm64|x64)$ || ! "$3" =~ ^[0-9]+\.[0-9]+\.[0-9]+-rc\.[0-9]+$ ]]; then
  printf 'Usage: %s <unpacked-app> <darwin-target> <rc-version>\n' "$0" >&2
  exit 1
fi

export LC_ALL=C
unpacked_app=$1
arch=${2#darwin-}
installer="release/rc-test/installers/onePix-$3-mac-$arch-unsigned"

verify_app() {
  local app=$1 details hash
  /usr/bin/codesign --verify --deep --strict --verbose=2 "$app" || return 1
  details=$(/usr/bin/codesign --display --verbose=4 "$app" 2>&1) || return 1
  if ! /usr/bin/grep -Fxq 'Identifier=ai.onepix.desktop' <<< "$details" ||
     ! /usr/bin/grep -Fxq 'Signature=adhoc' <<< "$details"; then
    printf 'Expected an ad-hoc onePix application signature in %s\n' "$app" >&2
    return 1
  fi
  hash=$(/usr/bin/sed -n 's/^CDHash=//p' <<< "$details")
  if [[ ! "$hash" =~ ^[0-9a-f]{40}$ ]]; then
    printf 'Invalid application CDHash in %s\n' "$app" >&2
    return 1
  fi
  printf '%s\n' "$hash"
}

expected_hash=$(verify_app "$unpacked_app")
scratch=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/onepix-rc-mac-verify.XXXXXXXX")
mkdir "$scratch/mount" "$scratch/zip"
mounted=false
cleanup() {
  if [[ "$mounted" == true ]]; then
    /usr/bin/hdiutil detach "$scratch/mount" || return 1
  fi
  /bin/rmdir "$scratch/mount" || return 1
  /bin/rm -rf -- "$scratch/zip" || return 1
  /bin/rmdir "$scratch"
}
trap 'cleanup || exit 1' EXIT

/usr/bin/hdiutil attach -readonly -nobrowse -mountpoint "$scratch/mount" "$installer.dmg"
mounted=true
dmg_hash=$(verify_app "$scratch/mount/onePix.app")
/usr/bin/ditto -x -k "$installer.zip" "$scratch/zip"
zip_hash=$(verify_app "$scratch/zip/onePix.app")

if [[ "$dmg_hash" != "$expected_hash" || "$zip_hash" != "$expected_hash" ]]; then
  printf 'The DMG and ZIP must contain the same signed onePix app as the unpacked build\n' >&2
  exit 1
fi
printf 'Verified macOS %s DMG and ZIP application signatures (CDHash %s)\n' "$arch" "$expected_hash"

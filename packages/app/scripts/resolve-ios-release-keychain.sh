#!/usr/bin/env bash
set -euo pipefail

keychain_path="${CLAWMUSE_IOS_KEYCHAIN_PATH:-}"
case "${keychain_path}" in
  */.endto-secrets/orca-ios/orca-runner.keychain-db)
    # Older runner configurations still name the retired Orca keychain.
    if [ ! -f "${keychain_path}" ]; then keychain_path=""; fi
    ;;
esac
printf '%s\n' "${keychain_path:-${HOME}/Library/Keychains/login.keychain-db}"

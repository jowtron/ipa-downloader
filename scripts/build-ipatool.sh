#!/usr/bin/env bash
#
# build-ipatool.sh — build a patched `ipatool` that survives a slow/flaky path
# to Apple's store servers.
#
# WHY THIS EXISTS (temporary):
#   Upstream ipatool v2.8.1 (which already contains the June 2026 `26HOTFIX24`
#   auth-endpoint fix that the old patches/ipatool-auth-endpoint.patch carried)
#   fetches the store "bag" from init.itunes.apple.com with ONE 30s attempt, and
#   does it again on every login and every purchase. On some networks that host
#   stalls for 30s+ while answering other requests in <1s, so login and
#   license-acquiring downloads fail with
#     "http2: timeout awaiting response headers".
#   A single connection reset fetching the optional app icon also threw away a
#   finished IPA download. patches/ipatool-network-resilience.patch:
#     - retries the login bag and the purchase bag (3 attempts, fresh conns)
#     - caches both under ~/Library/Caches/ipatool/ (12h fresh, 7d fallback)
#     - retries the icon fetch, then finishes the IPA without it
#
#   >>> If upstream adopts equivalent retry/caching, DELETE this script,
#   >>> patches/, and the bundling step in build-app.sh, and go back to plain
#   >>> `brew install ipatool`.
#
# WHAT IT DOES:
#   Clones majd/ipatool at the pinned base commit, applies the vendored patch,
#   builds, and writes the binary to:
#     - $OUT (default: build/ipatool), for build-app.sh to bundle into the .app
#     - ~/Library/Application Support/ipatool-gui/bin/ipatool (dev override that
#       app.go's findTool checks), unless SKIP_INSTALL=1
#
# Requirements: git, go (1.21+). MIT-licensed source (majd/ipatool).
set -euo pipefail

# --- pinned upstream base; the vendored patch is generated against this commit.
IPATOOL_REPO="https://github.com/majd/ipatool.git"
IPATOOL_BASE_SHA="3e84853e2e5d60540a5022b64895d496910144eb" # tag v2.8.1

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PATCH="$REPO_ROOT/patches/ipatool-network-resilience.patch"
OUT="${OUT:-$REPO_ROOT/build/ipatool}"
APP_SUPPORT_BIN="$HOME/Library/Application Support/ipatool-gui/bin/ipatool"

command -v go  >/dev/null || { echo "error: 'go' not found (needs Go 1.21+)" >&2; exit 1; }
command -v git >/dev/null || { echo "error: 'git' not found" >&2; exit 1; }
[ -f "$PATCH" ] || { echo "error: patch not found: $PATCH" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "==> Cloning majd/ipatool @ $IPATOOL_BASE_SHA"
git clone --quiet "$IPATOOL_REPO" "$WORK/ipatool"
git -C "$WORK/ipatool" checkout --quiet "$IPATOOL_BASE_SHA"

echo "==> Applying $(basename "$PATCH")"
git -C "$WORK/ipatool" apply "$PATCH"

echo "==> Building (GOOS/GOARCH = host)"
mkdir -p "$(dirname "$OUT")"
( cd "$WORK/ipatool" && go build -trimpath -ldflags "-X github.com/majd/ipatool/v2/cmd.version=2.8.1+ipatool-gui" -o "$OUT" . )
echo "==> Built: $OUT"

if [ "${SKIP_INSTALL:-0}" != "1" ]; then
  mkdir -p "$(dirname "$APP_SUPPORT_BIN")"
  cp "$OUT" "$APP_SUPPORT_BIN"
  chmod +x "$APP_SUPPORT_BIN"
  echo "==> Installed dev override: $APP_SUPPORT_BIN"
fi

echo "Done."

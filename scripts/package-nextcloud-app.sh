#!/bin/bash
# Builds the NextNotes Nextcloud app as an installable archive:
#   dist/nextnotes-<version>.tar.gz  (unpacks to a "nextnotes/" folder)
# Copy it to the server and extract it into Nextcloud's apps (or
# custom_apps) directory - see docs/INSTALL.md.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(sed -n 's:.*<version>\(.*\)</version>.*:\1:p' nextcloud-app/appinfo/info.xml | head -1)
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

echo "Building web UI..."
pnpm install --frozen-lockfile >/dev/null
(cd shared && pnpm build >/dev/null)
(cd web && pnpm build >/dev/null)

mkdir -p "$STAGE/nextnotes" dist
rsync -a \
  --exclude tests --exclude vendor --exclude phpunit.xml --exclude composer.lock \
  --exclude .phpunit.result.cache --exclude 'js/*.map' --exclude 'js/.gitkeep' \
  nextcloud-app/ "$STAGE/nextnotes/"
# The App Store reads release notes from CHANGELOG.md in the app folder.
cp LICENSE CHANGELOG.md "$STAGE/nextnotes/"
# The UI for the native apps isn't needed on the server.
rm -f "$STAGE/nextnotes/js/nextnotes-native.js" "$STAGE/nextnotes/js/nextnotes-native.js.LICENSE.txt"

ARCHIVE="dist/nextnotes-$VERSION.tar.gz"
tar -czf "$ARCHIVE" -C "$STAGE" nextnotes
echo "Created $ARCHIVE ($(du -h "$ARCHIVE" | cut -f1))"

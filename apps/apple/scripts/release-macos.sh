#!/bin/bash
# Builds a signed, notarized NextNotes.dmg for distribution outside the
# Mac App Store (Developer ID).
#
#   scripts/release-macos.sh                 # full release incl. notarization
#   NN_SKIP_NOTARIZE=1 scripts/release-macos.sh   # signed DMG only (local test)
#
# Notarization uses an App Store Connect API key when ASC_KEY_ID and
# ASC_ISSUER_ID are set (key file: ~/.appstoreconnect/private_keys/
# AuthKey_<ASC_KEY_ID>.p8, or ASC_KEY_PATH), otherwise a stored notarytool
# profile (NOTARY_PROFILE, default "nextnotes-notary"). Your own key's ids
# can live in scripts/release.local.env (not checked in):
#   ASC_KEY_ID=...
#   ASC_ISSUER_ID=...
#
# The version is the server app's (nextcloud-app/appinfo/info.xml, or
# VERSION), the build number a timestamp (or BUILD_NUMBER).
set -euo pipefail
cd "$(dirname "$0")/.."

TEAM_ID=XM4N953GC3
IDENTITY="Developer ID Application"
PROFILE="${NOTARY_PROFILE:-nextnotes-notary}"
OUT=build/release-macos
rm -rf "$OUT" && mkdir -p "$OUT"
# The archive, export and DMG staging copies get registered with
# LaunchServices, each adding a duplicate "NextNotes - Sharing" extension.
trap 'scripts/unregister-dev-copies.sh >/dev/null' EXIT
VERSION="${VERSION:-$(sed -n 's:.*<version>\(.*\)</version>.*:\1:p' ../../nextcloud-app/appinfo/info.xml | head -1)}"
BUILD_NUMBER="${BUILD_NUMBER:-$(date +%Y%m%d%H%M)}"
if [ -z "${ASC_KEY_ID:-}" ] && [ -f scripts/release.local.env ] \
   && ! security find-generic-password -s "com.apple.gke.notary.tool" -a "com.apple.gke.notary.tool.saved-creds.$PROFILE" >/dev/null 2>&1; then
  # shellcheck disable=SC1091
  . scripts/release.local.env
fi

xcodegen >/dev/null
xcodebuild -project NextNotes.xcodeproj -scheme NextNotes-macOS -configuration Release \
  -archivePath "$OUT/NextNotes.xcarchive" MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD_NUMBER" archive | grep -E "error:|ARCHIVE (SUCCEEDED|FAILED)"

cat > "$OUT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>developer-id</string>
  <key>teamID</key><string>$TEAM_ID</string>
  <key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>$IDENTITY</string>
</dict></plist>
PLIST
xcodebuild -exportArchive -archivePath "$OUT/NextNotes.xcarchive" -exportOptionsPlist "$OUT/ExportOptions.plist" \
  -exportPath "$OUT/export" | grep -E "error:|EXPORT (SUCCEEDED|FAILED)"

APP="$OUT/export/NextNotes.app"
codesign --verify --deep --strict "$APP"
for bundle in "$APP" "$APP/Contents/PlugIns/NextNotesShare.appex"; do
  echo "Signed $(basename "$bundle"): $(codesign -dv --verbose=2 "$bundle" 2>&1 | grep '^Authority=Developer ID' | head -1)"
done

echo "Version: $(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP/Contents/Info.plist") ($(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$APP/Contents/Info.plist"))"
STAGE="$OUT/dmg"
mkdir -p "$STAGE" && cp -R "$APP" "$STAGE/" && ln -s /Applications "$STAGE/Applications"
DMG="$OUT/NextNotes-$VERSION.dmg"
hdiutil create -volname "NextNotes" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
codesign --sign "$IDENTITY" --timestamp "$DMG"
echo "DMG: $DMG ($(codesign -dv --verbose=2 "$DMG" 2>&1 | grep '^Authority=Developer ID' | head -1))"

if [ -n "${NN_SKIP_NOTARIZE:-}" ]; then
  echo "Skipping notarization (NN_SKIP_NOTARIZE set) - Gatekeeper will warn on other Macs."
  exit 0
fi
if [ -n "${ASC_KEY_ID:-}" ] && [ -n "${ASC_ISSUER_ID:-}" ]; then
  KEY_PATH="${ASC_KEY_PATH:-$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8}"
  xcrun notarytool submit "$DMG" --key "$KEY_PATH" --key-id "$ASC_KEY_ID" --issuer "$ASC_ISSUER_ID" --wait
else
  xcrun notarytool submit "$DMG" --keychain-profile "$PROFILE" --wait
fi
xcrun stapler staple "$DMG"
spctl --assess --type open --context context:primary-signature -v "$DMG"
echo "Notarized and stapled: $DMG"

#!/bin/bash
# Archives NextNotes for iPhone/iPad and uploads it to App Store Connect
# (TestFlight). Uses automatic signing: on the first run Xcode registers the
# app IDs (at.kw.nextnotes, at.kw.nextnotes.share), the app group
# group.at.kw.nextnotes and the provisioning profiles in the developer
# account - it needs Xcode to be signed in to that account.
#
# Authentication: an App Store Connect API key when ASC_KEY_ID and
# ASC_ISSUER_ID are set (key file ~/.appstoreconnect/private_keys/
# AuthKey_<ASC_KEY_ID>.p8, or ASC_KEY_PATH) - no Xcode account sign-in
# needed - otherwise the account signed in to Xcode.
#
# The app must exist in App Store Connect first (bundle ID at.kw.nextnotes).
set -euo pipefail
cd "$(dirname "$0")/.."

TEAM_ID=XM4N953GC3
OUT=build/release-ios
rm -rf "$OUT" && mkdir -p "$OUT"
BUILD_NUMBER="${BUILD_NUMBER:-$(date +%Y%m%d%H%M)}"
# The version is the server app's (or VERSION).
VERSION="${VERSION:-$(sed -n 's:.*<version>\(.*\)</version>.*:\1:p' ../../nextcloud-app/appinfo/info.xml | head -1)}"
AUTH=()
if [ -n "${ASC_KEY_ID:-}" ] && [ -n "${ASC_ISSUER_ID:-}" ]; then
  AUTH=(-authenticationKeyPath "${ASC_KEY_PATH:-$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8}"
        -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
fi

xcodegen >/dev/null
xcodebuild -project NextNotes.xcodeproj -scheme NextNotes-iOS -configuration Release \
  -destination "generic/platform=iOS" -archivePath "$OUT/NextNotes.xcarchive" \
  -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"} MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD_NUMBER" archive | grep -E "error:|ARCHIVE (SUCCEEDED|FAILED)"

cat > "$OUT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>$TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
</dict></plist>
PLIST
xcodebuild -exportArchive -archivePath "$OUT/NextNotes.xcarchive" -exportOptionsPlist "$OUT/ExportOptions.plist" \
  -exportPath "$OUT/export" -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"} | grep -E "error:|EXPORT (SUCCEEDED|FAILED)|Upload"
echo "Uploaded build $BUILD_NUMBER to App Store Connect - it appears in TestFlight after processing."

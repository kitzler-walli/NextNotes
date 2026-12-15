#!/bin/bash
# Removes every NextNotes.app (and its share extension) that LaunchServices /
# PlugInKit know about outside /Applications - Xcode DerivedData, build/dd,
# the release export and DMG staging folders. Each registered copy otherwise
# shows up as another "NextNotes - Sharing" entry in System Settings > Login
# Items & Extensions and in the Share menu.
#
#   scripts/unregister-dev-copies.sh            # keep /Applications/NextNotes.app
#   NN_KEEP=/path/to/NextNotes.app scripts/unregister-dev-copies.sh
set -uo pipefail

LSREG=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
KEEP="${NN_KEEP:-/Applications/NextNotes.app}"

"$LSREG" -dump 2>/dev/null \
  | sed -n 's|^path: *\(.*/NextNotes\.app\) (0x[0-9a-f]*)$|\1|p' \
  | sort -u \
  | while IFS= read -r app; do
      [ "$app" = "$KEEP" ] && continue
      appex="$app/Contents/PlugIns/NextNotesShare.appex"
      [ -d "$appex" ] && pluginkit -r "$appex" 2>/dev/null
      "$LSREG" -u "$app" 2>/dev/null
      echo "Unregistered $app"
    done

# Make sure the kept copy's extension is (still) the one registered.
if [ -d "$KEEP/Contents/PlugIns/NextNotesShare.appex" ]; then
  pluginkit -a "$KEEP/Contents/PlugIns/NextNotesShare.appex" 2>/dev/null
fi
exit 0

#!/bin/sh
# The official image ships /var/www/html/apps read-only (apps_paths[0].writable
# is false by design - apps come baked into the image). The App Store update
# check doesn't account for that and throws an uncaught exception on
# Settings > Apps ("Cannot write into apps directory"). Since app installs in
# this dev/prod setup are managed via the custom_apps bind mount, not the
# App Store UI, disabling it is the documented fix.
php /var/www/html/occ config:system:set appstoreenabled --value=false --type=boolean

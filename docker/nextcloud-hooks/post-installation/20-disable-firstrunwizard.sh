#!/bin/sh
# On a fresh install, the first-run wizard modal (with its autoplaying intro
# video) appears over the whole app on every user's first login and
# intercepts pointer events for as long as it's open - this broke every e2e
# test that clicks into the editor right after global-setup provisions a
# brand-new admin/bob account. Not useful in this dev/test stack anyway.
php /var/www/html/occ app:disable firstrunwizard

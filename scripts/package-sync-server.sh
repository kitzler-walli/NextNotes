#!/bin/bash
# Builds the sync-server Docker image and saves it as a file, for servers
# that can't build it themselves (e.g. no access to the git server):
#   scripts/package-sync-server.sh                 # linux/amd64 (x86_64 servers)
#   PLATFORM=linux/arm64 scripts/package-sync-server.sh
# -> dist/nextnotes-sync-server-<version>-<arch>.tar.gz
# On the server:  gunzip -c <file> | docker load
set -euo pipefail
cd "$(dirname "$0")/.."

PLATFORM="${PLATFORM:-linux/amd64}"
ARCH="${PLATFORM#linux/}"
VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' sync-server/package.json | head -1)
TAG="nextnotes-sync-server:$VERSION"

mkdir -p dist
docker buildx build --platform "$PLATFORM" -f sync-server/Dockerfile -t "$TAG" --load .
OUT="dist/nextnotes-sync-server-$VERSION-$ARCH.tar.gz"
docker save "$TAG" | gzip > "$OUT"
echo "Created $OUT ($(du -h "$OUT" | cut -f1)) - image $TAG for $PLATFORM"

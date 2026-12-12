#!/bin/sh
# OCR smoke test inside the final image with no network (Technical Errata E13).
# Usage: docker build -t rospin-ocr-i21 . && sh scripts/ocr/docker-smoke.sh rospin-ocr-i21
# With BENCHMARK=1 it also runs the whole benchmark in the container.
set -eu

IMAGE="${1:?Usage: docker-smoke.sh <image>}"
CONTAINER="rospin-ocr-smoke-$$"
BUNDLES="$(mktemp -d)"
trap 'docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; rm -rf "$BUNDLES"' EXIT

for name in smoke benchmark; do
  npx esbuild "scripts/ocr/$name.ts" --bundle --platform=node --format=esm --packages=external \
    --alias:@=./src --log-level=warning --outfile="$BUNDLES/ocr-$name.mjs"
done

# MSYS_NO_PATHCONV stops Git Bash on Windows from rewriting the container paths.
export MSYS_NO_PATHCONV=1
docker create --name "$CONTAINER" --network none --entrypoint sh "$IMAGE" -c \
  "node ocr-smoke.mjs && { [ '${BENCHMARK:-0}' = 0 ] || node ocr-benchmark.mjs all; }" >/dev/null
# Fixtures and bundles are copied in: the image itself contains neither.
(cd "$BUNDLES" && tar -cf - .) | docker cp - "$CONTAINER:/app"
tar -cf - tests/fixtures/ocr-benchmark | docker cp - "$CONTAINER:/app"
docker start -a "$CONTAINER"

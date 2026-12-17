#!/usr/bin/env bash
# Lokal bygging med samme innstillinger som GitHub Actions.
# Bruk: tools/build.sh            (kompiler)
#       tools/build.sh COM5       (kompiler + last opp via USB)
set -euo pipefail
cd "$(dirname "$0")/.."
CLI="${ARDUINO_CLI:-arduino-cli}"
if ! command -v "$CLI" >/dev/null 2>&1; then
  CLI="$LOCALAPPDATA/Programs/Arduino IDE/resources/app/lib/backend/resources/arduino-cli.exe"
fi
FQBN="esp32:esp32:esp32:PartitionScheme=min_spiffs"
"$CLI" compile --fqbn "$FQBN" --output-dir build .
if [[ $# -ge 1 ]]; then
  "$CLI" upload --fqbn "$FQBN" -p "$1" --input-dir build .
fi

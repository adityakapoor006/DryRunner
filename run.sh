#!/usr/bin/env bash
# Builds and starts DryRunner locally. Needs a JDK (17+) on PATH. No other dependencies.
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-7070}"

rm -rf build/classes
mkdir -p build/classes
javac -nowarn -d build/classes $(find backend/src -name '*.java')

if [[ "${NO_OPEN:-}" != "1" ]]; then
  (sleep 1 && open "http://localhost:$PORT" >/dev/null 2>&1 || true) &
fi
exec java -cp build/classes dryrunner.Server --port "$PORT" --web web

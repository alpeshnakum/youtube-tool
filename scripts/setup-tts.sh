#!/usr/bin/env bash
# Text to speech for voiceovers and dubbing in .tools/ (no sudo): Piper (MIT, fast on the CPU) in
# the shared Python venv, with a few medium-quality voices. More voices: add their paths below
# (https://huggingface.co/rhasspy/piper-voices).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="$ROOT/.tools"
VENV="$TOOLS/audio-events"
VOICES="$TOOLS/voices"
BASE=https://huggingface.co/rhasspy/piper-voices/resolve/main
LIST=(
  en/en_US/lessac/medium/en_US-lessac-medium
  en/en_US/ryan/medium/en_US-ryan-medium
  hi/hi_IN/priyamvada/medium/hi_IN-priyamvada-medium
  hi/hi_IN/pratham/medium/hi_IN-pratham-medium
  es/es_ES/davefx/medium/es_ES-davefx-medium
)

have() { command -v "$1" >/dev/null 2>&1; }
step() { printf '\n==> %s\n' "$1"; }

mkdir -p "$VOICES"
export PATH="$HOME/.local/bin:$PATH"
if ! have uv; then
  curl -LsSf https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh
fi

step "piper"
if [ ! -x "$VENV/bin/python" ]; then
  uv venv --python 3.12 "$VENV"
fi
uv pip install --python "$VENV/bin/python" piper-tts

step "voices"
for path in "${LIST[@]}"; do
  name="$(basename "$path")"
  for ext in onnx onnx.json; do
    if [ ! -s "$VOICES/$name.$ext" ]; then
      curl -fL -o "$VOICES/$name.$ext.part" "$BASE/$path.$ext"
      mv "$VOICES/$name.$ext.part" "$VOICES/$name.$ext"
    fi
  done
  echo "voice $name"
done

printf '\nDone. Restart the server so it picks up the new tools.\n'

#!/usr/bin/env bash
# Speaker diarization (who speaks when) in .tools/ (no sudo): sherpa-onnx with the pyannote 3.0
# segmentation model and a 3D-Speaker CAM++ voice embedding (Chinese + English, 16 kHz), all ONNX
# on the CPU. Shares the small Python venv of scripts/setup-audio-events.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="$ROOT/.tools"
VENV="$TOOLS/audio-events"
MODELS="$TOOLS/models"
RELEASES=https://github.com/k2-fsa/sherpa-onnx/releases/download
SEGMENTATION="$MODELS/sherpa-onnx-pyannote-segmentation-3-0/model.onnx"
EMBEDDING="$MODELS/3dspeaker_campplus_sv_zh_en_16k.onnx"

have() { command -v "$1" >/dev/null 2>&1; }
step() { printf '\n==> %s\n' "$1"; }

mkdir -p "$MODELS"
export PATH="$HOME/.local/bin:$PATH"
if ! have uv; then
  curl -LsSf https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh
fi

step "sherpa-onnx"
if [ ! -x "$VENV/bin/python" ]; then
  uv venv --python 3.12 "$VENV"
fi
uv pip install --python "$VENV/bin/python" sherpa-onnx numpy

step "segmentation model"
if [ ! -s "$SEGMENTATION" ]; then
  curl -fL "$RELEASES/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2" | tar -xj -C "$MODELS"
fi

step "speaker embedding model"
if [ ! -s "$EMBEDDING" ]; then
  curl -fL -o "$EMBEDDING.part" "$RELEASES/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx"
  mv "$EMBEDDING.part" "$EMBEDDING"
fi
ls -lh "$SEGMENTATION" "$EMBEDDING"

printf '\nDone. Restart the server so it picks up the new tools.\n'

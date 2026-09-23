#!/usr/bin/env bash
# Sets up audio event tagging (laughter, applause, cheering, music) in .tools/ (no sudo): YAMNet as
# a 4 MB TFLite model, run by LiteRT in a small Python venv.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="$ROOT/.tools"
VENV="$TOOLS/audio-events"
MODEL="$TOOLS/models/yamnet.tflite"
CLASSES="$TOOLS/models/yamnet_class_map.csv"

have() { command -v "$1" >/dev/null 2>&1; }
step() { printf '\n==> %s\n' "$1"; }

mkdir -p "$TOOLS/models"

step "uv"
export PATH="$HOME/.local/bin:$PATH"
if ! have uv; then
  curl -LsSf https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh
fi

step "LiteRT venv"
if [ ! -x "$VENV/bin/python" ]; then
  uv venv --python 3.12 "$VENV"
fi
uv pip install --python "$VENV/bin/python" ai-edge-litert numpy

step "YAMNet model"
if [ ! -s "$MODEL" ]; then
  curl -fL -o "$MODEL.part" https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite
  mv "$MODEL.part" "$MODEL"
fi
if [ ! -s "$CLASSES" ]; then
  curl -fL -o "$CLASSES.part" https://raw.githubusercontent.com/tensorflow/models/master/research/audioset/yamnet/yamnet_class_map.csv
  mv "$CLASSES.part" "$CLASSES"
fi
"$VENV/bin/python" -c 'from ai_edge_litert.interpreter import Interpreter; i = Interpreter(model_path="'"$MODEL"'"); i.allocate_tensors(); print("yamnet input", i.get_input_details()[0]["shape"], "output", i.get_output_details()[0]["shape"])'

printf '\nDone. Restart the server so it picks up the new tools.\n'

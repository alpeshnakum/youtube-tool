#!/usr/bin/env bash
# Builds whisper.cpp and fetches its model into .tools/ (no sudo). --with-demucs also sets up
# vocal separation for songs.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="$ROOT/.tools"
CMAKE_VERSION=3.31.6
MODEL=small
WITH_DEMUCS=0
for arg in "$@"; do
  case "$arg" in
    --with-demucs) WITH_DEMUCS=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

have() { command -v "$1" >/dev/null 2>&1; }
step() { printf '\n==> %s\n' "$1"; }

mkdir -p "$TOOLS/models"

step "cmake"
if have cmake; then
  CMAKE=cmake
elif have brew; then
  brew install cmake
  CMAKE=cmake
else
  CMAKE="$TOOLS/cmake/bin/cmake"
  if [ ! -x "$CMAKE" ]; then
    curl -fL "https://github.com/Kitware/CMake/releases/download/v$CMAKE_VERSION/cmake-$CMAKE_VERSION-linux-$(uname -m).tar.gz" \
      | tar -xz -C "$TOOLS"
    rm -rf "$TOOLS/cmake"
    mv "$TOOLS/cmake-$CMAKE_VERSION-linux-$(uname -m)" "$TOOLS/cmake"
  fi
fi
"$CMAKE" --version | head -1

step "whisper.cpp"
WHISPER="$TOOLS/whisper.cpp"
if [ ! -d "$WHISPER/.git" ]; then
  git clone --depth 1 https://github.com/ggml-org/whisper.cpp "$WHISPER"
fi
if [ ! -x "$WHISPER/build/bin/whisper-cli" ]; then
  "$CMAKE" -S "$WHISPER" -B "$WHISPER/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON -DWHISPER_SDL2=OFF
  "$CMAKE" --build "$WHISPER/build" --config Release --target whisper-cli -j "$(nproc)"
fi
echo "built $WHISPER/build/bin/whisper-cli"

step "whisper model ($MODEL)"
MODEL_FILE="$TOOLS/models/ggml-$MODEL.bin"
if [ ! -s "$MODEL_FILE" ]; then
  curl -fL -o "$MODEL_FILE.part" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$MODEL.bin"
  mv "$MODEL_FILE.part" "$MODEL_FILE"
fi
ls -lh "$MODEL_FILE"

if [ "$WITH_DEMUCS" = 1 ]; then
  step "uv"
  export PATH="$HOME/.local/bin:$PATH"
  if ! have uv; then
    curl -LsSf https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh
  fi

  step "demucs"
  VENV="$TOOLS/demucs"
  if [ ! -x "$VENV/bin/demucs" ]; then
    uv venv --python 3.12 "$VENV"
    # Pinned: newer torchaudio hands file I/O to torchcodec, which demucs 4.0.1 does not expect.
    uv pip install --python "$VENV/bin/python" --index-url https://download.pytorch.org/whl/cpu torch==2.5.1 torchaudio==2.5.1
    uv pip install --python "$VENV/bin/python" demucs==4.0.1 soundfile
  fi
  "$VENV/bin/python" -c 'import demucs, torch; print("demucs", demucs.__version__, "torch", torch.__version__)'
fi

printf '\nDone. Restart the server so it picks up the new tools.\n'

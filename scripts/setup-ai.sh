#!/usr/bin/env bash
# Optional: AI moment picks. Installs Ollama without sudo, starts it and pulls a small model.
set -euo pipefail

MODEL="${OLLAMA_MODEL:-qwen2.5:3b}"
URL="${OLLAMA_URL:-http://127.0.0.1:11434}"
PREFIX="${OLLAMA_PREFIX:-$HOME/.local}"
export OLLAMA_HOST="${URL#*://}"

if command -v ollama >/dev/null; then
  OLLAMA="$(command -v ollama)"
elif [ -x "$PREFIX/bin/ollama" ]; then
  OLLAMA="$PREFIX/bin/ollama"
else
  case "$(uname -m)" in
    x86_64) ARCH=amd64 ;;
    aarch64 | arm64) ARCH=arm64 ;;
    *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1 ;;
  esac
  command -v zstd >/dev/null || { echo "zstd is needed to unpack Ollama." >&2; exit 1; }
  echo "Downloading Ollama into $PREFIX ..."
  mkdir -p "$PREFIX"
  # The GPU runtimes are several GB and unused on a CPU-only machine.
  curl -fL --progress-bar "https://ollama.com/download/ollama-linux-$ARCH.tar.zst" \
    | zstd -dc \
    | tar -x -C "$PREFIX" --exclude='*cuda_*' --exclude='*rocm*' --exclude='*mlx_cuda*'
  OLLAMA="$PREFIX/bin/ollama"
fi
echo "Ollama: $OLLAMA"

if ! curl -fs "$URL/api/tags" >/dev/null; then
  mkdir -p "$HOME/.ollama"
  echo "Starting ollama serve (log: ~/.ollama/serve.log) ..."
  nohup setsid "$OLLAMA" serve >"$HOME/.ollama/serve.log" 2>&1 &
  for _ in $(seq 60); do
    curl -fs "$URL/api/tags" >/dev/null && break
    sleep 0.5
  done
  curl -fs "$URL/api/tags" >/dev/null || { echo "Ollama did not start; see ~/.ollama/serve.log" >&2; exit 1; }
fi

"$OLLAMA" pull "$MODEL"
echo "Ready. Start it again after a reboot with: $OLLAMA serve"

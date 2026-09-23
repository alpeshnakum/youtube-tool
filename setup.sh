#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

WITH_DEMUCS=0
WITH_AI=0
for arg in "$@"; do
  case "$arg" in
    --with-demucs) WITH_DEMUCS=1 ;;
    --with-ai) WITH_AI=1 ;;
    *) echo "Usage: ./setup.sh [--with-demucs] [--with-ai]" >&2; exit 1 ;;
  esac
done

have() { command -v "$1" >/dev/null 2>&1; }
step() { printf '\n==> %s\n' "$1"; }

if ! have node; then
  echo "Node 18+ is required: https://nodejs.org" >&2
  exit 1
fi
if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  echo "Node 18+ is required (found $(node --version))." >&2
  exit 1
fi

step "ffmpeg"
if have ffmpeg; then
  echo "already installed"
elif have brew; then
  brew install ffmpeg
elif have apt-get; then
  sudo apt-get update && sudo apt-get install -y ffmpeg
elif have dnf; then
  sudo dnf install -y ffmpeg
elif have pacman; then
  sudo pacman -S --noconfirm ffmpeg
else
  echo "Install ffmpeg manually: https://ffmpeg.org/download.html" >&2
  exit 1
fi

# The [default] extra pulls in yt-dlp-ejs, the scripts yt-dlp runs in deno to get working stream URLs.
step "yt-dlp"
if have brew; then
  brew install yt-dlp || brew upgrade yt-dlp
elif have pipx; then
  pipx install --force 'yt-dlp[default]'
elif have pip3; then
  pip3 install --user -U 'yt-dlp[default]' || pip3 install --user -U --break-system-packages 'yt-dlp[default]'
else
  echo "Install yt-dlp manually: https://github.com/yt-dlp/yt-dlp#installation" >&2
  exit 1
fi

step "deno"
if have deno; then
  deno upgrade || true
elif have brew; then
  brew install deno
else
  curl -fsSL https://deno.land/install.sh | sh -s -- -y
  export PATH="$HOME/.deno/bin:$PATH"
  echo "Open a new shell (or restart npm run dev from one) so the server sees deno."
fi

step "npm packages"
npm install --prefix "$ROOT"

step "captions: whisper.cpp, model, fonts$([ "$WITH_DEMUCS" = 1 ] && echo ', demucs')"
if [ "$WITH_DEMUCS" = 1 ]; then
  bash "$ROOT/scripts/setup-captions.sh" --with-demucs
else
  bash "$ROOT/scripts/setup-captions.sh"
fi

step "auto reframe: face detection model"
bash "$ROOT/scripts/setup-reframe.sh"
bash "$ROOT/scripts/setup-audio-events.sh"
bash "$ROOT/scripts/setup-diarization.sh"
bash "$ROOT/scripts/setup-tts.sh"

if [ "$WITH_AI" = 1 ]; then
  step "AI moment picks: Ollama + model"
  bash "$ROOT/scripts/setup-ai.sh"
fi

step "check"
ffmpeg -version | head -1
echo "yt-dlp $(yt-dlp --version)"
deno --version | head -1

printf '\nDone. Run: npm run dev\n'

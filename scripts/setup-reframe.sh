#!/usr/bin/env bash
# Face model for auto reframe (MediaPipe Face Detector, runs in the browser).
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)/public/models"
FILE="$DIR/blaze_face_short_range.tflite"
URL="https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite"

if [ -s "$FILE" ]; then
  echo "Face model already present: $FILE"
  exit 0
fi
mkdir -p "$DIR"
curl -fL --progress-bar -o "$FILE.part" "$URL"
mv "$FILE.part" "$FILE"
echo "Face model saved: $FILE"

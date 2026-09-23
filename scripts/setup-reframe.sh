#!/usr/bin/env bash
# Face models for auto reframe (MediaPipe Face Detector and Face Landmarker, run in the browser).
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)/public/models"
FILE="$DIR/blaze_face_short_range.tflite"
URL="https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite"

# The landmarker's mouth blendshapes tell who is talking (speaker reframe, split layout).
LANDMARKER="$DIR/face_landmarker.task"
LANDMARKER_URL="https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task"

mkdir -p "$DIR"
for pair in "$FILE $URL" "$LANDMARKER $LANDMARKER_URL"; do
  set -- $pair
  if [ -s "$1" ]; then
    echo "Face model already present: $1"
    continue
  fi
  curl -fL --progress-bar -o "$1.part" "$2"
  mv "$1.part" "$1"
  echo "Face model saved: $1"
done

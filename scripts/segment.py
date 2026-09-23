"""Person masks for background replacement, frame by frame.

Reads raw rgb24 256x256 frames from stdin and writes one gray8 256x256 mask per frame to stdout
(255 = person), using MediaPipe's selfie segmenter on LiteRT. Masks are smoothed over time so the
edge does not flicker.
Usage: segment.py <selfie_segmenter.tflite>
"""
import sys

import numpy as np
from ai_edge_litert.interpreter import Interpreter

SIZE = 256
FRAME = SIZE * SIZE * 3
SMOOTH = 0.5

interpreter = Interpreter(model_path=sys.argv[1], num_threads=4)
interpreter.allocate_tensors()
input_index = interpreter.get_input_details()[0]["index"]
output_index = interpreter.get_output_details()[0]["index"]

stdin, stdout = sys.stdin.buffer, sys.stdout.buffer
previous = None
while True:
    data = stdin.read(FRAME)
    if len(data) < FRAME:
        break
    frame = np.frombuffer(data, dtype=np.uint8).reshape(1, SIZE, SIZE, 3).astype(np.float32) / 255.0
    interpreter.set_tensor(input_index, frame)
    interpreter.invoke()
    mask = interpreter.get_tensor(output_index)[0, :, :, 0]
    previous = mask if previous is None else SMOOTH * mask + (1 - SMOOTH) * previous
    stdout.write((np.clip(previous, 0, 1) * 255).astype(np.uint8).tobytes())
stdout.flush()

"""Tags audience sounds in 16 kHz mono s16le audio read from stdin with YAMNet.

Prints one JSON object: the hop between windows in seconds and, per group, one score (0..1, the
highest of the group's YAMNet classes) for every 0.96 s window.
"""
import csv
import json
import sys

import numpy as np
from ai_edge_litert.interpreter import Interpreter

RATE = 16000
WINDOW = 15600
HOP = 7680
GROUPS = {
    "laughter": ["Laughter", "Giggle", "Snicker", "Belly laugh", "Chuckle, chortle", "Baby laughter"],
    "applause": ["Applause", "Clapping"],
    "cheering": ["Cheering", "Crowd", "Children shouting", "Yell"],
    "music": ["Music"],
}

model, class_map = sys.argv[1], sys.argv[2]
with open(class_map, newline="") as f:
    names = [row["display_name"] for row in csv.DictReader(f)]
indices = {group: [names.index(n) for n in wanted if n in names] for group, wanted in GROUPS.items()}

interpreter = Interpreter(model_path=model, num_threads=4)
interpreter.allocate_tensors()
input_index = interpreter.get_input_details()[0]["index"]
output_index = interpreter.get_output_details()[0]["index"]

audio = np.frombuffer(sys.stdin.buffer.read(), dtype=np.int16).astype(np.float32) / 32768.0
scores = {group: [] for group in GROUPS}
for start in range(0, max(1, len(audio) - WINDOW + 1), HOP):
    window = audio[start : start + WINDOW]
    if len(window) < WINDOW:
        window = np.pad(window, (0, WINDOW - len(window)))
    interpreter.set_tensor(input_index, window)
    interpreter.invoke()
    out = interpreter.get_tensor(output_index)[0]
    for group, ids in indices.items():
        scores[group].append(round(float(max(out[i] for i in ids)), 3))

json.dump({"hop": HOP / RATE, "scores": scores}, sys.stdout)

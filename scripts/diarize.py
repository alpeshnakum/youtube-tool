"""Who speaks when, in 16 kHz mono s16le audio read from stdin (sherpa-onnx, CPU).

Usage: diarize.py <segmentation.onnx> <embedding.onnx> [speakers]
Prints one JSON array of {"start", "end", "speaker"} (seconds, speaker numbers from 0). Without a
speaker count the voices are clustered by a similarity threshold.
"""
import json
import sys

import numpy as np
import sherpa_onnx

segmentation, embedding = sys.argv[1], sys.argv[2]
speakers = int(sys.argv[3]) if len(sys.argv) > 3 else -1

config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
    segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
        pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=segmentation),
        num_threads=4,
    ),
    embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=embedding, num_threads=4),
    clustering=sherpa_onnx.FastClusteringConfig(num_clusters=speakers, threshold=0.6),
    min_duration_on=0.3,
    min_duration_off=0.5,
)
if not config.validate():
    sys.exit("Invalid diarization config")
diarizer = sherpa_onnx.OfflineSpeakerDiarization(config)

audio = np.frombuffer(sys.stdin.buffer.read(), dtype=np.int16).astype(np.float32) / 32768.0
result = diarizer.process(audio).sort_by_start_time()
json.dump([{"start": round(s.start, 2), "end": round(s.end, 2), "speaker": s.speaker} for s in result], sys.stdout)

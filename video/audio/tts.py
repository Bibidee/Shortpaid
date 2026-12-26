# Narration with Kokoro-82M (Apache-2.0) through kokoro-onnx: one WAV per line plus durations. Each sentence is
# synthesized on its own (long inputs can overflow the fp16 model) and joined with a short pause. `say` holds the
# spoken form where it differs from the caption (a web address).
#   python video/audio/tts.py <models dir> <out dir>
import json, re, sys, numpy as np, soundfile as sf
from kokoro_onnx import Kokoro
models, out = sys.argv[1], sys.argv[2]
spec = json.load(open('video/narration.json'))
k = Kokoro(f'{models}/model_fp16.onnx', f'{models}/voices.npz')

def trim(a):
    nz = np.where(np.abs(a) > 0.01)[0]
    return a[max(0, nz[0] - 600): nz[-1] + 1800] if len(nz) else a

durations = {}
for line in spec['lines']:
    parts, sr = [], 24000
    for sentence in [s for s in re.split(r'(?<=[.?!])\s+', line.get('say', line['text'])) if s]:
        speed = line.get('speed', spec['speed'])
        a, sr = k.create(sentence, voice=spec['voice'], speed=speed, lang='en-us')
        a = np.asarray(a, dtype=np.float32)
        if len(a) == 0 or np.isnan(a).any():  # fall back to clauses, joined with a shorter pause
            clauses = [c for c in re.split(r'(?<=[,:;])\s+', sentence) if c]
            sub = []
            for c in clauses:
                b, sr = k.create(c, voice=spec['voice'], speed=speed, lang='en-us')
                b = np.asarray(b, dtype=np.float32)
                if len(b) == 0 or np.isnan(b).any():
                    raise SystemExit(f"synthesis failed: {line['id']}: {c}")
                sub += [trim(b), np.zeros(int(sr * 0.12), dtype=np.float32)]
            a = np.concatenate(sub[:-1])
        parts += [trim(a), np.zeros(int(sr * 0.24), dtype=np.float32)]
    a = np.concatenate(parts[:-1])
    sf.write(f"{out}/{line['id']}.wav", a, sr)
    durations[line['id']] = round(len(a) / sr, 3)
    print(line['id'], durations[line['id']])
json.dump({'sample_rate': sr, 'durations': durations}, open(f'{out}/durations.json', 'w'), indent=2)

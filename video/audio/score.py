# Soundtrack for the demo video, synthesized here (original; no samples, no third-party audio):
#   - a soft pad and plucked arpeggio (A minor 9 → F maj7 → C → G6), ducked under the narration
#   - small UI sound cues at the times the composition registered (timeline.json "sfx")
#   - the narration lines placed at their cue times
# Writes video/build/voice.wav, video/build/bed.wav (music + effects) and video/build/captions.srt.
#   python video/audio/score.py
import json, numpy as np, soundfile as sf

SR = 48000
B = 'video/build'
tl = json.load(open(f'{B}/timeline.json'))
T = tl['total'] + 0.5
N = int(T * SR)
t_all = np.arange(N) / SR
rng = np.random.default_rng(7)

def resample(a, sr_in):
    x = np.arange(len(a)) / sr_in
    return np.interp(np.arange(int(len(a) * SR / sr_in)) / SR, x, a).astype(np.float32)

# ---------------------------------------------------------------- voice
voice = np.zeros(N, np.float32)
for c in tl['cues']:
    a, sr = sf.read(f"{B}/voice/{c['id']}.wav", dtype='float32')
    a = resample(a, sr)
    i = int(c['start'] * SR)
    voice[i:i + len(a)] += a[: max(0, N - i)]
voice /= max(1e-6, np.abs(voice).max()) / 0.89

# ---------------------------------------------------------------- music
def note(f):
    return 440.0 * 2 ** ((f - 69) / 12)

BPM = 88
beat = 60 / BPM
bar = 4 * beat
chords = [  # midi notes
    [45, 57, 60, 64, 67, 71],  # Am9
    [41, 53, 57, 60, 64, 69],  # Fmaj7
    [48, 55, 60, 64, 67, 72],  # C
    [43, 55, 59, 62, 64, 67],  # G6
]
pad = np.zeros(N, np.float32)
arp = np.zeros(N, np.float32)
bass = np.zeros(N, np.float32)
nbars = int(T / bar) + 1
for b in range(nbars):
    ch = chords[b % 4]
    s0 = int(b * bar * SR)
    L = int(bar * SR * 1.25)
    tt = np.arange(L) / SR
    env = np.minimum(1, tt / 1.2) * np.exp(-np.maximum(0, tt - bar) * 3)
    seg = np.zeros(L, np.float32)
    for m in ch[1:]:
        f = note(m)
        for det in (-0.12, 0.12):
            ff = f * 2 ** (det / 12)
            seg += (np.sin(2 * np.pi * ff * tt) + 0.18 * np.sin(4 * np.pi * ff * tt)).astype(np.float32)
    seg *= env / 12
    e = min(N, s0 + L)
    pad[s0:e] += seg[: e - s0]
    # bass: root, soft
    fb = note(ch[0] - 12 + 12)
    bseg = (np.sin(2 * np.pi * fb * tt) * np.minimum(1, tt / 0.05) * np.exp(-tt * 0.9)).astype(np.float32) * 0.35
    bass[s0:e] += bseg[: e - s0]
    # plucked arpeggio, eighth notes
    pattern = [1, 3, 2, 4, 5, 3, 4, 2]
    for k, idx in enumerate(pattern):
        st = s0 + int(k * beat / 2 * SR)
        f = note(ch[idx] + 12)
        Lp = int(0.6 * SR)
        tp = np.arange(Lp) / SR
        p = (np.sin(2 * np.pi * f * tp) + 0.3 * np.sin(4 * np.pi * f * tp) + 0.1 * np.sin(6 * np.pi * f * tp))
        p *= np.minimum(1, tp / 0.004) * np.exp(-tp * 7)
        ee = min(N, st + Lp)
        if st >= N:
            continue
        arp[st:ee] += (p[: ee - st] * 0.16).astype(np.float32)

scene = {s['id']: s for s in tl['scenes']}
def ramp(a, b, d=1.0):
    return np.clip((t_all - a) / d, 0, 1) * np.clip((b - t_all) / d, 0, 1)
# the arpeggio joins at the product, rests under the live run and the terminal, returns for the proof
arp_gain = np.clip(ramp(scene['title']['start'], scene['operators']['start'] + 1.5) * 1.0
                   + ramp(scene['anchor']['start'], T) * 1.0, 0, 1) * 0.9 + 0.1
music = pad * 0.55 + bass * 0.45 + arp * arp_gain
end_fade = np.clip((T - 0.5 - t_all) / 2.5, 0, 1)
start_fade = np.clip(t_all / 1.5, 0, 1)
music *= end_fade * start_fade

# duck under the narration (smoothed envelope)
env = np.abs(voice)
win = int(0.25 * SR)
env = np.convolve(env, np.ones(win) / win, mode='same')
env = np.clip(env / (env.max() * 0.25 + 1e-9), 0, 1)
duck = 1 - 0.55 * env
music *= duck

# ---------------------------------------------------------------- effects
fx = np.zeros(N, np.float32)
def put(t, a):
    i = int(t * SR)
    if i < 0 or i >= N:
        return
    e = min(N, i + len(a))
    fx[i:e] += a[: e - i]
def tone(f0, f1, dur, decay, amp):
    tt = np.arange(int(dur * SR)) / SR
    f = np.linspace(f0, f1, len(tt))
    ph = 2 * np.pi * np.cumsum(f) / SR
    return (np.sin(ph) * np.exp(-tt * decay) * np.minimum(1, tt / 0.002) * amp).astype(np.float32)
def whoosh(dur=0.45, amp=0.09):
    n = rng.standard_normal(int(dur * SR)).astype(np.float32)
    k = int(0.004 * SR)
    n = np.convolve(n, np.ones(k) / k, mode='same')  # soften
    tt = np.arange(len(n)) / SR
    env = np.sin(np.pi * tt / dur) ** 2
    return (n * env * amp * 3).astype(np.float32)
SOUNDS = {
    'tick': lambda: tone(1800, 1600, 0.09, 45, 0.16),
    'pop': lambda: tone(620, 980, 0.12, 30, 0.13),
    'low': lambda: tone(190, 120, 0.35, 9, 0.22),
    'whoosh': lambda: whoosh(),
    'swell': lambda: tone(880, 880, 1.4, 2.2, 0.08) + tone(1318.5, 1318.5, 1.4, 2.6, 0.05),
}
for s in tl['sfx']:
    put(s['t'], SOUNDS[s['kind']]())

bed = music * 0.3 + fx
peak = np.abs(bed).max()
if peak > 0.95:
    bed *= 0.95 / peak
sf.write(f'{B}/voice.wav', voice, SR)
sf.write(f'{B}/bed.wav', bed.astype(np.float32), SR)

# ---------------------------------------------------------------- captions
def ts(x):
    h, r = divmod(x, 3600)
    m, s = divmod(r, 60)
    return f'{int(h):02}:{int(m):02}:{int(s):02},{int(round((s - int(s)) * 1000)):03}'
with open(f'{B}/captions.srt', 'w') as f:
    for i, c in enumerate(tl['cues'], 1):
        f.write(f"{i}\n{ts(c['start'])} --> {ts(c['end'] + 0.2)}\n{c['text']}\n\n")
print(f'voice, bed and captions written ({T:.1f} s)')

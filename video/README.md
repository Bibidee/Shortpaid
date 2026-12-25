# Shortpaid demo video

| File                            | What it is                                                           |
| ------------------------------- | -------------------------------------------------------------------- |
| `out/shortpaid-demo.mp4`        | Narrated demo, 1920×1080, 30 fps, H.264 + AAC stereo, 1:54, −16 LUFS |
| `out/shortpaid-demo-silent.mp4` | Same picture with no audio track                                     |
| `out/shortpaid-demo.en.srt`     | English subtitles (also embedded as a soft track in both MP4s)       |
| `out/shortpaid-promo-30s.mp4`   | 30-second cut: the live two-operator run, then the close             |
| `out/shortpaid-thumbnail.png`   | Thumbnail: a real frame of the live run with a title                 |
| `narration.json`                | The narration script, line by line                                   |

## What is real, recorded or illustrated

Every scene carries an on-screen badge saying which one it is.

| Time      | Scene                | Source                                                                                                                                  | Badge                             |
| --------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| 0:00–0:24 | Problem, consequence | 2D motion graphics. Amount, memo and ledger number are the live run's; the neighbouring ledger rows and the support ticket are invented | Illustration                      |
| 0:24–0:27 | Title                | Motion graphics                                                                                                                         | none                              |
| 0:27–0:46 | Walkthrough          | Screen recording of the public site replaying a saved testnet run                                                                       | RECORDED · Stellar testnet        |
| 0:46–1:07 | Two operators        | Screen recording of a **live** testnet run (25 Dec 2026), two browser sessions side by side, uncut                                      | LIVE · Stellar testnet            |
| 1:07–1:12 | Verify               | Screen recording of the public site reading that payout from Horizon, live                                                              | LIVE · your browser reads Horizon |
| 1:12–1:21 | Receipt              | Animated terminal showing the **real** output of the published verifier on that run's receipt                                           | (eyebrow: real output)            |
| 1:21–1:37 | SDF test anchor      | Screen recording of the public site re-reading the read-only anchor run on testnet                                                      | READ-ONLY · SDF test anchor       |
| 1:37–1:45 | Numbers              | Motion graphics of figures from `pnpm check`, the mutation suite and `pnpm evidence:verify`                                             | none                              |
| 1:45–1:54 | Close                | Motion graphics, with the fixture and testnet-XLM disclosure on screen                                                                  | none                              |

The overlays on the live run ("Approved", "Refused", "Busy", "Same transaction") are generated from that run's
`evidence/video/<run>/run.json`, not typed in. The payout and every recording take are listed in
[`evidence/video/README.md`](../evidence/video/README.md). The provider in the recovery scenes is our controlled
fixture, and the payout is testnet XLM, not fiat. Footage is sped up or slowed only by mapping clip time to the
narration; no frame was painted or altered, apart from the drawn mouse cursor (the browser does not render one).

## Rebuild

Everything is free and runs in this repository's cloud environment (Node 22, Playwright's Chromium, ffmpeg, Python).

```bash
# 1. footage (live testnet: creates Friendbot accounts and moves 2 testnet XLM per take)
node video/capture/operator-live.ts          # → video/build/clips/operator-{1,2}, evidence/video/<run>/
SITE=https://shortpaid-proof.vercel.app node video/capture/site.ts   # → video/build/clips/{home,demo,provider,verify}
# 2. narration (Kokoro-82M, see below)
python video/audio/tts.py <kokoro-models-dir> video/build/voice
# 3. picture: every frame rendered from the HTML composition
node video/composition/render.ts             # → video/build/silent.mp4, timeline.json
node video/composition/render.ts --stills 2  # review stills only
# 4. sound (narration placement, original score, effects) and subtitles
python video/audio/score.py                  # → video/build/{voice,bed}.wav, captions.srt
# 5. deliverables
video/package.sh                             # → video/out/
```

- `video/capture/`: Playwright drivers. Frames come from Chrome's screencast and are resampled to a constant 30 fps.
- `video/composition/`: `index.html`, `style.css`, `comp.js`. `renderFrame(t)` is a pure function of time, so any
  frame can be re-rendered on its own. Scene timing comes from the narration durations, so editing a line in
  `narration.json` and re-running steps 2–5 re-times the whole video.
- `video/audio/score.py`: the music (pad, bass and plucked arpeggio in A minor at 88 BPM) and sound effects are
  synthesized from sine waves and noise in that script. Music ducks by about 7 dB under the voice.

## Licenses

| Asset                   | Source                                                        | License               |
| ----------------------- | ------------------------------------------------------------- | --------------------- |
| Narration voice         | Kokoro-82M v1.0 (ONNX, voice `af_heart`), synthesized locally | Apache-2.0            |
| Music and sound effects | Original, synthesized by `video/audio/score.py`               | MIT (this repository) |
| Fonts                   | Bricolage Grotesque, Geist, Geist Mono (`apps/web/src/fonts`) | SIL OFL 1.1           |
| Footage, graphics       | This project's own site, workspace and recordings             | MIT (this repository) |

The narration is a synthetic voice, not a person.

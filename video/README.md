# The Shortpaid film

| File                                                         | What it is                                                                   |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| [`out/shortpaid-demo.mp4`](out/shortpaid-demo.mp4)           | The film: 1 min 52 s, 1920×1080, 30 fps, captions in the picture, −16.0 LUFS |
| [`out/shortpaid-demo.en.srt`](out/shortpaid-demo.en.srt)     | The captions as a separate file                                              |
| [`out/shortpaid-thumbnail.png`](out/shortpaid-thumbnail.png) | The thumbnail: the two operators' answers from the recorded run              |
| [`narration.json`](narration.json)                           | The narration, line by line                                                  |

The site plays the same file at [/watch](https://shortpaid-proof.vercel.app/watch).

## What is real

| Time      | Part                                | What it is                                                                          | On-screen label           |
| --------- | ----------------------------------- | ----------------------------------------------------------------------------------- | ------------------------- |
| 0:00–0:19 | The problem                         | Drawn. Ada is an example, not a customer                                            | “Illustration” on screen  |
| 0:19–0:24 | Title                               | Drawn                                                                               | none                      |
| 0:24–0:59 | The provider missed the payment     | **Recorded** on the public /live page: a real run on Stellar Testnet                | “Real run”, with the date |
| 0:59–1:20 | The provider already paid           | **Recorded**: a second real run on the same page                                    | “Real run”, with the date |
| 1:20–1:30 | The receipt check                   | Real output of the npm checker for the first run, shortened and retyped by the film | “Real output, shortened”  |
| 1:30–1:39 | Who it is for                       | Drawn                                                                               | none                      |
| 1:39–1:51 | Where to try it, numbers and limits | Drawn. Numbers from `pnpm check` and the safeguard tests                            | none                      |

The film never hides that footage plays faster than real time: a label in the top bar says by how much. The coral frames
and the mouse pointer are drawn; the pointer follows the page's real mouse events. Nothing on the page is edited. The
two runs are saved in [`evidence/video/film-20261226T111559Z`](../evidence/video/film-20261226T111559Z), and `pnpm evidence:verify` counts their
payouts on the ledger again.

## Make it again

Needs Node 22, ffmpeg and Python. Everything is free.

```bash
node video/capture/live.ts --keep           # two real runs on the public page → video/build/clips, evidence/video/film-*
python video/audio/tts.py <models> video/build/voice   # the narration, one file for each line
node video/composition/render.ts            # every frame → video/build/silent.mp4 and timeline.json
python video/audio/score.py                 # voice, music and captions in time with the picture
video/package.sh                            # → video/out, and the copies that the site serves
```

`node video/composition/render.ts --stills 1` writes one picture for each second, for review. Scene lengths follow the
narration, so a changed line re-times the film. `video/capture/operator-live.ts` recorded the first film's run, kept in
`evidence/video`.

## Licenses

| Part                    | Source                                                             | License               |
| ----------------------- | ------------------------------------------------------------------ | --------------------- |
| Narration               | Kokoro-82M v1.0, voice `af_heart`: a synthetic voice, not a person | Apache-2.0            |
| Music and sound effects | Synthesized by [`audio/score.py`](audio/score.py); no samples      | MIT (this repository) |
| Fonts                   | Bricolage Grotesque, Geist, Geist Mono (`apps/web/src/fonts`)      | SIL OFL 1.1           |
| Footage and graphics    | This project                                                       | MIT (this repository) |

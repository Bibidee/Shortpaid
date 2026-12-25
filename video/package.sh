#!/usr/bin/env bash
# Package the demo video deliverables into video/out/ from video/build/ (see video/README.md for the full pipeline).
set -euo pipefail
cd "$(dirname "$0")/build"
OUT=../out
mkdir -p "$OUT"
FONT=../../apps/web/src/fonts

# narrated master: picture + voice + original score, -16 LUFS, soft English subtitle track
ffmpeg -loglevel error -y -i silent.mp4 -i voice.wav -i bed.wav -i captions.srt \
  -filter_complex "[1:a][2:a]amix=inputs=2:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,pan=stereo|c0=c0|c1=c0[a]" \
  -map 0:v -map "[a]" -map 3:s -c:v libx264 -preset slow -crf 20 -pix_fmt yuv420p -c:a aac -b:a 160k \
  -c:s mov_text -metadata:s:s:0 language=eng -movflags +faststart "$OUT/shortpaid-demo.mp4"

# silent version (no narration, no music; captions as a soft track)
ffmpeg -loglevel error -y -i "$OUT/shortpaid-demo.mp4" -map 0:v -map 0:s -c copy -movflags +faststart \
  "$OUT/shortpaid-demo-silent.mp4"

cp captions.srt "$OUT/shortpaid-demo.en.srt"

# promo cut (~30 s): the live two-operator run, then the close
read -r OPS OPE CLS CLE < <(python3 -c "
import json; s={x['id']:x for x in json.load(open('timeline.json'))['scenes']}
print(s['operators']['start'], s['operators']['end'], s['close']['start'], s['close']['end'])")
ffmpeg -loglevel error -y -i "$OUT/shortpaid-demo.mp4" -filter_complex "
  [0:v]trim=$OPS:$OPE,setpts=PTS-STARTPTS[v1];[0:a]atrim=$OPS:$OPE,asetpts=PTS-STARTPTS,afade=t=in:d=0.4[a1];
  [0:v]trim=$CLS:$CLE,setpts=PTS-STARTPTS[v2];[0:a]atrim=$CLS:$CLE,asetpts=PTS-STARTPTS,afade=t=out:st=$(python3 -c "print($CLE-$CLS-1.5)"):d=1.5[a2];
  [v1][a1][v2][a2]concat=n=2:v=1:a=1[v][a]" -map "[v]" -map "[a]" \
  -c:v libx264 -preset slow -crf 20 -pix_fmt yuv420p -c:a aac -b:a 160k -movflags +faststart "$OUT/shortpaid-promo-30s.mp4"

# thumbnail: the real "Approved / Refused" frame from the live run, with a title
T=$(python3 -c "
import json; c={x['id']:x for x in json.load(open('timeline.json'))['cues']}; print(c['L10']['start']+1.6)")
ffmpeg -loglevel error -y -ss "$T" -i silent.mp4 -frames:v 1 -filter_complex "
  [0:v]crop=1920:780:0:170[shot];
  color=c=0xfaf7f2:s=1920x300,
  drawbox=x=0:y=294:w=iw:h=6:color=0x1b1f2a@1:t=fill,
  drawtext=fontfile=$FONT/Bricolage-Variable.woff2:text='Two operators. One payout.':fontsize=112:fontcolor=0x1b1f2a:x=70:y=60,
  drawtext=fontfile=$FONT/Geist-Variable.woff2:text='Shortpaid · live on Stellar testnet · testnet XLM, not fiat':fontsize=46:fontcolor=0x0a5f5e:x=74:y=200[bar];
  [bar][shot]vstack" "$OUT/shortpaid-thumbnail.png"
ls -la "$OUT"

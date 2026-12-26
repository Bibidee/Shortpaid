#!/usr/bin/env bash
# Package the film into video/out/ from video/build/, and copy it to the site (see video/README.md for every step).
set -euo pipefail
cd "$(dirname "$0")/build"
OUT=../out
SITE=../../apps/web/public/video
mkdir -p "$OUT" "$SITE"

# picture, voice and original score, plus a separate caption track. Levelled to -16 LUFS as stereo, in two passes:
# the first measures, the second applies one fixed gain
MIX="[1:a][2:a]amix=inputs=2:normalize=0,pan=stereo|c0=c0|c1=c0"
LOUD="loudnorm=I=-16:TP=-1.5:LRA=11"
M=$(ffmpeg -hide_banner -y -i silent.mp4 -i voice.wav -i bed.wav \
  -filter_complex "$MIX,$LOUD:print_format=json[a]" -map "[a]" -f null - 2>&1 | sed -n '/^{/,/^}/p')
get() { python3 -c "import json,sys; print(json.loads(sys.argv[1])['$1'])" "$M"; }
FIX="$LOUD:linear=true:measured_I=$(get input_i):measured_TP=$(get input_tp):measured_LRA=$(get input_lra)"
FIX="$FIX:measured_thresh=$(get input_thresh):offset=$(get target_offset)"
ffmpeg -loglevel error -y -i silent.mp4 -i voice.wav -i bed.wav -i captions.srt \
  -filter_complex "$MIX,$FIX,aresample=48000[a]" \
  -map 0:v -map "[a]" -map 3:s -c:v libx264 -preset slow -crf 21 -pix_fmt yuv420p -c:a aac -b:a 160k \
  -c:s mov_text -metadata:s:s:0 language=eng -movflags +faststart "$OUT/shortpaid-demo.mp4"
cp captions.srt "$OUT/shortpaid-demo.en.srt"
(cd ../.. && node --disable-warning=ExperimentalWarning video/composition/render.ts --thumbnail)

cp "$OUT/shortpaid-demo.mp4" "$SITE/"
ffmpeg -loglevel error -y -i captions.srt "$SITE/shortpaid-demo.en.vtt"
ffmpeg -loglevel error -y -i "$OUT/shortpaid-thumbnail.png" -q:v 3 "$SITE/shortpaid-demo-poster.jpg"
ls -la "$OUT" "$SITE"

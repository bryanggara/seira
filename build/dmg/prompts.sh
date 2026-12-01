#!/usr/bin/env bash
# Scene art for the macOS install window. gpt-image-2.6 through 9router only.
# Set SEIRA_IMAGE_CMD in brand/.env.local (see brand/.env.example).
# Usage: prompts.sh [scene-name ...]   (no argument = all scenes: night night-2 dusk)
# guide.py draws raw/guide.png, the layout reference sent with every scene.
# Raw output goes to raw/ (gitignored). Copy the chosen scene to scene.png, then run render.mjs.
# Each try is logged in gen.log. After 3 failures in a row the script stops.
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
BRAND="$ROOT/brand"; . "$BRAND/load-env.sh"
G=${SEIRA_IMAGE_CMD:?Set SEIRA_IMAGE_CMD in brand/.env.local. See brand/.env.example.}
cd "$(dirname "$0")"
mkdir -p raw
REFS=(
  "$BRAND/mascot/options/d-companion-bot.png"
  "$BRAND/mascot/cast/concept/lineup-female.png"
  "$BRAND/mascot/cast/concept/lineup-male.png"
  raw/guide.png
)

CAST="The cast is the robot companion heads of the reference images. Each bot is a floating robot head only: a round matte white head shell, a glossy near-black visor screen with simple glowing eyes and mouth, and a smooth matte plastic hair shell. No neck, no body, no arms, no hands. The main character is the exact bot of the first reference image: silver-white hair shell with a straight fringe in four panels and two long flat side panels, crimson pill eyes, a tiny smile. The other bots copy the hair shells and eye colours of the two lineup sheets."
LAYOUT="Layout, very important: the last reference image is a flat layout guide. Copy its composition exactly: the two round pedestals at the same places and sizes, the big ring around the right pedestal, the arc with its arrow head from the left pedestal to the right one, the big white circle at the top centre for the main character, and the grey circles for the other bots. Do not copy the flat style or the plain colours of the guide. The open air above each pedestal stays completely clear, with no frame, no panel, no glass box and no object in it, because the installer puts its own icons there. The front side of each pedestal is a smooth plain band with no pattern. No bot overlaps a pedestal or the air above it."
TAIL="No text, no letters, no numbers, no logos, no app icons, no folder icons, no arrows made of text, no watermark. Wide 3:2 image."

P_DUSK="Wide background art for a macOS app install window. Premium glossy 3D render, soft studio light, festive and joyful. $CAST $LAYOUT
Station A is the left pedestal: a frosted white pedestal with a soft violet light ring. Station B is the right pedestal: a frosted white pedestal inside a big glowing circular portal ring of warm golden light, framed with small round marquee bulbs, like a gateway home.
A thick glowing ribbon of light in violet to pink, with sparkles, arcs from above Station A up over the top centre and comes down to Station B with a soft arrow head that points at Station B.
Seira, the main character, rides the top of the ribbon with heart eyes and pink blush. About ten other bots float around the edges: some peek up from the bottom edge, some sit on small clouds, two fly beside the portal, all look towards Station B with happy faces. Confetti and small balloons float near the top corners.
Background: dusk sky gradient from soft lavender at the top to warm peach at the horizon, soft round clouds, tiny stars, a string of warm fairy lights along the top edge, a soft glossy lilac floor with gentle reflections. $TAIL"

P_NIGHT="Wide background art for a macOS app install window. Premium cinematic 3D render, dreamy and magical, like a modern product launch film. $CAST $LAYOUT
Station A is the left pedestal: a round launch pad of frosted white plastic with a thin glowing crimson rim. Station B is the right pedestal: a round pad inside a large glowing ring portal of soft white and violet light, with light rays and floating sparkles, like a door into a bright home.
A wide glowing comet trail of violet, magenta and soft crimson light arcs from above Station A up over the top centre and comes down to the Station B portal, with a soft glowing arrow head that points at Station B.
Seira, the main character, flies at the top of the trail with a wink and pink blush, leaving tiny stars behind. About ten other bots float around the scene: some peek up from soft clouds at the bottom edge, some drift near the top corners, two hover beside the portal like greeters, all look towards Station B with happy and excited faces.
Background: deep indigo to violet night sky with a soft aurora, many tiny stars, soft lilac clouds along the bottom, a gentle glow on the horizon behind Station B. Rich but soft colours: indigo, violet, magenta, lavender, with crimson accents. $TAIL"

FAILS=0
gen() { # name, prompt
  local name=$1 prompt=$2 try t0 t1 size
  for try in 1 2 3; do
    t0=$(date +%s)
    if "$G" "$prompt" "raw/$name.png" 1536x1024 "${REFS[@]}" && [ -s "raw/$name.png" ]; then
      t1=$(date +%s); size=$(wc -c < "raw/$name.png")
      echo "$(date -u +%FT%TZ) $name ok bytes=$size seconds=$((t1 - t0)) tries=$try" >> gen.log
      FAILS=0
      return 0
    fi
    t1=$(date +%s)
    echo "$(date -u +%FT%TZ) $name fail seconds=$((t1 - t0)) try=$try" >> gen.log
    FAILS=$((FAILS + 1))
    if [ "$FAILS" -ge 3 ]; then
      echo "STOP: 3 failures in a row. Check the generator, then run again." >&2
      echo "$(date -u +%FT%TZ) $name STOPPED after 3 failures in a row" >> gen.log
      exit 1
    fi
    echo "retry $name after 60 s" >&2
    sleep 60
  done
}

run() { # name, prompt variable name
  local name=$1 var=$2
  if [ "${#SELECTED[@]}" -eq 0 ] || printf '%s\n' "${SELECTED[@]}" | grep -qx "$name"; then
    gen "$name" "${!var}"
  fi
}
SELECTED=("$@")

python3 -I guide.py
# At most 2 generations run at the same time.
run night P_NIGHT &
sleep 20
run night-2 P_NIGHT &
wait
run dusk P_DUSK
wc -c raw/*.png

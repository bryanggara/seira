---
name: motion-video
description: "Make a short motion video (a promo, an explainer, a Reel, a TikTok or a Short) as an H.264 MP4 drawn from code with film.mjs, with preview frames and a check that every second moves. Use whenever the person asks for a motion video, an animation or a promo video."
---

# Motion video

Follow this guide for this request. It comes before any general creative-process skill. Do not ask questions first and
do not run a brainstorming round: pick sensible defaults, make the film, and list your assumptions in one or two lines at
the end. A film where only the text changes is a slideshow, not motion. Plan the movement before the words.

These defaults do not change your tool permissions, the confirmation rules, or what stays private. Ask before you publish or share, as always.
Make a new folder for each task, and keep previews and rendered files in it.

## 1. Before you start

- If you have `machine_budget`, call it with task `video` first, and follow what it says.
- Write `brand.json` first: copy `brand.example.json` from the folder named by this skill's `root` and change it. When the
  same request also asks for slides, mockups or a whiteboard, all of them use this same `brand.json`.
- Defaults: 1080×1920 (9:16) for Reels, TikTok and Shorts; 1920×1080 for YouTube or a screen; 30 fps; the length the
  person asks for, else 15 seconds.

## 2. Write the film before you draw it

- Hook in the first 1.5 seconds: movement and a short question or claim.
- 3 to 5 scenes. Each scene says one thing, with at most 7 words on screen at a time.
- Something moves in every second: an entrance, a counter, a tap on a phone, a slow push-in, a shape that grows. Only the
  last second may hold still.
- One visual world for the whole film: the same shapes, colours and objects. Let the first and the last scene match.
- The end card: the logo text, the offer (the price, when the person gave one) and one call to action.
- Keep key text inside `h.safe`: on Reels the app's own buttons cover the top 250 and the bottom 420 pixels.
- Body text at least 48 px high, headlines 90 px or more, at 1080 wide.
- No flashes faster than 3 a second.

## 3. Build it with film.mjs

Copy `film.mjs` into your work folder and `scenes.example.mjs` as `scenes.mjs`, then:

```
npm install @resvg/resvg-js@2.6.2 @ffmpeg-installer/ffmpeg@1.1.0
node film.mjs scenes.mjs --out out
```

`scenes.mjs` exports the film. `brand` is the path of `brand.json`. Each scene's `draw(t, h)` gets the seconds since the
scene started and returns SVG (a string or a list of strings). Scenes may overlap in time:

```js
export default { width: 1080, height: 1920, fps: 30, duration: 15, brand: "brand.json", scenes: [
  { start: 0, end: 3.5, draw: (t, h) => [
      h.rect({ x: 0, y: 0, w: h.W, h: h.H, fill: h.brand.colors.brand }),
      h.text("Ngopi tiap pagi?", { x: 540, y: 900 + h.tween(t, 0, 0.8, 200, 0, h.ease.back), size: 110,
        font: "heading", weight: 700, color: h.brand.colors.onBrand, anchor: "middle" }),
  ] },
] };
```

| Helper | Does |
|---|---|
| `h.tween(t, t0, t1, from, to, easing)` | a value that moves from `from` to `to` between `t0` and `t1` |
| `h.ease.in`, `.out`, `.inOut`, `.back` | easing curves |
| `h.stagger(i, step)` | the delay for the i-th item of a row |
| `h.text(str, { x, y, size, font, color, anchor, weight, opacity, transform })` | text; `font` is `heading`, `body`, `hand` or a family name |
| `h.rect({ x, y, w, h, fill, rx })`, `h.circle({ cx, cy, r })`, `h.path({ d, stroke, sw })` | shapes; colours are values from `h.brand.colors` |
| `h.group(transform, children)` | moves, turns or scales a list of pieces together |
| `h.safe`, `h.W`, `h.H`, `h.brand` | the box that the platform's buttons do not cover, the film size, the brand |

A 15-second film takes one to several minutes to render. Let it finish. For a quick draft, add `--fps 10`, then render
the final film at 30.

Sound: `film.mjs` does not make music. With a music file from the person, or one you may use, add `--audio music.mp3`.
Without one, the video is silent: say so.

The script writes `out/film.mp4`, `out/preview/frame-1.png` to `frame-4.png` and `out/preview/contact.png`, and prints a
motion check.

## 4. Look at it before you send it

- Fix every `STILL WARNING`: put movement into that second.
- Look at `out/preview/contact.png`, then at each frame. Open the images with your image viewing tool. Check for: key text
  outside the safe area, text too small to read on a phone, overlaps, a frame that looks empty, and an end card without
  the offer.
- Change `scenes.mjs` and run it again until it is right.

## 5. Send it

Attach `out/film.mp4` and `out/preview/contact.png` with `attach_file`. In the reply, give the length, the size, the
frame rate, sound or no sound, what happens in each scene in one line, and your assumptions. For the post text, the social
posts guide applies.

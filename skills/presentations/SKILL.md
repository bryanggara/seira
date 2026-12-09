---
name: presentations
description: "Make a slide deck or pitch deck as an editable .pptx with a PNG preview of every slide, built with deck.mjs. Use whenever the person asks for a presentation, slides, a pitch deck or a PPT, also when they only want the file."
---

# Presentations

Follow this guide for this request. It comes before any general creative-process skill. Do not ask questions first and
do not run a brainstorming round: pick sensible defaults, build the deck, and list your assumptions in one or two lines at
the end. A good deck takes two or three rounds of build, look and fix. Do not stop at the first render.

These defaults do not change your tool permissions, the confirmation rules, or what stays private. Ask before you publish or share, as always.
Make a new folder for each task, and keep previews and rendered files in it.

## 1. One brand for the whole request

Before you build anything, write `brand.json`: copy `brand.example.json` from the folder named by this skill's `root` and
change it. Use the person's colours, fonts and logo when they give them. When the same request also asks for mockups, a
whiteboard or a video, all of them use this same `brand.json`.

| Colour | Use it for |
|---|---|
| `paper` | the slide background |
| `ink`, `muted` | main text, secondary text |
| `surface`, `brandSoft` | cards, lines, soft fills |
| `brand`, `onBrand` | the key shape of a slide, and text on it |
| `accent` | numbers and highlights |
| `alert` | problems only |

Fonts are Google Fonts families: one for headings, one for body text. Keep text contrast at 4.5:1 or more.

## 2. Write the deck before you design it

- One idea per slide. The title is the claim ("Pelanggan kembali 3 kali seminggu"), not a topic label ("Pasar").
- About 30 words on a slide at most, besides the title. Put the rest in the slide's `notes`.
- Use only facts and numbers that the person gave you, or that you can name a source for. For anything else write a
  placeholder such as `[jumlah pelanggan]`. When the person asks for example numbers, mark them "angka contoh" on the
  slide. Never show an invented number as a real one.
- Give every content slide a visual structure: a big number, step cards, a chart, a timeline or two columns. A slide that
  is only a paragraph is a failure. Do not use the same layout three times in a row.
- A pitch usually runs: problem, solution, how it works, market, business model, plan, the ask. Follow the person's list
  when they give one.

## 3. Build it with deck.mjs

Copy `deck.mjs` into your work folder, write `deck.json` (`deck.example.json` beside this guide uses every layout), then:

```
npm install pptxgenjs@4.0.1 @resvg/resvg-js@2.6.2
node deck.mjs deck.json --out out
```

```json
{ "brand": "brand.json", "slides": [
  { "layout": "cover", "title": "…", "subtitle": "…", "note": "…" },
  { "layout": "number", "kicker": "Pasar", "title": "…", "value": "250", "label": "calon anggota", "note": "angka contoh" }
] }
```

| Layout | Fields | Use it for |
|---|---|---|
| `cover` | title, subtitle, note | the first slide |
| `statement` | kicker, title, body | one strong claim, the problem |
| `number` | kicker, title, value, label, note | one number that matters |
| `steps` | kicker, title, steps (2 to 4, each title and text) | how it works |
| `chart` | kicker, title, chart (type bar or line, labels, series), note | trends and comparisons |
| `timeline` | kicker, title, phases (2 to 4, each when, title and text) | a plan |
| `compare` | kicker, title, left and right (each title and points) | before and after, us and them |
| `closing` | title, body, contact | the ask |

Every slide can have `notes` (speaker notes). The footer with the logo text and the page number comes by itself.
The script writes `out/deck.pptx`, `out/preview/slide-01.png` and onwards, and `out/preview/overview.png`, and it prints
a fit report. Charts stay editable in PowerPoint.

## 4. Look at it before you send it

- Fix every `FIT WARNING`: shorten the text. Do not make the type smaller.
- Look at `out/preview/overview.png`, then at each slide PNG. Open the images with your image viewing tool. Check for:
  text that is cut off or overlaps, a slide that looks empty or crowded, wrong or invented numbers, low contrast, and
  slides that all look the same.
- Change `deck.json` and run it again until every slide is right.

## 5. Send it

Attach `out/deck.pptx` and `out/preview/overview.png` with `attach_file`. In the reply, give:

- the flow of the deck in one or two lines;
- the placeholders that the person must fill;
- the fonts, and that they are free on Google Fonts (PowerPoint uses a fallback font on a computer without them);
- your assumptions.

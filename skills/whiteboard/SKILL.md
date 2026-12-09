---
name: whiteboard
description: "Make a hand-drawn whiteboard (a sketch, a flow, a customer journey, a mind map, a brainstorm) as a Seira whiteboard that people edit with you, as a board in the chat that people can move and save as PNG, or in Coret.id when that app is connected. Use whenever the person asks for a whiteboard, a sketch, coret-coretan, a mind map or a flowchart."
---

# Whiteboard

Follow this guide for this request. It comes before any general creative-process skill. Do not ask questions first and
do not run a brainstorming round: pick sensible defaults, draw the board, and list your assumptions in one or two lines at
the end. A whiteboard is a board people can move things on, not a flat picture. Make the board first; images come from it.

These defaults do not change your tool permissions, the confirmation rules, or what stays private. Ask before you publish or share, as always.
Make a new folder for each task, and keep previews and rendered files in it.

## 1. Pick the home

| The person wants | Use |
|---|---|
| Any board, and the `whiteboard` tool is in your list | The `whiteboard` tool. The board opens beside the chat, people edit it with you, and each write shows in the chat with Undo. |
| A board that people edit outside Seira, and the Coret.id app is connected (its tools are in your list) | Coret.id: make the map or sketch with its tools, then send its share link. |
| Anything else | `board.html`, shown in the chat. |

With the `whiteboard` tool, section 3 still applies. Sections 2, 4, 5 and 6 do not:

- `create` the board, `claim` the area you draw in, then `write` the elements of one step in one write.
- Use `sticky`, `shape`, `text`, `arrow`, `frame` and `table` for the content. Put a doodle in an `image` with `svg`, without `<text>`.
- Each write returns `issues`. Fix overlaps and cut-off text before you reply.
- Write an open question as a `text` with empty `text` and your guess in `hint`.

## 2. One brand for the whole request

Write `brand.json` first: copy `brand.example.json` from the folder named by this skill's `root` and change it. When the
same request also asks for slides, mockups or a video, all of them use this same `brand.json`. The board uses
`fonts.hand` (a handwriting font from Google Fonts, Caveat by default) for everything written on it.

## 3. Let the shape follow the idea

- A flow or a journey: steps from left to right. Start a second row after 6 steps.
- A mind map: the topic in the middle, the branches around it.
- A comparison: two columns.
- Use at most 4 kinds of mark. Red (`alert`) is only for problems: a `mark` circles the step, and a `note` says the
  problem in handwriting, as a question or a fix ("QR di HP yang sama? Beri tombol simpan").
- Keep words short: 2 to 5 words on a step, at most 12 words in a note.
- Add 2 or 3 small doodles (a phone, a cup, a person) as `sketch` elements, so the board feels drawn by hand.
- When questions are open, end with a `sticky` "Pertanyaan terbuka" that holds 1 to 3 questions.

## 4. Build it with board.html

Make a folder, copy `board.html` into it as `index.html`, and copy `serve.mjs` beside it. Replace only the JSON in the
`board-data` block, and put the content of `brand.json` in its `brand`:

```json
{ "title": "Dari iklan sampai berlangganan", "brand": {}, "elements": [
  { "id": "s1", "kind": "box", "n": 1, "text": "Lihat iklan", "sub": "Reels di Instagram" },
  { "id": "s2", "kind": "box", "n": 2, "text": "Buka aplikasi", "sub": "Cari cabang" },
  { "kind": "arrow", "from": "s1", "to": "s2" },
  { "kind": "mark", "target": "s2" },
  { "kind": "note", "target": "s2", "text": "Cabang terdekat di mana?", "dy": -190 }
] }
```

| Kind | Fields | Draws |
|---|---|---|
| `box` | id, text, sub (second line), n (step number), color, x, y | a step card |
| `sticky` | id, text, color, x, y | a sticky note |
| `text` | id, text, size, x, y | free handwriting |
| `arrow` | from, to | a curved arrow between two elements |
| `mark` | target | a red circle around an element |
| `note` | target, text, dx, dy (distance from the centre of the target) | a red handwritten note with a line to the element |
| `sketch` | id, paths (SVG path data in a 100×100 box), w, h, color, x, y | a doodle |

`color` is a colour name from `brand.json`, such as `surface`, `brandSoft` or `accent`. Leave out `x` and `y`, and the
board lays the elements out in rows. People can drag elements (arrows and notes follow), pan, zoom, and press
"Simpan PNG".

## 5. Look at it before you show it

Run `node serve.mjs <folder>` and open the address it prints with your browser tool. Take a screenshot. Look at it and
check for:

- a note or an arrow that runs over a step or over another note: move a note with `dx` and `dy`, a card with `x` and
  `y`;
- text that is cut off, or too small to read at 100%;
- red used for anything that is not a problem;
- a board that reads in the wrong order.

Fix the data and look again. Stop `serve.mjs` when you are done. If you have no browser tool, say in the reply that you
could not look at the board.

## 6. Show and send

- Show the folder in the chat with `show_html` (`path`). The person can move things there.
- When the person asked for a file, attach your screenshot as PNG with `attach_file`.
- Use `publish_page` only when the person asks for a link.
- In the reply, name the problems you marked and the open questions, in one line each.

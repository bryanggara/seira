---
name: app-mockups
description: "Make app or web screen mockups as a clickable page in the chat with show_html: phone frames side by side, buttons that move between screens, and PNG images of each screen when the person wants files. Use whenever the person asks for a mockup, app screens, a wireframe or a UI design."
---

# App mockups

Follow this guide for this request. It comes before any general creative-process skill. Do not ask questions first and
do not run a brainstorming round: pick sensible defaults, build the screens, and list your assumptions in one or two lines
at the end. A mockup is a page the person can click, not a flat picture. Make the page first; images come from it.

These defaults do not change your tool permissions, the confirmation rules, or what stays private. Ask before you publish or share, as always.
Make a new folder for each task, and keep previews and rendered files in it.

## 1. One brand for the whole request

Before you build anything, write `brand.json`: copy `brand.example.json` from the folder named by this skill's `root` and
change it. Use the person's colours, fonts and logo when they give them. When the same request also asks for slides, a
whiteboard or a video, all of them use this same `brand.json`.

## 2. Design the screens

- Phone screens are 390×844. Use 1440×900 for a desktop app or a website, when the person asks for one.
- Show real content: the product name, real labels, the prices from the brief. Use a placeholder such as `[nama cabang]`
  for anything you do not know. Never invent reviews, ratings or user counts.
- No fake status bar (clock, signal, battery). The screen starts with the app.
- One main action on each screen, in the `brand` colour, in the lower third where a thumb reaches it.
- Every button and link is at least 44×44.
- Icons are simple inline SVG line icons in one style. Do not use emoji as icons.
- Mark a payment code, QR code or ID on a mockup as an example ("contoh"). Never put a real one on it.
- When a screen has a state after the action (paid, empty, error), add it as one more screen.
- Text sizes: 28 to 34 for a screen title, 15 to 17 for body text, at least 12 for small print.

## 3. Build it with screens.html

Make a folder, copy `screens.html` into it as `index.html`, and copy `serve.mjs` beside it.

- Set the colour and font tokens in `:root` from `brand.json`, and the Google Fonts link in the head.
- Replace the example screens. Each screen is one `<section class="screen" id="…">` with a short label.
- Link screens with `data-go="<id>"` on a button or link. A click scrolls to that screen and marks it.
- `index.html?screen=<id>` shows one screen alone, for an image of that screen.

## 4. Look at it before you show it

Run `node serve.mjs <folder>` and open the address it prints with your browser tool. Take a screenshot of the whole page,
then one of each screen with `?screen=<id>`. Look at every screenshot and check for:

- text that is cut off or wraps badly, and long words that break the layout;
- buttons under 44×44, or two buttons that compete for the main action;
- low contrast, colours that are not from `brand.json`;
- an empty gap at the bottom of a screen, or content hidden behind the frame.

Click each `data-go` button once to see that it goes to the right screen. Fix the page and look again. Stop `serve.mjs`
when you are done. If you have no browser tool, say in the reply that you could not look at the screens.

## 5. Show and send

- Show the folder in the chat with `show_html` (`path`), titled "<product> · mockup". The person clicks through it there.
- When the person asked for files, also attach the PNG of each screen with `attach_file`.
- Use `publish_page` only when the person asks for a link.
- In the reply, name the screens, what each button does, the placeholders to fill, and your assumptions.

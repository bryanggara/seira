`background.svg` is the macOS install window art (720 × 440 pt). It places `scene.jpg` and draws the two label plates around the `dmg.contents` icon centres in `electron-builder.yml`. After you edit it, run `node build/dmg/render.mjs` to rewrite `build/background.png` and `build/background@2x.png`.

`scene.jpg` is the Seira cast scene from gpt-image-2.6. To make a new scene:

1. Set `SEIRA_IMAGE_CMD` in `brand/.env.local` (see `brand/.env.example`).
2. Run `build/dmg/prompts.sh`. It draws the layout guide with `guide.py` and writes each scene to `build/dmg/raw/`.
3. Save the chosen scene as `scene.jpg` (1536 × 1024).
4. Move the `dmg.contents` icon centres onto the pedestals of the new scene. `background.svg` shows the scene at 1536 / 720 px per pt, shifted up 38 px.
5. Run `node build/dmg/render.mjs`.

Keep the label plates at relative luminance 0.175 to 0.183. Then black labels (Light) and white labels (Dark) both reach 4.5:1.

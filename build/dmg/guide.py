"""Draw raw/guide.png, the layout reference that prompts.sh sends with the scene prompt.

The generator draws 1536 x 1024. render.mjs keeps the band from y = CROP_TOP, 1536 x 939, and scales it
to the 720 x 440 pt window, so 1 pt = 1536 / 720 px. Icon centres come from `dmg.contents` in
electron-builder.yml.
"""

import math
from pathlib import Path

from PIL import Image, ImageDraw

W, H = 1536, 1024
CROP_TOP = 42
PX_PER_PT = W / 720
ICON_PT = 112
ICONS_PT = [(180, 206), (540, 206)]


def pt(x: float, y: float) -> tuple[float, float]:
    return x * PX_PER_PT, CROP_TOP + y * PX_PER_PT


def main() -> None:
    image = Image.new("RGB", (W, H), (58, 40, 110))
    draw = ImageDraw.Draw(image)
    half = ICON_PT / 2 * PX_PER_PT

    portal_x, portal_y = pt(540, 200)
    draw.ellipse([portal_x - 250, portal_y - 250, portal_x + 250, portal_y + 250], outline=(250, 220, 255), width=14)

    left, top = pt(214, 74)
    right, bottom = pt(520, 330)
    draw.arc([left, top, right, bottom], start=215, end=325, fill=(255, 90, 200), width=34)
    cx, cy, rx, ry, end = (left + right) / 2, (top + bottom) / 2, (right - left) / 2, (bottom - top) / 2, math.radians(325)
    ex, ey = cx + rx * math.cos(end), cy + ry * math.sin(end)
    dx, dy = -rx * math.sin(end), ry * math.cos(end)
    length = math.hypot(dx, dy)
    dx, dy = dx / length, dy / length
    draw.polygon([(ex + dx * 60, ey + dy * 60), (ex - dy * 42, ey + dx * 42), (ex + dy * 42, ey - dx * 42)], fill=(255, 90, 200))

    for cx_pt, cy_pt in ICONS_PT:
        cx, cy = pt(cx_pt, cy_pt)
        top = cy + half + 4
        draw.rectangle([cx - 175, top, cx + 175, top + 78], fill=(150, 130, 210))
        draw.ellipse([cx - 175, top + 44, cx + 175, top + 112], fill=(150, 130, 210))
        draw.ellipse([cx - 175, top - 34, cx + 175, top + 34], fill=(245, 245, 250))

    seira_x, seira_y = pt(360, 66)
    draw.ellipse([seira_x - 100, seira_y - 92, seira_x + 100, seira_y + 92], fill=(235, 235, 240))
    for x_pt, y_pt, r in [
        (40, 70, 66), (34, 210, 62), (60, 360, 70), (230, 400, 62), (360, 410, 56), (490, 400, 62),
        (680, 70, 66), (690, 220, 62), (670, 370, 70), (200, 60, 50), (560, 50, 50),
    ]:
        x, y = pt(x_pt, y_pt)
        draw.ellipse([x - r, y - r, x + r, y + r], fill=(200, 200, 210))

    out = Path(__file__).with_name("raw") / "guide.png"
    out.parent.mkdir(exist_ok=True)
    image.save(out)
    print(out.name, image.size)


if __name__ == "__main__":
    main()

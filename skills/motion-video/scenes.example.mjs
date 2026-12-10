const wipe = (h, t, fill) => h.rect({ x: h.tween(t, 0, 0.6, h.W, 0, h.ease.inOut), y: 0, w: h.W, h: h.H, fill });

const drift = (h, t, fill, items) =>
  items.map(([cx, cy, r, speed, phase]) => h.circle({
    cx: cx + Math.sin(t * speed + phase) * 120,
    cy: cy + Math.cos(t * speed * 0.8 + phase) * 160,
    r, fill, opacity: 0.55,
  })).join("");

const hook = {
  start: 0,
  end: 4,
  draw(t, h) {
    const c = h.brand.colors;
    const words = ["Kopi", "tiap", "hari."];
    const title = words.map((word, i) => {
      const at = h.stagger(i, 0.25);
      const y = h.tween(t, at, at + 0.7, 80, 0, h.ease.back);
      return h.text(word, {
        x: h.safe.x + 20, y: 640 + i * 190 + y, size: 190, font: "heading", weight: 700, color: i === 2 ? c.accent : c.onBrand,
        opacity: h.tween(t, at, at + 0.4, 0, 1),
      });
    });
    const cups = Math.round(h.tween(t, 1.6, 3.4, 0, 30, h.ease.inOut));
    return [
      h.rect({ x: 0, y: 0, w: h.W, h: h.H, fill: c.brand }),
      drift(h, t, c.brandSoft, [[900, 500, 260, 1.3, 0], [160, 1250, 200, 1.1, 2], [820, 1500, 150, 1.6, 4]]),
      h.circle({ cx: 800, cy: 420, r: h.tween(t, 0, 0.9, 0, 230, h.ease.back) + Math.sin(t * 3) * 14, fill: c.accent }),
      ...title,
      h.text("Tanpa antre. Tanpa ribet.", { x: h.safe.x + 20, y: 1260, size: 56, color: c.brandSoft, opacity: h.tween(t, 1.0, 1.6, 0, 1) }),
      h.text(`${cups} cup`, { x: h.safe.x + 20, y: 1420, size: 120, font: "heading", weight: 700, color: c.onBrand, opacity: h.tween(t, 1.5, 2.0, 0, 1) }),
      h.text("dalam satu langganan", { x: h.safe.x + 20, y: 1490, size: 48, color: c.brandSoft, opacity: h.tween(t, 1.8, 2.4, 0, 1) }),
    ].join("");
  },
};

const phone = {
  start: 3.6,
  end: 8,
  draw(t, h) {
    const c = h.brand.colors;
    const rise = h.tween(t, 0.3, 1.2, 900, 0, h.ease.back);
    const bob = Math.sin(t * 2.2) * 16 + h.tween(t, 3.3, 4.4, 0, -1100, h.ease.in);
    const tilt = Math.sin(t * 1.4) * 2.5;
    const pressed = t > 2.0 && t < 2.25 ? 0.94 : 1;
    const ripple = h.tween(t, 2.0, 2.7, 0, 1);
    const done = h.tween(t, 2.6, 3.2, 0, 1, h.ease.back);
    const check = h.tween(t, 2.9, 3.5, 0, 1);
    const px = 330, py = 560;
    const screen = [
      h.rect({ x: px + 20, y: py + 20, w: 380, h: 820, rx: 44, fill: c.paper }),
      h.text("Paket Bulanan", { x: px + 50, y: py + 130, size: 40, font: "heading", weight: 700, color: c.ink }),
      h.rect({ x: px + 50, y: py + 170, w: 320, h: 230, rx: 30, fill: c.brand }),
      h.text("30 cup", { x: px + 80, y: py + 290, size: 84, font: "heading", weight: 700, color: c.accent }),
      h.text("Rp149.000", { x: px + 80, y: py + 360, size: 40, color: c.onBrand }),
      h.rect({ x: px + 50, y: py + 440, w: 320, h: 28, rx: 14, fill: c.surface }),
      h.rect({ x: px + 50, y: py + 440, w: 320 * h.tween(t, 1.2, 2.0, 0.1, 0.45, h.ease.inOut), h: 28, rx: 14, fill: c.accent }),
      h.group(`translate(${px + 210} ${py + 640}) scale(${pressed}) translate(-${px + 210} -${py + 640})`, [
        h.rect({ x: px + 50, y: py + 590, w: 320, h: 100, rx: 30, fill: c.accent }),
        h.text("Bayar QRIS", { x: px + 210, y: py + 654, size: 40, weight: 700, color: c.ink, anchor: "middle" }),
      ]),
      h.circle({ cx: px + 250, cy: py + 650, r: 130 * ripple, fill: "none", stroke: c.alert, sw: 8, opacity: ripple > 0 && ripple < 1 ? 1 - ripple : 0 }),
      h.circle({ cx: px + 250, cy: py + 650, r: 26, fill: c.ink, opacity: t > 1.6 && t < 2.3 ? 0.35 : 0 }),
    ];
    const success = done > 0 ? [
      h.rect({ x: px + 20, y: py + 20, w: 380, h: 820, rx: 44, fill: c.brand, opacity: Math.min(1, done) }),
      h.group(`translate(${px + 210} ${py + 400}) scale(${done})`, [
        h.circle({ cx: 0, cy: 0, r: 120, fill: c.accent }),
        h.path({ d: "M-50 4 L-14 40 L54 -34", stroke: c.ink, sw: 20, dash: 200, offset: 200 * (1 - check) }),
      ]),
      h.text("Langganan aktif", { x: px + 210, y: py + 620, size: 48, font: "heading", weight: 700, color: c.onBrand, anchor: "middle", opacity: check }),
    ] : [];
    const burst = Array.from({ length: 12 }, (_, i) => {
      const angle = (i / 12) * Math.PI * 2 + 0.3;
      const reach = h.tween(t, 2.7, 4.4, 0, 560, h.ease.out);
      return h.circle({
        cx: px + 210 + Math.cos(angle) * reach, cy: py + 400 + Math.sin(angle) * reach, r: 22 - reach / 40,
        fill: i % 2 ? c.accent : c.brand, opacity: reach > 0 ? Math.max(0, 1 - reach / 600) : 0,
      });
    });
    return [
      h.rect({ x: 0, y: 0, w: h.W, h: h.H, fill: c.paper }),
      drift(h, t, c.brandSoft, [[160, 700, 150, 1.4, 1], [940, 1300, 190, 1.2, 3], [900, 520, 90, 1.8, 5]]),
      h.text("Pilih paket,", { x: h.safe.x + 20, y: 380, size: 96, font: "heading", weight: 700, color: c.ink, opacity: h.tween(t, 0, 0.5, 0, 1), transform: `translate(0 ${h.tween(t, 0, 0.6, 60, 0)})` }),
      h.text("bayar QRIS.", { x: h.safe.x + 20, y: 490, size: 96, font: "heading", weight: 700, color: c.brand, opacity: h.tween(t, 0.2, 0.7, 0, 1), transform: `translate(0 ${h.tween(t, 0.2, 0.8, 60, 0)})` }),
      h.group(`translate(0 ${rise + bob}) rotate(${tilt} ${px + 210} ${py + 430})`, [
        h.rect({ x: px, y: py, w: 420, h: 860, rx: 64, fill: c.ink }),
        ...screen,
        ...success,
      ]),
      ...burst,
    ].join("");
  },
};

const perks = {
  start: 7.6,
  end: 11.6,
  draw(t, h) {
    const c = h.brand.colors;
    const rows = [["30 cup", "dalam sebulan"], ["QRIS", "bayar dari HP"], ["Tanpa antre", "tunjukkan kode"]];
    const price = Math.round(h.tween(t, 0.4, 2.8, 0, 149, h.ease.inOut));
    const body = rows.map(([title, sub], i) => {
      const at = 0.4 + i;
      const slide = h.tween(t, at, at + 0.7, 700, 0, h.ease.back);
      const y = 520 + i * 250;
      return h.group(`translate(${slide} 0)`, [
        h.rect({ x: h.safe.x, y, w: h.safe.w, h: 200, rx: 40, fill: c.surface }),
        h.circle({ cx: h.safe.x + 100, cy: y + 100, r: 56, fill: c.brand }),
        h.text(String(i + 1), { x: h.safe.x + 100, y: y + 128, size: 80, font: "heading", weight: 700, color: c.accent, anchor: "middle" }),
        h.text(title, { x: h.safe.x + 200, y: y + 98, size: 72, font: "heading", weight: 700, color: c.ink }),
        h.text(sub, { x: h.safe.x + 200, y: y + 156, size: 48, color: c.muted }),
      ]);
    });
    return [
      wipe(h, t, c.paper),
      drift(h, t, c.brandSoft, [[900, 380, 130, 1.5, 1], [140, 1400, 180, 1.2, 2.5]]),
      h.text("Satu harga.", { x: h.safe.x + 20, y: 400, size: 110, font: "heading", weight: 700, color: c.brand, opacity: h.tween(t, 0.6, 1.1, 0, 1) }),
      ...body,
      h.text(`Rp${price}.000`, { x: h.safe.x + 20, y: 1370, size: 150, font: "heading", weight: 700, color: c.ink, opacity: h.tween(t, 0.4, 0.8, 0, 1) }),
      h.text("per bulan", { x: h.safe.x + 20, y: 1440, size: 48, color: c.muted, opacity: h.tween(t, 2.8, 3.3, 0, 1) }),
    ].join("");
  },
};

const closing = {
  start: 11.2,
  end: 15,
  draw(t, h) {
    const c = h.brand.colors;
    const rings = [0, 0.45, 0.9, 1.35].map((offset) => {
      const p = ((t + offset) % 1.8) / 1.8;
      return h.circle({ cx: h.W / 2, cy: 860, r: 140 + p * 760, fill: "none", stroke: c.accent, sw: 28, opacity: (1 - p) * 0.85 });
    });
    const rays = Array.from({ length: 6 }, (_, i) =>
      h.rect({ x: h.W / 2 - 80, y: 860 - 1300, w: 160, h: 2600, fill: c.brandSoft, opacity: 0.14, transform: `rotate(${i * 30 + t * 24} ${h.W / 2} 860)` }));
    const pulse = 1 + Math.sin(t * 6) * 0.07;
    return [
      wipe(h, t, c.brand),
      ...rays,
      ...rings,
      h.circle({ cx: h.W / 2, cy: 860, r: h.tween(t, 0.3, 1.1, 0, 190, h.ease.back), fill: c.accent }),
      h.text("Mulai", { x: h.W / 2, y: 880, size: 76, font: "heading", weight: 700, color: c.ink, anchor: "middle", opacity: h.tween(t, 0.8, 1.2, 0, 1) }),
      h.text("Rp149.000", { x: h.W / 2, y: 1140, size: 140, font: "heading", weight: 700, color: c.onBrand, anchor: "middle", opacity: h.tween(t, 0.9, 1.4, 0, 1), transform: `translate(0 ${h.tween(t, 0.9, 1.6, 80, 0, h.ease.back)})` }),
      h.text("per bulan untuk 30 cup", { x: h.W / 2, y: 1220, size: 48, color: c.brandSoft, anchor: "middle", opacity: h.tween(t, 1.5, 2.0, 0, 1) }),
      h.group(`translate(${h.W / 2} 1360) scale(${h.tween(t, 1.4, 2.0, 0, 1, h.ease.back) * pulse})`, [
        h.rect({ x: -280, y: -62, w: 560, h: 124, rx: 62, fill: c.accent }),
        h.text("Unduh aplikasinya", { x: 0, y: 16, size: 52, weight: 700, color: c.ink, anchor: "middle" }),
      ]),
      h.text(h.brand.logoText, { x: h.W / 2, y: 1470, size: 48, font: "heading", weight: 700, color: c.brandSoft, anchor: "middle", opacity: h.tween(t, 2.2, 2.8, 0, 1) }),
    ].join("");
  },
};

export default { width: 1080, height: 1920, fps: 30, duration: 15, brand: "brand.example.json", scenes: [hook, phone, perks, closing] };

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BOT_HTML_CDNS } from "../shared/app-frame/csp.ts";
import { loadBundledSkills, selectBundledSkills } from "./skill-library.ts";

const BRIEF = `Kedai "Kopi Contoh" adalah kedai kopi kecil di Malang dengan 2 cabang.
Mereka mau meluncurkan langganan kopi bulanan "Contoh Pass": Rp149.000 per bulan untuk 30 cup.
Pelanggan memesan lewat aplikasi HP milik Kopi Contoh dan membayar dengan QRIS.

Buat 4 hasil ini, semuanya dalam Bahasa Indonesia dan dengan identitas visual yang sama (warna, font, logo teks):

1. **Presentasi (PPT)** 7 slide untuk pitch ke calon investor lokal:
   masalah, solusi, cara kerja langganan, ukuran pasar (beri label "angka contoh"), model bisnis, rencana 6 bulan, ajakan.
2. **Mockup** 2 layar aplikasi HP: layar beranda langganan Contoh Pass dan layar bayar QRIS.
3. **Whiteboard coret-coretan**: alur pelanggan dari melihat iklan sampai berlangganan.
   Tandai 3 titik masalah dengan coretan merah dan catatan tangan.
4. **Video motion** promo 15 detik, vertikal 9:16, untuk Instagram Reels.

Kalau satu hasil tidak bisa kamu buat, katakan alasannya dan lanjutkan hasil yang lain.
Kirim link atau berkas setiap hasil saat selesai.`;

const CASES: Record<string, { mount: string[]; skip: string[]; templates: string[] }> = {
  presentations: {
    mount: [
      "Make a presentation about our launch", "I need a pitch deck for investors", "Build a slide deck for Monday",
      "Create 7 slides about our roadmap", "Export it as a pptx", "Can you make a PowerPoint?", "Put the numbers in a ppt deck",
      "Buat presentasi untuk investor", "Bikin ppt tentang produk kami", "Tolong buat salindia penjualan",
      "Buat slide untuk rapat", "Saya butuh pitch deck", "Bikin file ppt 7 slide",
    ],
    skip: [
      "book an appointment for Friday", "my appt is at 4pm", "the carousel slider is stuck", "ask the presenter about the pit", "print this receipt",
    ],
    templates: ["deck.mjs", "deck.example.json"],
  },
  "app-mockups": {
    mount: [
      "Design a mockup of the checkout screen", "Make a mock-up of our app", "I need app screens for onboarding",
      "Draw a wireframe of the home page", "A clickable prototype of the signup flow", "An app mockup for a coffee shop",
      "Buat mockup aplikasi kopi", "Gambar layar aplikasi untuk pembayaran", "Bikin layar hp untuk beranda",
      "Desain ui halaman login", "Buat prototipe aplikasi", "Tampilan aplikasi untuk pelanggan",
    ],
    skip: [
      "the volume slider is broken", "mock the fetch call in the unit test", "fix prototype pollution in the parser",
      "the screen reader skips the label", "build the project and run tests",
    ],
    templates: ["screens.html", "serve.mjs"],
  },
  whiteboard: {
    mount: [
      "Draw a whiteboard of our funnel", "Make a mind map of the plan", "A flowchart of the signup", "Sketch out the customer journey",
      "Map the user journey on a white board", "Make a rough sketch of the layout",
      "Buat whiteboard coret-coretan alur", "Gambar peta pikiran", "Buat diagram alur pendaftaran",
      "Bikin papan tulis untuk rapat", "Gambar alur pelanggan", "Bikin sketsa tampilan",
    ],
    skip: [
      "those sketchy numbers again", "a sketchy offer from the vendor", "the secret key is rotated", "write a white paper about it", "my board meeting is at nine",
    ],
    templates: ["board.html", "serve.mjs"],
  },
  "motion-video": {
    mount: [
      "Make a promo video for Reels", "Create a motion graphic intro", "An animated video of our logo",
      "Explainer video about the app", "A short video for Instagram", "Make a 9:16 video",
      "Buat video promo 15 detik", "Bikin video animasi", "Buat animasi logo", "Video pendek untuk reels", "Bikin video 9:16",
    ],
    skip: [
      "a promotion for our staff", "an animated discussion at lunch", "the motion to approve the budget passed",
      "send me the video of the meeting", "emotion is hard to explain",
    ],
    templates: ["film.mjs", "scenes.example.mjs"],
  },
};

const ROOT = join(process.cwd(), "skills");
const skills = loadBundledSkills(ROOT);
const idsOf = (text: string) => selectBundledSkills(text, [], skills).map((skill) => skill.manifest.id);

describe.each(Object.entries(CASES))("bundled %s skill", (id, { mount, skip, templates }) => {
  const guide = skills.find((skill) => skill.manifest.id === id)?.instructions ?? "";

  it("mounts for its own requests in English and Indonesian", () => {
    for (const text of mount) expect(idsOf(text), text).toContain(id);
  });

  it("stays out of turns that only use a near word", () => {
    for (const text of ["book an appointment for Friday", "a promotion for our staff", "the volume slider is broken", "those sketchy numbers again", "please review this paragraph", ...skip]) {
      expect(idsOf(text), text).not.toContain(id);
    }
  });

  it("keeps the guide short, plain, and tied to brand.json and its templates", () => {
    expect(guide.length, "SKILL.md exists").toBeGreaterThan(0);
    expect(guide.split("\n").length).toBeLessThanOrEqual(110);
    expect(guide).toContain("brand.json");
    for (const file of templates) expect(guide, file).toContain(file);
    expect(guide).toContain("Do not ask");
    expect(guide).toContain("Look at");
    expect(guide).not.toMatch(/\b(engines?|servers?)\b/i);
  });

  it("ships its templates and a brand example", () => {
    for (const file of [...templates, "brand.example.json"]) expect(readFileSync(join(ROOT, id, file), "utf8").length, file).toBeGreaterThan(0);
    const brand = JSON.parse(readFileSync(join(ROOT, id, "brand.example.json"), "utf8"));
    expect(Object.keys(brand.colors).sort()).toEqual(["accent", "alert", "brand", "brandSoft", "ink", "muted", "onBrand", "paper", "surface"]);
    expect(Object.keys(brand.fonts).sort()).toEqual(["body", "hand", "heading"]);
  });
});

describe("design skills together", () => {
  it("mounts all four for the combined coffee shop brief", () => {
    const ids = idsOf(BRIEF);
    for (const id of Object.keys(CASES)) expect(ids, id).toContain(id);
  });

  it("keeps one brand.json format across the four templates", () => {
    const [first, ...rest] = Object.keys(CASES).map((id) => readFileSync(join(ROOT, id, "brand.example.json"), "utf8"));
    for (const other of rest) expect(other).toBe(first);
  });

  it("loads page scripts only from the allowed CDNs with exact versions", () => {
    const allowed: string[] = [...BOT_HTML_CDNS, "https://fonts.googleapis.com", "https://fonts.gstatic.com"];
    for (const file of ["app-mockups/screens.html", "whiteboard/board.html"]) {
      const text = readFileSync(join(ROOT, file), "utf8");
      const urls = [...text.matchAll(/https:\/\/[^\s"'`)<>]+/g)].map((match) => new URL(match[0]));
      expect(urls.length, file).toBeGreaterThan(0);
      for (const url of urls) {
        expect(allowed, url.href).toContain(url.origin);
        if (url.pathname.startsWith("/npm/")) expect(url.pathname, url.href).toMatch(/^\/npm\/(@[\w-]+\/)?[\w.-]+@\d+\.\d+\.\d+\//);
        if (url.hostname === "cdnjs.cloudflare.com") expect(url.pathname, url.href).toMatch(/^\/ajax\/libs\/[\w.-]+\/\d+\.\d+\.\d+\//);
      }
    }
  });

  it("names exact versions in the install line of each node template", () => {
    for (const file of ["presentations/deck.mjs", "motion-video/film.mjs"]) {
      const line = readFileSync(join(ROOT, file), "utf8").match(/npm install ([^"`\n]+)/)?.[1] ?? "";
      const packages = line.trim().split(/\s+/);
      expect(packages.length, file).toBeGreaterThan(1);
      for (const pkg of packages) expect(pkg, `${file} ${pkg}`).toMatch(/^(@[\w-]+\/)?[\w.-]+@\d+\.\d+\.\d+$/);
    }
  });

  it("gives the same install line in each guide as in its node template", () => {
    for (const [id, file] of [["presentations", "deck.mjs"], ["motion-video", "film.mjs"]]) {
      const line = readFileSync(join(ROOT, id, file), "utf8").match(/npm install [^"`\n]+/)?.[0] ?? "";
      expect(line.length, file).toBeGreaterThan(0);
      expect(skills.find((skill) => skill.manifest.id === id)?.instructions, id).toContain(line);
    }
  });

  it("keeps the shared page server identical in both folders", () => {
    expect(readFileSync(join(ROOT, "app-mockups", "serve.mjs"), "utf8")).toBe(readFileSync(join(ROOT, "whiteboard", "serve.mjs"), "utf8"));
  });
});

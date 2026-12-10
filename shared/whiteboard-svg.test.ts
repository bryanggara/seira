import { describe, expect, it } from "vitest";

import { sanitizeBoardSvg } from "./whiteboard-svg.ts";
import { WHITEBOARD_LIMITS } from "./whiteboard.ts";

const wrap = (inner: string, attrs = "") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"${attrs}>${inner}</svg>`;
const refused = (svg: string) => {
  const result = sanitizeBoardSvg(svg);
  expect(result.ok, svg).toBe(false);
  return result.ok ? "" : result.reason;
};

describe("sanitizeBoardSvg: valid drawings", () => {
  const doodle = `<?xml version="1.0"?>
<!-- a doodle -->
<svg viewBox='0 0 120 80' width="120" height="80">
  <title>Smile &amp; wave</title>
  <defs>
    <linearGradient id="g1" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="120" y2="0">
      <stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff" stop-opacity="0.5"/>
    </linearGradient>
    <clipPath id="c1"><rect x="0" y="0" width="100" height="60"/></clipPath>
    <symbol id="dot"><circle cx="5" cy="5" r="5"/></symbol>
  </defs>
  <g fill="url(#g1)" stroke="#222" stroke-width="2" clip-path="url(#c1)" transform="translate(4 4) rotate(5)">
    <path d="M10 10 L50 40 Q 60 70 90 20 Z" fill-rule="evenodd"/>
    <ellipse cx="60" cy="40" rx="20" ry="10" opacity="0.8"/>
    <polyline points="0,0 10,10 20,0" stroke-dasharray="4 2" stroke-linecap="round" stroke-linejoin="round"/>
    <polygon points="0,0 5,5 0,10" fill-opacity="0.4" stroke-opacity="0.9"/>
    <line x1="0" y1="0" x2="9" y2="9"/>
  </g>
  <use xlink:href="#dot" x="80" y="60"/>
</svg>`;

  it("rebuilds a canonical svg", () => {
    const result = sanitizeBoardSvg(doodle);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.svg).not.toBe(doodle);
    expect(result.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80" width="120" height="80">')).toBe(true);
    expect(result.svg).toContain("<title>Smile &amp; wave</title>");
    expect(result.svg).toContain('<use href="#dot" x="80" y="60"/>');
    expect(result.svg).toContain('fill="url(#g1)"');
    expect(result.svg).not.toContain("<?xml");
    expect(result.svg).not.toContain("<!--");
    expect(result.svg).not.toContain("xlink");
  });

  it("is stable when it runs twice", () => {
    const once = sanitizeBoardSvg(doodle);
    expect(once.ok).toBe(true);
    if (!once.ok) return;
    const twice = sanitizeBoardSvg(once.svg);
    expect(twice).toEqual(once);
  });

  it("accepts href on use", () => {
    const result = sanitizeBoardSvg(wrap('<defs><symbol id="a"><rect width="1" height="1"/></symbol></defs><use href="#a"/>'));
    expect(result.ok).toBe(true);
  });

  it("escapes attribute values on output", () => {
    const result = sanitizeBoardSvg(wrap('<g id="a.b-c_d:e"/>'));
    expect(result).toEqual({ ok: true, svg: expect.stringContaining('id="a.b-c_d:e"') });
  });
});

describe("sanitizeBoardSvg: refusals", () => {
  it("refuses script", () => {
    expect(refused(wrap("<script>alert(1)</script>"))).toContain("script");
    expect(refused(wrap("<SCRIPT>alert(1)</SCRIPT>"))).toContain("SCRIPT");
  });

  it("refuses foreignObject, text, tspan, textPath, image, a and style", () => {
    for (const tag of ["foreignObject", "text", "tspan", "textPath", "image", "a", "style"]) {
      expect(refused(wrap(`<${tag}></${tag}>`)), tag).toContain(tag);
    }
  });

  it("refuses animation elements and any other element", () => {
    for (const tag of ["animate", "animateTransform", "animateMotion", "set", "filter", "pattern", "marker", "iframe", "video"]) {
      expect(refused(wrap(`<${tag}/>`)), tag).toContain(tag);
    }
  });

  it("refuses event attributes", () => {
    refused(wrap('<rect onload="x()" width="1" height="1"/>'));
    refused(wrap('<rect onclick="x()" width="1" height="1"/>'));
    refused(wrap('<rect ONMOUSEOVER="x()" width="1" height="1"/>'));
    refused(wrap("", ' onload="x()"'));
  });

  it("refuses an attribute that is not on the list", () => {
    expect(refused(wrap('<rect style="fill:red" width="1" height="1"/>'))).toContain("style");
    refused(wrap('<rect class="a" width="1" height="1"/>'));
    refused(wrap('<rect data-x="1" width="1" height="1"/>'));
    refused(wrap('<rect filter="url(#f)" width="1" height="1"/>'));
    refused(wrap('<g xmlns:xlink="http://www.w3.org/1999/xlink"/>'));
  });

  it("refuses href outside use, and any link that leaves the drawing", () => {
    refused(wrap('<rect href="#a" width="1" height="1"/>'));
    refused(wrap('<path xlink:href="#a" d="M0 0"/>'));
    refused(wrap('<use href="https://example.test/a.svg#x"/>'));
    refused(wrap('<use href="data:image/svg+xml;base64,AAAA"/>'));
    refused(wrap('<use href="javascript:alert(1)"/>'));
    refused(wrap('<use href="#a" xlink:href="#b"/>'));
  });

  it("refuses url() other than url(#id)", () => {
    refused(wrap('<rect fill="url(https://example.test/x.png)" width="1" height="1"/>'));
    refused(wrap('<rect fill="url(data:image/png;base64,AAAA)" width="1" height="1"/>'));
    refused(wrap('<rect fill="URL (#a) red" width="1" height="1"/>'));
    refused(wrap('<rect id="url(#a)" width="1" height="1"/>'));
    refused(wrap('<rect fill="url(#a) url(https://x.test/)" width="1" height="1"/>'));
    expect(sanitizeBoardSvg(wrap('<defs><linearGradient id="a"/></defs><rect fill="url(#a)" width="1" height="1"/>')).ok).toBe(true);
  });

  it("refuses javascript: anywhere", () => {
    refused(wrap('<rect fill="javascript:alert(1)" width="1" height="1"/>'));
    refused(wrap("<title>JavaScript:alert(1)</title>"));
    refused(wrap("<!-- javascript:x -->"));
    refused(wrap('<rect fill="java&#115;cript:x" width="1" height="1"/>'));
    refused(wrap('<rect fill="java\nscript:x" width="1" height="1"/>'));
  });

  it("refuses DOCTYPE, ENTITY, CDATA and processing instructions", () => {
    expect(refused('<!DOCTYPE svg PUBLIC "x" "y"><svg xmlns="http://www.w3.org/2000/svg"/>')).toContain("DOCTYPE");
    refused('<!DOCTYPE svg [<!ENTITY a "b">]><svg xmlns="http://www.w3.org/2000/svg"/>');
    refused(wrap("<title><![CDATA[x]]></title>"));
    refused(wrap('<?xml-stylesheet href="a.css"?>'));
    refused(`<?php echo 1; ?>${wrap("")}`);
    refused(wrap("<title>&custom;</title>"));
    refused(wrap('<rect width="&lt;" height="1"/>'));
  });

  it("refuses a root that is not svg, and more than one root", () => {
    refused('<g xmlns="http://www.w3.org/2000/svg"/>');
    refused(`${wrap("")}${wrap("")}`);
    refused("");
    refused("not svg at all");
    refused(`${wrap("")}trailing`);
  });

  it("refuses a wrong xmlns", () => {
    refused('<svg xmlns="http://example.test/ns"/>');
  });

  it("refuses broken markup", () => {
    refused("<svg");
    refused(wrap("<g>"));
    refused(wrap("<g></rect>"));
    refused(wrap('<rect width=1 height="1"/>'));
    refused(wrap('<rect width="1"height="1"/>'));
    refused(wrap('<rect width="1" width="2"/>'));
    refused(wrap("<!-- open"));
    refused(wrap("stray text"));
  });

  it("refuses a drawing that is too deep or has too many elements", () => {
    refused(wrap("<g>".repeat(40) + "</g>".repeat(40)));
    refused(wrap("<g/>".repeat(5_100)));
  });

  it("refuses a drawing over the byte limit", () => {
    const big = wrap(`<path d="${"M0 0 ".repeat(WHITEBOARD_LIMITS.svgBytes / 5)}"/>`);
    expect(refused(big)).toContain("large");
    const wide = wrap(`<title>${"é".repeat(WHITEBOARD_LIMITS.svgBytes / 2 + 1)}</title>`);
    expect(refused(wide)).toContain("large");
  });

  it("never returns the input string", () => {
    const input = `<!-- c -->${wrap("<path d='M0 0 L5 5'/>")}`;
    const result = sanitizeBoardSvg(input);
    expect(result.ok).toBe(true);
    expect(result.ok && result.svg === input).toBe(false);
  });

  it("refuses a use chain that expands to billions of nodes", () => {
    let defs = '<g id="l0"><rect width="1" height="1"/></g>';
    for (let i = 1; i <= 40; i += 1) defs += `<g id="l${i}"><use href="#l${i - 1}"/><use href="#l${i - 1}"/></g>`;
    const reason = refused(wrap(`<defs>${defs}</defs><use href="#l40"/>`));
    expect(reason).toContain("too many nodes");
  });

  it("refuses a use that refers to itself or to a loop", () => {
    expect(refused(wrap('<g id="a"><use href="#a"/></g>'))).toContain("itself");
    expect(refused(wrap('<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g>'))).toContain("itself");
    refused(wrap('<use id="u" href="#u"/>'));
  });

  it("refuses a repeated id and accepts a small use tree", () => {
    expect(refused(wrap('<g id="a"/><g id="a"/>'))).toContain("twice");
    expect(sanitizeBoardSvg(wrap('<defs><g id="a"><rect width="1" height="1"/></g></defs><use href="#a"/><use href="#a"/>')).ok).toBe(true);
  });

  it("refuses a mask chain that expands to billions of nodes", () => {
    let defs = '<mask id="m0"><rect width="1" height="1"/></mask>';
    for (let i = 1; i <= 40; i += 1) defs += `<mask id="m${i}"><rect mask="url(#m${i - 1})" width="1" height="1"/><rect mask="url(#m${i - 1})" width="1" height="1"/></mask>`;
    expect(refused(wrap(`<defs>${defs}</defs><rect mask="url(#m40)" width="1" height="1"/>`))).toContain("too many nodes");
  });

  it("refuses a chain through fill, stroke and clip-path", () => {
    let defs = '<clipPath id="c0"><rect width="1" height="1"/></clipPath>';
    for (let i = 1; i <= 40; i += 1) {
      defs += `<clipPath id="c${i}"><rect clip-path="url(#c${i - 1})" fill="url(#c${i - 1})" width="1" height="1"/><rect stroke="url(#c${i - 1})" clip-path="url(#c${i - 1})" width="1" height="1"/></clipPath>`;
    }
    expect(refused(wrap(`<defs>${defs}</defs><rect clip-path="url(#c40)" width="1" height="1"/>`))).toContain("too many nodes");
  });

  it("refuses a clip-path loop", () => {
    expect(refused(wrap('<clipPath id="a"><rect clip-path="url(#b)" width="1" height="1"/></clipPath><clipPath id="b"><rect clip-path="url(#a)" width="1" height="1"/></clipPath>'))).toContain("itself");
    expect(refused(wrap('<clipPath id="a" clip-path="url(#a)"/>'))).toContain("itself");
  });

  it("refuses a url() that names an id that does not exist", () => {
    expect(refused(wrap('<rect fill="url(#nope)" width="1" height="1"/>'))).toContain("does not exist");
    expect(refused(wrap('<rect mask="url(#nope)" width="1" height="1"/>'))).toContain("does not exist");
  });
});

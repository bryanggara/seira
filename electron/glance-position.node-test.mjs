import assert from "node:assert/strict";
import test from "node:test";
import { GLANCE_SNAP_PX, boundsAt, positionFromDrop, validPosition, visorArea } from "./glance-position.mjs";

const display = { id: 7, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const size = { width: 200, height: 40 };

test("validPosition keeps a well-formed spot and drops anything else", () => {
  assert.deepEqual(validPosition({ display: 7, side: "left", x: 8.4, end: "top", y: 120 }), { display: 7, side: "left", x: 8, end: "top", y: 120 });
  assert.equal(validPosition(null), null);
  assert.equal(validPosition([]), null);
  assert.equal(validPosition({ display: "7", side: "left", x: 8, end: "top", y: 8 }), null);
  assert.equal(validPosition({ display: 7, side: "centre", x: 8, end: "top", y: 8 }), null);
  assert.equal(validPosition({ display: 7, side: "left", x: 8, end: "up", y: 8 }), null);
  assert.equal(validPosition({ display: 7, side: "left", x: -1, end: "top", y: 8 }), null);
  assert.equal(validPosition({ display: 7, side: "left", x: 8, end: "top", y: Infinity }), null);
  assert.equal(validPosition({ display: 7, side: "left", x: 8, end: "top", y: 1e9 }), null);
});

test("a drop near an edge snaps to it, a gap off the edge", () => {
  const near = GLANCE_SNAP_PX - 4;
  assert.deepEqual(positionFromDrop({ x: near, y: 400, ...size }, display), { display: 7, side: "left", x: 8, end: "top", y: 400 });
  assert.deepEqual(positionFromDrop({ x: 1920 - 200 - near, y: 400, ...size }, display), { display: 7, side: "right", x: 8, end: "top", y: 400 });
  assert.deepEqual(positionFromDrop({ x: 900, y: near, ...size }, display), { display: 7, side: "middle", x: 1000, end: "top", y: 8 });
  assert.deepEqual(positionFromDrop({ x: 900, y: 1040 - 40 - near, ...size }, display), { display: 7, side: "middle", x: 1000, end: "bottom", y: 8 });
  assert.deepEqual(positionFromDrop({ x: 2, y: 3, ...size }, display, { gap: 12 }), { display: 7, side: "left", x: 12, end: "top", y: 12 });
});

test("a drop away from the edges keeps the visor's centre and the edge of the half it is in", () => {
  assert.deepEqual(positionFromDrop({ x: 500, y: 300, ...size }, display), { display: 7, side: "middle", x: 600, end: "top", y: 300 });
  assert.deepEqual(positionFromDrop({ x: 500, y: 700, ...size }, display), { display: 7, side: "middle", x: 600, end: "bottom", y: 300 });
});

test("a drop past the work area lands inside it and snaps", () => {
  assert.deepEqual(positionFromDrop({ x: -300, y: -50, ...size }, display), { display: 7, side: "left", x: 8, end: "top", y: 8 });
  assert.deepEqual(positionFromDrop({ x: 5000, y: 5000, ...size }, display), { display: 7, side: "right", x: 8, end: "bottom", y: 8 });
});

test("the visor at a saved spot stays where it was dropped, and grows away from the edge it keeps", () => {
  const area = visorArea(display);
  const spot = positionFromDrop({ x: 500, y: 700, ...size }, display);
  assert.deepEqual(boundsAt(spot, area, size), { x: 500, y: 700, width: 200, height: 40 });
  assert.deepEqual(boundsAt(spot, area, { width: 380, height: 300 }), { x: 410, y: 440, width: 380, height: 300 });
  const right = { display: 7, side: "right", x: 8, end: "top", y: 8 };
  assert.deepEqual(boundsAt(right, area, size), { x: 1712, y: 8, width: 200, height: 40 });
  assert.deepEqual(boundsAt(right, area, { width: 380, height: 300 }), { x: 1532, y: 8, width: 380, height: 300 });
});

test("a visor that grows past the work area is kept inside it", () => {
  const area = visorArea(display);
  assert.deepEqual(boundsAt({ display: 7, side: "middle", x: 20, end: "bottom", y: 8 }, area, { width: 380, height: 520 }), { x: 0, y: 512, width: 380, height: 520 });
  assert.deepEqual(boundsAt({ display: 7, side: "middle", x: 1910, end: "top", y: 1000 }, area, { width: 380, height: 300 }), { x: 1540, y: 740, width: 380, height: 300 });
});

test("a spot that does not exist on a smaller work area gives null, so the visor goes back to its default", () => {
  const small = visorArea({ ...display, workArea: { x: 0, y: 0, width: 1280, height: 680 } });
  assert.equal(boundsAt({ display: 7, side: "middle", x: 1600, end: "top", y: 300 }, small, size), null);
  assert.equal(boundsAt({ display: 7, side: "left", x: 8, end: "bottom", y: 900 }, small, size), null);
  assert.notEqual(boundsAt({ display: 7, side: "left", x: 8, end: "bottom", y: 8 }, small, size), null);
});

test("a visor wider or taller than the work area gives null, and one that fits is kept inside it", () => {
  const narrow = { x: 1920, y: 0, width: 300, height: 550 };
  const right = { display: 2, side: "right", x: 8, end: "bottom", y: 8 };
  assert.equal(boundsAt(right, narrow, { width: 380, height: 300 }), null);
  assert.equal(boundsAt(right, narrow, { width: 250, height: 560 }), null);
  assert.equal(boundsAt(right, narrow, { width: 300.6, height: 40 }), null, "measured after rounding");
  assert.deepEqual(boundsAt(right, narrow, { width: 250, height: 300 }), { x: 1962, y: 242, width: 250, height: 300 });
  assert.deepEqual(boundsAt(right, narrow, { width: 300.4, height: 550 }), { x: 1920, y: 0, width: 300, height: 550 });
});

test("visorArea keeps a top panel the work area misses, and never double-counts a real one", () => {
  const wrong = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
  assert.deepEqual(visorArea(wrong, 35), { x: 0, y: 35, width: 1920, height: 1045 });
  const real = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 30, width: 1920, height: 1050 } };
  assert.deepEqual(visorArea(real, 10), { x: 0, y: 30, width: 1920, height: 1050 });
  assert.deepEqual(positionFromDrop({ x: 900, y: 0, ...size }, wrong, { topInset: 35 }), { display: 1, side: "middle", x: 1000, end: "top", y: 8 });
});

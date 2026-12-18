import { test } from "node:test";
import assert from "node:assert/strict";
import * as T from "../shared/timeline.js";

function project() {
  let p = T.createProject("t");
  p.settings.fps = 30;
  p.media.push({ id: "m1", name: "a.mp4", duration: 20, hasVideo: true, hasAudio: true });
  p.media.push({ id: "m2", name: "b.wav", duration: 10, hasVideo: false, hasAudio: true });
  p = T.appendMedia(p, "m1");
  return p;
}
const spans = (p, track) => T.clipsOnTrack(p, track).map((c) => [+c.start.toFixed(3), +T.clipEnd(c).toFixed(3), +c.in.toFixed(3)]);

test("appendMedia places clips end to end", () => {
  let p = project();
  p = T.appendMedia(p, "m1", "V1", 2, 5);
  assert.deepEqual(spans(p, "V1"), [[0, 20, 0], [20, 23, 2]]);
  assert.equal(T.timelineDuration(p), 23);
});

test("splitAt splits only clips spanning the time", () => {
  const p = T.splitAt(project(), 7);
  assert.deepEqual(spans(p, "V1"), [[0, 7, 0], [7, 20, 7]]);
  assert.equal(T.splitAt(p, 7).clips.length, 2, "splitting at an existing edit is a no-op");
});

test("ripple delete ranges refer to the original timeline", () => {
  let p = project();
  p = T.applyOperation(p, { op: "ripple_delete_ranges", ranges: [{ start: 2, end: 4 }, { start: 10, end: 11 }] });
  assert.deepEqual(spans(p, "V1"), [[0, 2, 0], [2, 8, 4], [8, 17, 11]]);
  assert.equal(T.timelineDuration(p), 17);
});

test("overlapping ripple ranges are merged", () => {
  const p = T.deleteRanges(project(), [[5, 8], [7, 9], [1, 2]]);
  assert.equal(T.timelineDuration(p), 20 - 1 - 4);
});

test("track-scoped ripple delete leaves other tracks alone", () => {
  let p = project();
  p = T.applyOperation(p, { op: "add_text", start: 0, end: 6, text: "hi", position: "bottom" });
  p = T.deleteRange(p, 2, 4, { ripple: true, trackIds: ["V1"] });
  assert.deepEqual(spans(p, "T1"), [[0, 6, 0]], "title must not be split or shifted");
  assert.equal(T.timelineDuration(p), 18);
});

test("lift leaves a gap", () => {
  const p = T.applyOperation(project(), { op: "lift_range", start: 5, end: 6, trackIds: null });
  assert.deepEqual(spans(p, "V1"), [[0, 5, 0], [6, 20, 6]]);
});

test("placeClip overwrites what is underneath", () => {
  let p = project();
  p = T.placeClip(p, { trackId: "V1", mediaId: "m1", start: 5, in: 0, out: 2 });
  assert.deepEqual(spans(p, "V1"), [[0, 5, 0], [5, 7, 0], [7, 20, 7]]);
});

test("moveClip refuses mismatched track kinds", () => {
  const p = project();
  assert.throws(() => T.moveClip(p, p.clips[0].id, 0, "A1"));
});

test("trimClip clamps to media duration", () => {
  const p = project();
  const q = T.trimClip(p, p.clips[0].id, 2, 50);
  assert.equal(q.clips[0].in, 2);
  assert.equal(q.clips[0].out, 20);
});

test("insert_media with start null appends", () => {
  let p = project();
  p = T.applyOperation(p, { op: "clear_timeline", trackId: null });
  p = T.applyOperation(p, { op: "insert_media", mediaId: "m1", sourceIn: 3, sourceOut: 5, start: null, trackId: null });
  p = T.applyOperation(p, { op: "insert_media", mediaId: "m1", sourceIn: 10, sourceOut: 12.5, start: null, trackId: null });
  assert.deepEqual(spans(p, "V1"), [[0, 2, 3], [2, 4.5, 10]]);
  p = T.applyOperation(p, { op: "insert_media", mediaId: "m2", sourceIn: 0, sourceOut: 4, start: null, trackId: null });
  assert.deepEqual(spans(p, "A1"), [[0, 4, 0]]);
});

test("applyOperations reports the failing op and keeps earlier ones", () => {
  const r = T.applyOperations(project(), [
    { op: "split", time: 4 },
    { op: "delete_clip", clipId: "nope", ripple: false },
    { op: "insert_media", mediaId: "missing", sourceIn: 0, sourceOut: 1 },
  ]);
  assert.deepEqual(r.applied, [0]);
  assert.match(r.error, /Operation 2 \(delete_clip\): No clip with id nope/);
  assert.equal(r.project.clips.length, 2);
  const r2 = T.applyOperations(project(), [{ op: "insert_media", mediaId: "missing", sourceIn: 0, sourceOut: 1 }]);
  assert.match(r2.error, /Unknown media/);
});

test("set_format rounds to even sizes", () => {
  const p = T.applyOperation(project(), { op: "set_format", width: 1081, height: 1919, fps: null });
  assert.equal(p.settings.width % 2, 0);
  assert.equal(p.settings.height % 2, 0);
});

test("mapSourceIntervals maps silences onto the timeline", () => {
  let p = project();
  p = T.deleteRanges(p, [[2, 4]]);
  const mapped = T.mapSourceIntervals(p, "m1", [{ start: 1, end: 3 }, { start: 10, end: 11 }]);
  assert.deepEqual(mapped.map((m) => [m.start, m.end]), [[1, 2], [8, 9]]);
});

test("operations never mutate their input", () => {
  const p = project();
  const before = JSON.stringify(p);
  T.applyOperations(p, [
    { op: "split", time: 3 },
    { op: "ripple_delete_ranges", ranges: [{ start: 1, end: 2 }] },
    { op: "add_marker", time: 1, label: "x" },
  ]);
  assert.equal(JSON.stringify(p), before);
});

test("formatTimecode", () => {
  assert.equal(T.formatTimecode(3661.5, 30), "01:01:01:15");
});

// ---- effects, speed, freeze, sounds --------------------------------------------

test("slow_motion stretches a range and pushes later material", () => {
  let p = project();
  p = T.applyOperation(p, { op: "add_text", start: 15, end: 16, text: "later", position: "bottom" });
  p = T.applyOperation(p, { op: "slow_motion", start: 4, end: 6, speed: 0.5 });
  assert.deepEqual(spans(p, "V1"), [[0, 4, 0], [4, 8, 4], [8, 22, 6]]);
  assert.equal(T.clipsOnTrack(p, "V1")[1].speed, 0.5);
  assert.deepEqual(spans(p, "T1"), [[17, 18, 0]], "titles after the slow-mo shift by the added time");
  // Source times map correctly through the slowed clip.
  assert.deepEqual(T.mapSourcePoint(p, "m1", 5), [6]);
  assert.equal(T.srcAt(T.clipsOnTrack(p, "V1")[1], 6), 5);
});

test("speeding up pulls later material left", () => {
  let p = project();
  p = T.splitAt(p, 10);
  const first = T.clipsOnTrack(p, "V1")[0];
  p = T.applyOperation(p, { op: "set_clip_speed", clipId: first.id, speed: 2 });
  assert.deepEqual(spans(p, "V1"), [[0, 5, 0], [5, 15, 10]]);
});

test("freeze_frame inserts a held frame and shifts the rest", () => {
  let p = project();
  p = T.applyOperation(p, { op: "freeze_frame", time: 5, duration: 1.5 });
  const v1 = T.clipsOnTrack(p, "V1");
  assert.deepEqual(v1.map((c) => [c.start, +T.clipEnd(c).toFixed(3)]), [[0, 5], [5, 6.5], [6.5, 21.5]]);
  assert.equal(v1[1].hold, true);
  assert.equal(v1[1].holdAt, 5);
  assert.equal(T.timelineDuration(p), 21.5);
});

test("add_effect stacks on free effects tracks", () => {
  let p = project();
  p = T.applyOperation(p, { op: "add_effect", type: "zoom", start: 2, end: 4, intensity: 0 });
  p = T.applyOperation(p, { op: "add_effect", type: "Flash", start: 3, end: 3.4, intensity: 0.9 });
  const fx = p.clips.filter((c) => c.effect);
  assert.equal(fx.length, 2);
  assert.notEqual(fx[0].trackId, fx[1].trackId);
  assert.equal(fx[0].effect.intensity, T.EFFECT_TYPES.zoom.intensity, "0 means default");
  assert.equal(fx[1].effect.type, "flash");
  assert.throws(() => T.applyOperation(p, { op: "add_effect", type: "explode", start: 1, end: 2 }));
});

test("add_sound needs the sound in the project, then lands on a free audio track", () => {
  let p = project();
  assert.throws(() => T.applyOperation(p, { op: "add_sound", sound: "whoosh", time: 1 }), /hasn't been added/);
  p.media.push({ id: "sfx1", name: "Whoosh", sfx: "whoosh", duration: 0.8, hasAudio: true, hasVideo: false });
  p = T.applyOperation(p, { op: "add_sound", sound: "whoosh", time: 1, volume: 0.7 });
  p = T.applyOperation(p, { op: "add_sound", sound: "whoosh", time: 1.2, volume: 1 });
  const a = p.clips.filter((c) => c.mediaId === "sfx1");
  assert.deepEqual(a.map((c) => c.trackId).sort(), ["A1", "A2"]);
});

test("migrateProject adds effects tracks to old projects", () => {
  const p = project();
  p.tracks = p.tracks.filter((t) => t.kind !== "fx");
  T.migrateProject(p);
  assert.equal(p.tracks.filter((t) => t.kind === "fx").length, 2);
});

// ---- graphics ------------------------------------------------------------------

test("add_graphic places a template on the graphics track", () => {
  let p = project();
  p.media.push({ id: "img1", name: "logo.png", isImage: true, duration: 0 });
  p = T.applyOperation(p, { op: "add_graphic", template: "outro", start: -1, props: { title: "Bye!", logo: "img1", background: "nope" } });
  const g = p.clips.find((c) => c.graphic);
  assert.equal(g.trackId, "G1");
  assert.equal(g.start, 20, "start -1 appends after the end");
  assert.equal(T.clipEnd(g), 20 + T.GRAPHICS.outro.duration);
  assert.deepEqual(g.graphic.props, { title: "Bye!", logo: "img1" }, "invalid select values are dropped");
  assert.throws(() => T.applyOperation(p, { op: "add_graphic", template: "outro", start: 1, props: { logo: "m1" } }), /No image/);
  assert.throws(() => T.applyOperation(p, { op: "add_graphic", template: "fireworks", start: 1 }), /Unknown graphic/);
});

test("every graphics template draws without errors", async () => {
  const { GRAPHICS, drawGraphic } = await import("../shared/graphics.js");
  // A recording stub context: enough of the 2D API for the templates.
  const noop = () => {};
  const grad = { addColorStop: noop };
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : k === "measureText" ? (s) => ({ width: String(s).length * 10 }) : k.startsWith("create") ? () => grad : noop),
    set: (t, k, v) => ((t[k] = v), true),
  });
  const makeCanvas = () => ({ getContext: () => ctx });
  for (const [id, g] of Object.entries(GRAPHICS)) {
    const clip = { in: 0, out: g.duration, graphic: { template: id, props: {} } };
    for (const t of [0, 0.5, g.duration / 2, g.duration - 0.1, g.duration]) {
      drawGraphic(ctx, clip, t, 1920, 1080, { logo: null, makeCanvas });
      drawGraphic(ctx, clip, t, 1080, 1920, { logo: null, makeCanvas });
    }
  }
});

// ---- custom animations -----------------------------------------------------------

test("normalizeSpec cleans up a design and reports problems", async () => {
  const { normalizeSpec } = await import("../shared/custom.js");
  const { spec, warnings } = normalizeSpec(
    {
      name: "x".repeat(200),
      duration: 999,
      layers: [
        { type: "rect", x: "10", fill: "url(javascript:alert(1))", keyframes: { x: [{ t: 1, v: 5 }, { t: 0, v: 0 }], evil: [{ t: 0, v: 1 }] } },
        { type: "text", text: "hi", weight: 300, uppercase: true },
        { type: "image", image: "nope" },
        { type: "icon", icon: "skull" },
        { type: "script", code: "alert(1)" },
      ],
    },
    { imageIds: ["img1"] }
  );
  assert.equal(spec.name.length, 60);
  assert.equal(spec.duration, 30);
  assert.equal(spec.layers.length, 2);
  assert.equal(spec.layers[0].x, 10);
  assert.equal(spec.layers[0].fill, "#ffffff", "unsafe color replaced by default");
  assert.deepEqual(spec.layers[0].keyframes.x.map((k) => k.t), [0, 1], "keyframes sorted");
  assert.equal(spec.layers[1].text, "HI");
  assert.equal(spec.layers[1].weight, 700);
  assert.equal(warnings.length, 4);
});

test("add_graphic custom and update_graphic", () => {
  let p = project();
  p.media.push({ id: "img1", name: "logo.png", isImage: true, duration: 0 });
  const spec = { name: "Card", duration: 3, layers: [{ type: "rect", width: 100, height: 50 }, { type: "image", image: "img1" }] };
  p = T.applyOperation(p, { op: "add_graphic", template: "custom", start: 2, end: -1, spec });
  const g = p.clips.find((c) => c.graphic);
  assert.equal(g.graphic.template, "custom");
  assert.equal(T.clipEnd(g), 5);
  assert.equal(g.graphic.spec.layers.length, 2);
  p = T.applyOperation(p, { op: "update_graphic", clipId: g.id, spec: { ...spec, name: "Card 2", duration: 4 } });
  const g2 = p.clips.find((c) => c.graphic);
  assert.equal(g2.graphic.spec.name, "Card 2");
  assert.equal(T.clipEnd(g2), 6);
  assert.throws(() => T.applyOperation(p, { op: "add_graphic", template: "custom", start: 0, spec: { layers: [{ type: "blob" }] } }), /no usable layers/);
});

test("custom animations draw every layer type without errors", async () => {
  const { drawGraphic } = await import("../shared/graphics.js");
  const { normalizeSpec, LAYER_TYPES, ICON_NAMES } = await import("../shared/custom.js");
  const noop = () => {};
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : k === "measureText" ? (s) => ({ width: String(s).length * 10 }) : k.startsWith("create") ? () => ({ addColorStop: noop }) : noop),
    set: (t, k, v) => ((t[k] = v), true),
  });
  const layers = [
    ...LAYER_TYPES.filter((t) => t !== "image" && t !== "icon").map((type) => ({ type, text: "Hello world", keyframes: { opacity: [{ t: 0, v: 0 }, { t: 1, v: 1, ease: "elastic" }], fill: [{ t: 0, v: "#ff0000" }, { t: 2, v: "#0000ff" }] }, reveal: 0.5 })),
    ...ICON_NAMES.map((icon) => ({ type: "icon", icon, spin: 90, pulse: { amount: 0.1, speed: 1 } })),
    ...["typewriter", "words", "letters", "fade"].map((type) => ({ type: "text", text: "Line one\nLine two", maxWidth: 100, textAnimation: { type } })),
  ];
  const { spec } = normalizeSpec({ duration: 3, layers });
  for (const t of [0, 0.5, 1.5, 3]) drawGraphic(ctx, { in: 0, out: 3, graphic: { template: "custom", spec } }, t, 1920, 1080, { makeCanvas: () => ({ getContext: () => ctx }) });
});

// ---- color -------------------------------------------------------------------------

test("neutral grade is an identity LUT; grades change pixels sensibly", async () => {
  const C = await import("../shared/color.js");
  const id = C.buildLut(C.defaultGrade(), {}, 9);
  for (let i = 0; i < id.data.length; i += 3) {
    const n = i / 3;
    const r = (n % 9) / 8;
    const g = (Math.floor(n / 9) % 9) / 8;
    const b = Math.floor(n / 81) / 8;
    assert.ok(Math.abs(id.data[i] - r) < 1e-6 && Math.abs(id.data[i + 1] - g) < 1e-6 && Math.abs(id.data[i + 2] - b) < 1e-6);
  }
  const f = (g) => C.gradeFunction(g);
  const grey = [0.5, 0.5, 0.5];
  assert.ok(f({ exposure: 1 })(...grey)[0] > 0.6, "exposure +1 brightens");
  const warm = f({ temperature: 0.6 })(...grey);
  assert.ok(warm[0] > warm[2], "warm = more red than blue");
  const bw = f({ saturation: 0 })(0.8, 0.2, 0.2);
  assert.ok(Math.abs(bw[0] - bw[1]) < 1e-6 && Math.abs(bw[1] - bw[2]) < 1e-6, "saturation 0 = grey");
  const lifted = f({ lift: { r: 0, g: 0, b: 0, y: 0.4 } })(0, 0, 0);
  assert.ok(lifted[0] > 0.05, "lift raises blacks");
  const curved = f({ curves: { y: [[0, 0], [0.5, 0.7], [1, 1]] } })(...grey);
  assert.ok(Math.abs(curved[0] - 0.7) < 0.01, "curve point is hit");
  assert.ok(C.isNeutral(C.defaultGrade()) && C.isNeutral({ exposure: 2, bypass: true }) && !C.isNeutral({ saturation: 1.2 }));
});

test("wheel mapping round-trips and is a pure color shift", async () => {
  const C = await import("../shared/color.js");
  for (const [x, y] of [[0.3, 0.1], [-0.5, 0.4], [0, -0.7]]) {
    const rgb = C.wheelToRgb(x, y);
    assert.ok(Math.abs(rgb.r + rgb.g + rgb.b) < 1e-9);
    const back = C.rgbToWheel(rgb);
    assert.ok(Math.abs(back.x - x) < 1e-9 && Math.abs(back.y - y) < 1e-9, `${x},${y} -> ${back.x},${back.y}`);
  }
});

test(".cube parsing and set_grade", async () => {
  const C = await import("../shared/color.js");
  const cube = ["TITLE \"t\"", "LUT_3D_SIZE 2", ...[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${1 - r} ${1 - g} ${1 - b}`)))].join("\n");
  const lut = C.parseCube(cube);
  assert.equal(lut.size, 2);
  const inv = C.gradeFunction({ lut: { id: "L", strength: 1 } }, { L: lut })(0.2, 0.5, 0.9);
  assert.ok(Math.abs(inv[0] - 0.8) < 1e-6 && Math.abs(inv[2] - 0.1) < 1e-6, "inverting LUT applied");
  assert.throws(() => C.parseCube("LUT_3D_SIZE 2\n0 0 0"), /entries/);

  let p = project();
  p = T.splitAt(p, 10);
  p = T.applyOperation(p, { op: "set_grade", clipId: "", grade: { saturation: 1.3, lift: { b: 0.1 } } });
  assert.ok(p.clips.every((c) => c.grade?.saturation === 1.3 && c.grade.lift.b === 0.1));
  const first = T.clipsOnTrack(p, "V1")[0];
  p = T.applyOperation(p, { op: "set_grade", clipId: first.id, grade: { exposure: 0.5 } });
  assert.equal(T.clipsOnTrack(p, "V1")[0].grade.saturation, 1.3, "merge keeps other values");
  p = T.applyOperation(p, { op: "set_grade", clipId: first.id, grade: {}, replace: true });
  assert.equal(T.clipsOnTrack(p, "V1")[0].grade, undefined, "reset removes the grade");
  assert.throws(() => T.applyOperation(p, { op: "set_grade", clipId: first.id, grade: { lut: { id: "nope", strength: 1 } } }), /No LUT/);
});

// ---- Premiere-style editing ---------------------------------------------------------

test("insertClip ripples everything after the insert point", () => {
  let p = project();
  p = T.applyOperation(p, { op: "add_text", start: 12, end: 14, text: "t", position: "bottom" });
  p = T.insertClip(p, { trackId: "V1", mediaId: "m1", start: 5, in: 0, out: 3 });
  assert.deepEqual(spans(p, "V1"), [[0, 5, 0], [5, 8, 0], [8, 23, 5]]);
  assert.deepEqual(spans(p, "T1"), [[15, 17, 0]]);
});

test("rippleTrim out/in shortens and lengthens with no gaps", () => {
  let p = T.splitAt(project(), 10);
  const [a, b] = T.clipsOnTrack(p, "V1");
  let q = T.rippleTrim(p, a.id, "out", -2);
  assert.deepEqual(spans(q, "V1"), [[0, 8, 0], [8, 18, 10]]);
  q = T.rippleTrim(p, a.id, "out", 3); // grows into source frames 10..13
  assert.deepEqual(spans(q, "V1"), [[0, 13, 0], [13, 23, 10]]);
  q = T.rippleTrim(p, b.id, "in", 4); // remove 4s from the head of b
  assert.deepEqual(spans(q, "V1"), [[0, 10, 0], [10, 16, 14]]);
  q = T.rippleTrim(p, b.id, "in", -3); // extend b's head by 3s
  assert.deepEqual(spans(q, "V1"), [[0, 10, 0], [10, 23, 7]]);
});

test("rollEdit moves a cut without changing total length", () => {
  const p = T.splitAt(project(), 10);
  const [a, b] = T.clipsOnTrack(p, "V1");
  const q = T.rollEdit(p, a.id, b.id, 2.5);
  assert.deepEqual(spans(q, "V1"), [[0, 12.5, 0], [12.5, 20, 12.5]]);
  assert.equal(T.timelineDuration(q), 20);
  const r = T.rollEdit(p, a.id, b.id, -50);
  assert.ok(T.clipsOnTrack(r, "V1")[0].out > 0, "clamped so the left clip keeps a frame");
});

test("Q/W trims and edit points", () => {
  const p = project();
  assert.deepEqual(spans(T.trimToPlayhead(p, 4, "start"), "V1"), [[0, 16, 4]]);
  assert.deepEqual(spans(T.trimToPlayhead(p, 4, "end"), "V1"), [[0, 4, 0]]);
  assert.equal(T.trimToPlayhead(p, 25, "end"), null);
  assert.deepEqual(T.editPoints(T.splitAt(p, 7)), [0, 7, 20]);
});

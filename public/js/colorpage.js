// The Color page: DaVinci-style primary grading per clip, with scopes.
//
// Grades live on each video clip (clip.grade) and are applied with the
// set_grade operation, so they undo/redo, save, and render like any edit.
// While a control is being dragged, the grade is updated live (no undo step);
// releasing it commits one undoable change.

import { store } from "./state.js";
import { h, toast } from "./ui.js";
import { viewerFrameSource } from "./viewer.js";
import { openImport } from "./dialogs.js";
import { clipEnd, mediaById, trackById, applyOperation } from "/shared/timeline.js";
import { normalizeGrade, isNeutral, wheelToRgb, rgbToWheel, sampleCurve, autoBalance } from "/shared/color.js";

const $ = (id) => document.getElementById(id);
const app = $("app");
const pane = $("colorPane");
const scopesPane = $("scopesPane");
const scopeCanvas = $("scopeCanvas");
const scopeMode = $("scopeMode");

let page = "edit";
let curveChannel = "y";
let clipboard = null;
let liveBefore = null; // { clipId, grade } while dragging

// ---- page switching -----------------------------------------------------------

export function setPage(p) {
  page = p;
  app.classList.toggle("page-color", p === "color");
  pane.hidden = p !== "color";
  scopesPane.hidden = p !== "color";
  document.querySelectorAll(".page-btn").forEach((b) => b.classList.toggle("active", b.dataset.page === p));
  if (p === "color") {
    ensureClipSelected();
    render();
  }
  window.dispatchEvent(new Event("resize"));
}
document.querySelectorAll(".page-btn").forEach((b) => b.addEventListener("click", () => setPage(b.dataset.page)));
export const currentPage = () => page;

// ---- which clip is being graded ---------------------------------------------------

function videoClips() {
  const p = store.project;
  return p.clips
    .filter((c) => c.mediaId && trackById(p, c.trackId)?.kind === "video" && mediaById(p, c.mediaId)?.hasVideo)
    .sort((a, b) => a.start - b.start || (a.trackId < b.trackId ? 1 : -1));
}

function currentClip() {
  const p = store.project;
  const sel = [...store.selection].map((id) => p.clips.find((c) => c.id === id)).find((c) => c && videoClips().includes(c));
  if (sel) return sel;
  const t = store.playhead;
  return videoClips().filter((c) => t >= c.start && t < clipEnd(c)).pop() || null;
}

function ensureClipSelected() {
  const c = currentClip();
  if (c && !store.selection.has(c.id)) store.select(c.id);
}

// ---- applying grades ---------------------------------------------------------------

function liveSet(patchFn) {
  const c = currentClip();
  if (!c) return;
  if (!liveBefore || liveBefore.clipId !== c.id) liveBefore = { clipId: c.id, grade: c.grade ? structuredClone(c.grade) : null };
  const g = normalizeGrade(c.grade);
  patchFn(g);
  c.grade = normalizeGrade(g); // live: the preview reads clip.grade every frame
  updateReadouts();
}

function commitLive() {
  if (!liveBefore) return;
  const c = store.project.clips.find((x) => x.id === liveBefore.clipId);
  const after = c?.grade ? structuredClone(c.grade) : null;
  if (c) {
    if (liveBefore.grade) c.grade = liveBefore.grade;
    else delete c.grade;
  }
  liveBefore = null;
  if (c) apply({ op: "set_grade", clipId: c.id, grade: after || {}, replace: true });
}

function apply(op) {
  try {
    store.commit(applyOperation(store.project, op), { reason: "grade" });
  } catch (e) {
    toast(e.message, { error: true });
  }
}

const gradeOf = () => normalizeGrade(currentClip()?.grade);

// ---- widgets ---------------------------------------------------------------------------

function wheel(name, key) {
  const size = 108;
  const canvas = h("canvas", { width: size * 2, height: size * 2 });
  const master = h("input", { type: "range", min: -1, max: 1, step: 0.005, title: `${name} master (double-click to reset)` });
  const vals = h("div", { class: "vals" });
  const ctx = canvas.getContext("2d");

  const draw = () => {
    const g = gradeOf()[key];
    const S = size * 2;
    const R = S / 2 - 6;
    ctx.clearRect(0, 0, S, S);
    const cg = ctx.createConicGradient(0, S / 2, S / 2);
    // Hue wheel matching wheelToRgb (red at 0°, counter-clockwise like Resolve)
    for (let i = 0; i <= 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const rgb = wheelToRgb(Math.cos(-a), Math.sin(-a));
      const to255 = (v) => Math.round(Math.max(0, Math.min(255, 128 + v * 240)));
      cg.addColorStop(i / 12, `rgb(${to255(rgb.r)},${to255(rgb.g)},${to255(rgb.b)})`);
    }
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, R, 0, Math.PI * 2);
    ctx.fillStyle = cg;
    ctx.fill();
    const rg = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, R);
    rg.addColorStop(0, "rgba(40,40,46,1)");
    rg.addColorStop(0.75, "rgba(40,40,46,0.55)");
    rg.addColorStop(1, "rgba(40,40,46,0.1)");
    ctx.fillStyle = rg;
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.15)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(S / 2 - 10, S / 2);
    ctx.lineTo(S / 2 + 10, S / 2);
    ctx.moveTo(S / 2, S / 2 - 10);
    ctx.lineTo(S / 2, S / 2 + 10);
    ctx.stroke();
    const p = rgbToWheel(g);
    const px = S / 2 + p.x * R;
    const py = S / 2 - p.y * R;
    ctx.beginPath();
    ctx.arc(px, py, 9, 0, Math.PI * 2);
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#111";
    ctx.stroke();
    master.value = g.y;
    vals.textContent = `R ${g.r.toFixed(2)}  G ${g.g.toFixed(2)}  B ${g.b.toFixed(2)}  ${g.y >= 0 ? "+" : ""}${g.y.toFixed(2)}`;
  };

  const setFromPointer = (e) => {
    const r = canvas.getBoundingClientRect();
    let x = ((e.clientX - r.left) / r.width - 0.5) * 2 * (size / (size - 3));
    let y = -((e.clientY - r.top) / r.height - 0.5) * 2 * (size / (size - 3));
    const m = Math.hypot(x, y);
    if (m > 1) (x /= m), (y /= m);
    // Fine control: hold Shift for 1/4 sensitivity around the current point.
    const shift = wheelToRgb(x, y);
    liveSet((g) => Object.assign(g[key], { r: shift.r, g: shift.g, b: shift.b }));
    draw();
  };
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    setFromPointer(e);
  });
  canvas.addEventListener("pointermove", (e) => e.buttons && setFromPointer(e));
  canvas.addEventListener("pointerup", () => commitLive());
  canvas.addEventListener("dblclick", () => {
    const c = currentClip();
    if (c) apply({ op: "set_grade", clipId: c.id, grade: { [key]: { r: 0, g: 0, b: 0, y: 0 } } });
  });
  master.addEventListener("input", () => liveSet((g) => (g[key].y = Number(master.value))));
  master.addEventListener("change", () => commitLive());
  master.addEventListener("dblclick", () => {
    const c = currentClip();
    if (c) apply({ op: "set_grade", clipId: c.id, grade: { [key]: { y: 0 } } });
  });
  const el = h("div", { class: "wheel" }, h("div", { class: "name" }, name), canvas, master, vals);
  el.redraw = draw;
  return el;
}

const PRIMARIES = [
  ["exposure", "Exposure", -3, 3, 0.01, 0],
  ["contrast", "Contrast", 0.5, 2, 0.005, 1],
  ["pivot", "Pivot", 0.2, 0.8, 0.005, 0.435],
  ["saturation", "Saturation", 0, 2, 0.005, 1],
  ["temperature", "Temperature", -1, 1, 0.005, 0],
  ["tint", "Tint", -1, 1, 0.005, 0],
  ["highlights", "Highlights", -1, 1, 0.005, 0],
  ["shadows", "Shadows", -1, 1, 0.005, 0],
];

function primaries() {
  const rows = [];
  const inputs = {};
  for (const [key, label, min, max, step, def] of PRIMARIES) {
    const num = h("span", { class: "num" });
    const input = h("input", {
      type: "range", min, max, step, title: "Double-click to reset",
      oninput: (e) => {
        liveSet((g) => (g[key] = Number(e.target.value)));
        num.textContent = Number(e.target.value).toFixed(2);
      },
      onchange: () => commitLive(),
      ondblclick: () => {
        const c = currentClip();
        if (c) apply({ op: "set_grade", clipId: c.id, grade: { [key]: def } });
      },
    });
    inputs[key] = { input, num };
    rows.push(h("label", {}, label), input, num);
  }
  const el = h("div", { class: "prim" }, rows);
  el.redraw = () => {
    const g = gradeOf();
    for (const [key] of PRIMARIES) {
      inputs[key].input.value = g[key];
      inputs[key].num.textContent = g[key].toFixed(2);
    }
  };
  return el;
}

function curves() {
  const W = 220;
  const H = 190;
  const canvas = h("canvas", { id: "curveCanvas", width: W * 2, height: H * 2 });
  const ctx = canvas.getContext("2d");
  const tabs = h("div", { class: "curve-tabs" },
    ...["y", "r", "g", "b"].map((ch) =>
      h("button", { class: ch === curveChannel ? "active" : "", onclick: (e) => {
        curveChannel = ch;
        [...tabs.children].forEach((b) => b.classList.toggle("active", b === e.currentTarget));
        draw();
      } }, ch === "y" ? "Y" : ch.toUpperCase())
    )
  );
  const COL = { y: "#e6e6ea", r: "#ff5a5a", g: "#4fd06a", b: "#5a8cff" };
  // While dragging, edit a working copy: a new point that starts on the
  // diagonal would otherwise read back as "no curve".
  let working = null;
  const pts = () => working || gradeOf().curves[curveChannel] || [[0, 0], [1, 1]];
  const toPx = ([x, y]) => [x * W * 2, (1 - y) * H * 2];
  let dragIdx = -1;

  const draw = () => {
    ctx.clearRect(0, 0, W * 2, H * 2);
    ctx.fillStyle = "#121216";
    ctx.fillRect(0, 0, W * 2, H * 2);
    ctx.strokeStyle = "rgba(255,255,255,0.07)";
    ctx.lineWidth = 2;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo((i * W * 2) / 4, 0);
      ctx.lineTo((i * W * 2) / 4, H * 2);
      ctx.moveTo(0, (i * H * 2) / 4);
      ctx.lineTo(W * 2, (i * H * 2) / 4);
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.beginPath();
    ctx.moveTo(0, H * 2);
    ctx.lineTo(W * 2, 0);
    ctx.stroke();
    // Other channels faintly
    for (const ch of ["y", "r", "g", "b"]) {
      if (ch === curveChannel || !gradeOf().curves[ch]) continue;
      ctx.strokeStyle = COL[ch] + "55";
      ctx.beginPath();
      sampleCurve(gradeOf().curves[ch], 96).forEach((p, i) => ctx[i ? "lineTo" : "moveTo"](...toPx(p)));
      ctx.stroke();
    }
    ctx.strokeStyle = COL[curveChannel];
    ctx.lineWidth = 3;
    ctx.beginPath();
    sampleCurve(pts(), 128).forEach((p, i) => ctx[i ? "lineTo" : "moveTo"](...toPx(p)));
    ctx.stroke();
    for (const p of pts()) {
      const [x, y] = toPx(p);
      ctx.beginPath();
      ctx.arc(x, y, 8, 0, Math.PI * 2);
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  };

  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))];
  };
  const setPts = (list) => {
    working = list;
    liveSet((g) => (g.curves[curveChannel] = list));
  };
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    const [x, y] = pos(e);
    const list = pts().map((p) => [...p]);
    dragIdx = list.findIndex(([px, py]) => Math.hypot(px - x, (py - y) * (H / W)) < 0.05);
    if (dragIdx < 0) {
      list.push([x, y]);
      list.sort((a, b) => a[0] - b[0]);
      dragIdx = list.findIndex((p) => p[0] === x);
    }
    setPts(list);
    draw();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (dragIdx < 0 || !e.buttons) return;
    const list = pts().map((p) => [...p]);
    const [x, y] = pos(e);
    const lo = dragIdx === 0 ? 0 : list[dragIdx - 1][0] + 0.01;
    const hi = dragIdx === list.length - 1 ? 1 : list[dragIdx + 1][0] - 0.01;
    // End points keep their x (0 and 1); middle points move freely between neighbors.
    const isEnd = dragIdx === 0 || dragIdx === list.length - 1;
    list[dragIdx] = [isEnd ? list[dragIdx][0] : Math.max(lo, Math.min(hi, x)), y];
    setPts(list);
    draw();
  });
  canvas.addEventListener("pointerup", () => {
    dragIdx = -1;
    working = null;
    commitLive();
    draw();
  });
  canvas.addEventListener("dblclick", (e) => {
    const [x, y] = pos(e);
    const list = pts().map((p) => [...p]);
    const i = list.findIndex(([px, py]) => Math.hypot(px - x, (py - y) * (H / W)) < 0.05);
    if (i > 0 && i < list.length - 1) {
      list.splice(i, 1);
      const c = currentClip();
      if (c) apply({ op: "set_grade", clipId: c.id, grade: { curves: { [curveChannel]: list } } });
    }
  });
  const reset = h("button", { class: "btn ghost", style: { padding: "1px 6px", fontSize: "10px" }, onclick: () => {
    const c = currentClip();
    if (c) apply({ op: "set_grade", clipId: c.id, grade: { curves: { [curveChannel]: null } } });
  } }, "Reset");
  const el = h("div", { class: "cc-group" }, h("h5", {}, "Curves", tabs, reset), canvas,
    h("div", { class: "small muted", style: { marginTop: "4px" } }, "Click to add a point, drag to move, double-click to remove."));
  el.redraw = draw;
  return el;
}

function lutAndActions() {
  const lutSel = h("select", { class: "mini-select", style: { width: "100%" }, onchange: (e) => {
    const c = currentClip();
    if (!c) return;
    const id = e.target.value;
    apply({ op: "set_grade", clipId: c.id, grade: { lut: id ? { id, strength: Number(strength.value) || 1 } : null } });
  } });
  const strength = h("input", { type: "range", min: 0, max: 1, step: 0.01, style: { width: "100%" },
    oninput: (e) => liveSet((g) => g.lut && (g.lut.strength = Number(e.target.value))),
    onchange: () => commitLive() });
  const bypass = h("button", { class: "btn", title: "Show the ungraded image (Shift+D)", onclick: () => toggleBypass() }, "Bypass");
  const el = h("div", { class: "cc-group" },
    h("h5", {}, "LUT"),
    lutSel,
    h("div", { class: "small muted", style: { margin: "6px 0 2px" } }, "Strength"),
    strength,
    h("div", { style: { margin: "6px 0 10px" } }, h("button", { class: "btn ghost", style: { padding: "2px 8px", fontSize: "11px" }, onclick: openImport }, "Import .cube LUT…")),
    h("h5", {}, "Actions"),
    h("div", { class: "cc-actions" },
      h("button", { class: "btn", title: "Neutralize the color cast and set levels from the current frame", onclick: autoGrade }, "Auto balance"),
      bypass,
      h("button", { class: "btn", onclick: () => {
        const c = currentClip();
        clipboard = c?.grade ? structuredClone(c.grade) : null;
        toast(clipboard ? "Grade copied" : "This clip has no grade to copy", { ms: 1500 });
      } }, "Copy grade"),
      h("button", { class: "btn", onclick: () => {
        const c = currentClip();
        if (c && clipboard) apply({ op: "set_grade", clipId: c.id, grade: clipboard, replace: true });
      } }, "Paste grade"),
      h("button", { class: "btn", title: "Copy this grade to every clip from the same source file", onclick: () => applyToMany(true) }, "Same source"),
      h("button", { class: "btn", title: "Copy this grade to every video clip", onclick: () => applyToMany(false) }, "All clips"),
      h("button", { class: "btn danger", onclick: () => {
        const c = currentClip();
        if (c) apply({ op: "set_grade", clipId: c.id, grade: {}, replace: true });
      } }, "Reset grade"),
      h("button", { class: "btn primary", onclick: askClaude }, "✨ Ask Claude"),
    )
  );
  el.redraw = () => {
    const g = gradeOf();
    const luts = store.project.media.filter((m) => m.isLut);
    lutSel.innerHTML = "";
    lutSel.append(h("option", { value: "" }, luts.length ? "None" : "None (import a .cube)"), ...luts.map((m) => h("option", { value: m.id, selected: g.lut?.id === m.id }, m.name)));
    strength.value = g.lut?.strength ?? 1;
    strength.disabled = !g.lut;
    bypass.classList.toggle("on", !!store.colorBypass);
  };
  return el;
}

function applyToMany(sameSource) {
  const c = currentClip();
  if (!c?.grade) return toast("Grade this clip first", { error: true });
  let p = store.project;
  const targets = videoClips().filter((x) => x.id !== c.id && (!sameSource || x.mediaId === c.mediaId));
  for (const x of targets) p = applyOperation(p, { op: "set_grade", clipId: x.id, grade: c.grade, replace: true });
  store.commit(p, { reason: "grade" });
  toast(`Grade applied to ${targets.length} more clip${targets.length === 1 ? "" : "s"}`);
}

function toggleBypass() {
  store.colorBypass = !store.colorBypass;
  render();
}

function autoGrade() {
  const c = currentClip();
  const src = viewerFrameSource();
  if (!c || !src) return toast("Move the playhead over a clip first", { error: true });
  // Sample the ungraded video frame.
  const el = [...document.querySelectorAll("#stageLayers video")].find((v) => v.style.display !== "none" && v.videoWidth);
  if (!el) return;
  const k = document.createElement("canvas");
  k.width = 160;
  k.height = 90;
  const kc = k.getContext("2d", { willReadFrequently: true });
  kc.drawImage(el, 0, 0, 160, 90);
  const patch = autoBalance(kc.getImageData(0, 0, 160, 90).data);
  apply({ op: "set_grade", clipId: c.id, grade: patch });
  toast("Auto balance applied. Fine-tune with the wheels.", { ms: 2500 });
}

function askClaude() {
  document.querySelector('.tab[data-tab="assistant"]').click();
  const box = $("prompt");
  box.value = "Color grade: ";
  box.focus();
}

// ---- layout & render -----------------------------------------------------------------

let widgets = null;
function build() {
  const strip = h("div", { class: "clip-strip" });
  const ws = [wheel("Lift", "lift"), wheel("Gamma", "gamma"), wheel("Gain", "gain"), wheel("Offset", "offset")];
  const prim = primaries();
  const curv = curves();
  const lut = lutAndActions();
  const label = h("span", {});
  const controls = h("div", { class: "color-controls" },
    h("div", { class: "cc-group" }, h("h5", {}, "Color wheels", label), h("div", { class: "wheels" }, ws)),
    h("div", { class: "cc-group" }, h("h5", {}, "Primaries"), prim),
    curv,
    lut
  );
  pane.append(strip, controls);
  widgets = { strip, ws, prim, curv, lut, label, controls };
}

function renderStrip() {
  const { strip } = widgets;
  strip.innerHTML = "";
  const cur = currentClip();
  videoClips().forEach((c, i) => {
    const m = mediaById(store.project, c.mediaId);
    const n = m?.thumbCount ? Math.min(m.thumbCount, Math.max(1, Math.floor((c.in + (c.out - c.in) / 2) / m.thumbInterval) + 1)) : null;
    strip.append(
      h("div", {
        class: "cs-clip" + (cur?.id === c.id ? " active" : ""),
        title: `${m?.name} · ${c.trackId} · ${c.start.toFixed(2)}s`,
        onclick: () => {
          store.select(c.id);
          if (!(store.playhead >= c.start && store.playhead < clipEnd(c))) store.setPlayhead(c.start + Math.min(1, (clipEnd(c) - c.start) / 2));
        },
      },
        h("div", { class: "th", style: n ? { backgroundImage: `url(/media/${m.id}/thumbs/${String(n).padStart(4, "0")}.jpg)` } : null }),
        h("div", { class: "lbl" }, h("span", {}, String(i + 1).padStart(2, "0")), h("span", {}, c.trackId)),
        c.grade && !isNeutral(c.grade) ? h("div", { class: "dot", title: "Graded" }) : null
      )
    );
  });
}

function updateReadouts() {
  if (!widgets) return;
  widgets.ws.forEach((w) => w.redraw());
  widgets.prim.redraw();
  widgets.curv.redraw();
}

export function render() {
  if (page !== "color" || !store.project) return;
  if (!widgets) build();
  const cur = currentClip();
  widgets.controls.style.opacity = cur ? "" : "0.35";
  widgets.controls.style.pointerEvents = cur ? "" : "none";
  widgets.label.textContent = cur ? `${mediaById(store.project, cur.mediaId)?.name || ""} · ${cur.trackId}` : "Select a video clip";
  renderStrip();
  updateReadouts();
  widgets.lut.redraw();
}

store.on("change", ({ reason }) => reason !== "preview" && render());
store.on("selection", render);
store.on("media", render);
store.on("playhead", () => {
  if (page === "color" && !store.selection.size) render();
});

// ---- scopes ------------------------------------------------------------------------------

const SW = 192;
const SH = 108;
const sample = document.createElement("canvas");
sample.width = SW;
sample.height = SH;
const sctx = sample.getContext("2d", { willReadFrequently: true });

function drawScope() {
  if (page !== "color") return;
  const src = viewerFrameSource();
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(50, Math.round(scopeCanvas.clientWidth * dpr));
  const ch = Math.max(50, Math.round(scopeCanvas.clientHeight * dpr));
  if (scopeCanvas.width !== cw || scopeCanvas.height !== ch) {
    scopeCanvas.width = cw;
    scopeCanvas.height = ch;
  }
  const ctx = scopeCanvas.getContext("2d");
  ctx.fillStyle = "#08080a";
  ctx.fillRect(0, 0, cw, ch);
  if (!src) return;
  try {
    sctx.drawImage(src.source, 0, 0, SW, SH);
  } catch {
    return;
  }
  const px = sctx.getImageData(0, 0, SW, SH).data;
  const mode = scopeMode.value;
  const img = ctx.createImageData(cw, ch);
  const d = img.data;
  const plot = (x, y, r, g, b, k = 1) => {
    if (x < 0 || y < 0 || x >= cw || y >= ch) return;
    const i = (Math.floor(y) * cw + Math.floor(x)) * 4;
    d[i] = Math.min(255, d[i] + r * k);
    d[i + 1] = Math.min(255, d[i + 1] + g * k);
    d[i + 2] = Math.min(255, d[i + 2] + b * k);
    d[i + 3] = 255;
  };
  const pad = 8 * dpr;
  const gh = ch - pad * 2;
  if (mode === "waveform" || mode === "parade") {
    const parade = mode === "parade";
    const lanes = parade ? 3 : 1;
    const laneW = (cw - pad * 2 - (lanes - 1) * 6 * dpr) / lanes;
    const k = Math.max(8, 40000 / (SW * SH)) * (cw / 600);
    for (let y = 0; y < SH; y++) {
      for (let x = 0; x < SW; x++) {
        const i = (y * SW + x) * 4;
        const R = px[i];
        const G = px[i + 1];
        const B = px[i + 2];
        if (parade) {
          const chans = [[R, [255, 70, 70]], [G, [70, 230, 90]], [B, [80, 130, 255]]];
          chans.forEach(([v, col], lane) => {
            const sx = pad + lane * (laneW + 6 * dpr) + (x / SW) * laneW;
            plot(sx, pad + gh - (v / 255) * gh, col[0], col[1], col[2], k / 255);
          });
        } else {
          const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
          plot(pad + (x / SW) * laneW, pad + gh - (Y / 255) * gh, 120, 255, 140, k / 255);
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.font = `${9 * dpr}px sans-serif`;
    for (const v of [0, 25, 50, 75, 100]) {
      const y = pad + gh - (v / 100) * gh;
      ctx.beginPath();
      ctx.moveTo(pad, y);
      ctx.lineTo(cw - pad, y);
      ctx.stroke();
      ctx.fillText(String(v), 2, y - 2);
    }
  } else if (mode === "vector") {
    const cx = cw / 2;
    const cy = ch / 2;
    const R = Math.min(cw, ch) / 2 - pad;
    const k = Math.max(10, 60000 / (SW * SH));
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i] / 255;
      const g = px[i + 1] / 255;
      const b = px[i + 2] / 255;
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const cb = (b - y) / 1.8556;
      const cr = (r - y) / 1.5748;
      plot(cx + cb * R * 1.6, cy - cr * R * 1.6, px[i], px[i + 1], px[i + 2], k / 255 + 0.15);
    }
    ctx.putImageData(img, 0, 0);
    ctx.strokeStyle = "rgba(255,255,255,0.15)";
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.moveTo(cx - R, cy);
    ctx.lineTo(cx + R, cy);
    ctx.moveTo(cx, cy - R);
    ctx.lineTo(cx, cy + R);
    ctx.stroke();
    // 75% color targets and the skin-tone line
    ctx.font = `${10 * dpr}px sans-serif`;
    for (const [name, rgb] of [["R", [0.75, 0, 0]], ["Mg", [0.75, 0, 0.75]], ["B", [0, 0, 0.75]], ["Cy", [0, 0.75, 0.75]], ["G", [0, 0.75, 0]], ["Yl", [0.75, 0.75, 0]]]) {
      const y = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
      const x = cx + ((rgb[2] - y) / 1.8556) * R * 1.6;
      const yy = cy - ((rgb[0] - y) / 1.5748) * R * 1.6;
      ctx.strokeStyle = "rgba(255,255,255,0.4)";
      ctx.strokeRect(x - 5 * dpr, yy - 5 * dpr, 10 * dpr, 10 * dpr);
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.fillText(name, x + 7 * dpr, yy + 3 * dpr);
    }
    const skin = (123 * Math.PI) / 180;
    ctx.strokeStyle = "rgba(255,200,150,0.35)";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(skin) * R, cy - Math.sin(skin) * R);
    ctx.stroke();
  } else {
    // Histogram
    const bins = [new Float32Array(256), new Float32Array(256), new Float32Array(256)];
    for (let i = 0; i < px.length; i += 4) {
      bins[0][px[i]]++;
      bins[1][px[i + 1]]++;
      bins[2][px[i + 2]]++;
    }
    const max = Math.max(...bins.map((b) => Math.max(...b.slice(1, 255)))) || 1;
    ctx.globalCompositeOperation = "lighter";
    [["rgba(255,70,70,0.55)", 0], ["rgba(70,230,90,0.55)", 1], ["rgba(80,130,255,0.55)", 2]].forEach(([col, c]) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(pad, ch - pad);
      for (let v = 0; v < 256; v++) ctx.lineTo(pad + (v / 255) * (cw - pad * 2), ch - pad - Math.min(1, bins[c][v] / max) * gh);
      ctx.lineTo(cw - pad, ch - pad);
      ctx.fill();
    });
    ctx.globalCompositeOperation = "source-over";
  }
  if (store.colorBypass) {
    ctx.fillStyle = "rgba(255,180,80,0.9)";
    ctx.font = `${11 * dpr}px sans-serif`;
    ctx.fillText("BYPASS", cw - 60 * dpr, 16 * dpr);
  }
}
setInterval(drawScope, 120);

// Shift+D toggles bypass (as in Resolve); Shift+4 / Shift+5 switch pages.
document.addEventListener("keydown", (e) => {
  const tag = document.activeElement?.tagName;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || document.querySelector(".modal-backdrop")) return;
  if (e.shiftKey && (e.key === "D" || e.key === "d") && page === "color") {
    e.preventDefault();
    e.stopImmediatePropagation();
    toggleBypass();
  } else if (e.shiftKey && e.code === "Digit4") {
    e.preventDefault();
    setPage("edit");
  } else if (e.shiftKey && e.code === "Digit5") {
    e.preventDefault();
    setPage("color");
  }
}, true);

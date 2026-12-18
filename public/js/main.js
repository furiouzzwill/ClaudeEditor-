import { store, CLIENT_ID } from "./state.js";
import { api } from "./api.js";
import { toast, menu, h, modal } from "./ui.js";
import { actionFor, currentLayout, setLayout, LAYOUTS, ACTION_LABELS, prettyKey } from "./keymap.js";
import { openSource, setMode as setMonitor, sourceActive, sourceMediaId, shuttle as sourceShuttle, markIn as sourceMarkIn, markOut as sourceMarkOut, clearMarks as sourceClearMarks, edit as sourceEdit, step as sourceStep, stop as sourceStop } from "./sourcemonitor.js";
import { ensureSounds } from "./sounds.js";
import { redraw, zoomBy, zoomToFit } from "./timeline.js";
import { togglePlay, pause, step, shuttle } from "./viewer.js";
import * as inspector from "./inspector.js";
import "./mediapool.js";
import "./assistant.js";
import { setPage } from "./colorpage.js";
import { openImport, openExport, openSettings, openProjectsMenu } from "./dialogs.js";
import { APP_NAME } from "/shared/brand.js";

document.title = APP_NAME;
document.getElementById("appName").textContent = APP_NAME;
import { splitAt, removeClip, deleteRanges, deleteRange, clipEnd, uid, snapToFrame, applyOperation, EFFECT_TYPES, SOUND_EFFECTS, GRAPHICS, editPoints, trimToPlayhead, videoClipAt, srcAt } from "/shared/timeline.js";

const $ = (id) => document.getElementById(id);

// ---- project loading ----------------------------------------------------------

async function loadProject(id) {
  await store.save();
  await store.load(id);
}

async function boot() {
  let id = null;
  try {
    id = localStorage.getItem("claudeEditor.lastProject");
  } catch {}
  const projects = await api.get("/api/projects");
  if (!projects.some((p) => p.id === id)) id = projects[0]?.id;
  if (!id) id = (await api.post("/api/projects", { name: "My First Project" })).id;
  await store.load(id);
}

store.on("project", () => ($("projectName").value = store.project.name));
$("projectName").addEventListener("change", (e) => store.commit({ ...store.project, name: e.target.value.trim() || "Untitled Project" }));
$("btnProjects").onclick = (e) => openProjectsMenu(e.currentTarget, loadProject);
store.on("toast", ({ text, error }) => toast(text, { error }));

// ---- top bar ---------------------------------------------------------------------

$("btnImport").onclick = openImport;
$("btnExport").onclick = openExport;
$("btnSettings").onclick = openSettings;
$("btnUndo").onclick = () => store.undo();
$("btnRedo").onclick = () => store.redo();
const syncUndo = () => {
  $("btnUndo").disabled = !store.undoStack.length;
  $("btnRedo").disabled = !store.redoStack.length;
};
store.on("change", syncUndo);

// ---- side tabs ---------------------------------------------------------------------

document.querySelectorAll(".tab").forEach((tab) =>
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    $("tab-assistant").hidden = tab.dataset.tab !== "assistant";
    $("tab-inspector").hidden = tab.dataset.tab !== "inspector";
    inspector.render();
  })
);
// Selecting a clip shows the inspector.
store.on("selection", () => {
  if (store.selection.size && $("tab-inspector").hidden && document.activeElement !== $("prompt")) {
    document.querySelector('.tab[data-tab="inspector"]').click();
  }
});

// ---- timeline toolbar ------------------------------------------------------------------

document.querySelectorAll(".tool").forEach((b) => b.addEventListener("click", () => store.setTool(b.dataset.tool)));
store.on("tool", () => document.querySelectorAll(".tool").forEach((b) => b.classList.toggle("active", b.dataset.tool === store.tool)));
$("snapToggle").onchange = (e) => (store.snapping = e.target.checked);
$("btnZoomIn").onclick = () => zoomBy(1.5);
$("btnZoomOut").onclick = () => zoomBy(1 / 1.5);
$("btnFit").onclick = zoomToFit;

function splitAtPlayhead() {
  const t = snapToFrame(store.playhead, store.project.settings.fps);
  // If selected clips sit under the playhead, only split those tracks;
  // otherwise split every track.
  const sel = [...store.selection]
    .map((id) => store.project.clips.find((c) => c.id === id))
    .filter((c) => c && t > c.start && t < clipEnd(c));
  const tracks = sel.length ? [...new Set(sel.map((c) => c.trackId))] : [null];
  let p = store.project;
  for (const tr of tracks) p = splitAt(p, t, tr);
  if (p.clips.length !== store.project.clips.length) store.commit(p);
}
function deleteSelection(ripple) {
  const ids = [...store.selection];
  if (!ids.length) return;
  let p = store.project;
  if (ripple && ids.length > 1) {
    // Ripple-delete the selected clips' time ranges on their tracks.
    const byTrack = {};
    for (const id of ids) {
      const c = p.clips.find((x) => x.id === id);
      if (c) (byTrack[c.trackId] ||= []).push([c.start, clipEnd(c)]);
    }
    for (const [trackId, ranges] of Object.entries(byTrack)) p = deleteRanges(p, ranges, { ripple: true, trackIds: [trackId] });
  } else {
    for (const id of ids) p = removeClip(p, id, { ripple });
  }
  store.select([]);
  store.commit(p);
}
function addMarker() {
  const t = snapToFrame(store.playhead, store.project.settings.fps);
  store.commit({ ...store.project, markers: [...store.project.markers, { id: uid("m"), time: t, label: `Marker ${store.project.markers.length + 1}`, color: "#f5a623" }] });
}
// ---- quick effects & sounds at the playhead ----------------------------------------

const EFFECT_LENGTH = { zoom: 2, shake: 1, flash: 0.3, rainbow: 2, blur: 2, black_white: 2, spotlight: 2 };
function runOp(op) {
  try {
    const next = applyOperation(store.project, op);
    store.commit(next);
  } catch (e) {
    toast(e.message, { error: true });
  }
}
$("btnGraphics").onclick = (e) => {
  const t = snapToFrame(store.playhead, store.project.settings.fps);
  // Use the project's first image as the logo, if there is one.
  const logo = store.project.media.find((m) => m.isImage)?.id;
  menu(e.currentTarget, [
    ...Object.entries(GRAPHICS).map(([template, g]) => ({
      label: g.label,
      hint: `${g.duration}s`,
      action: () => {
        const before = new Set(store.project.clips.map((c) => c.id));
        const props = logo && g.fields.some((f) => f.key === "logo") ? { logo } : {};
        runOp({ op: "add_graphic", template, start: template === "outro" ? -1 : t, props });
        const added = store.project.clips.find((c) => !before.has(c.id));
        if (added) {
          store.select(added.id);
          if (template === "outro") store.setPlayhead(added.start + 2);
        }
      },
    })),
    "-",
    {
      label: "✨ Create a new animation with Claude…",
      action: () => {
        document.querySelector('.tab[data-tab="assistant"]').click();
        const box = $("prompt");
        box.value = `Create a new animation at ${snapToFrame(store.playhead, store.project.settings.fps).toFixed(1)}s: `;
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      },
    },
    { label: logo ? "Tip: graphics use your first imported image as the logo" : "Tip: import a PNG/JPG/SVG logo to use it in graphics", action: () => {} },
  ]);
};

$("btnEffects").onclick = (e) => {
  const t = snapToFrame(store.playhead, store.project.settings.fps);
  menu(e.currentTarget, [
    ...Object.entries(EFFECT_TYPES).map(([type, d]) => ({
      label: d.label,
      hint: `${EFFECT_LENGTH[type]}s`,
      action: () => runOp({ op: "add_effect", type, start: t, end: t + EFFECT_LENGTH[type] }),
    })),
    "-",
    { label: "Slow motion (0.5×)", hint: "next 2s", action: () => runOp({ op: "slow_motion", start: t, end: t + 2, speed: 0.5 }) },
    { label: "Freeze frame", hint: "1s", action: () => runOp({ op: "freeze_frame", time: t, duration: 1 }) },
    { label: "Impact title", hint: "2s", action: () => runOp({ op: "add_text", start: t, end: t + 2, text: "WOW!", look: "impact" }) },
  ]);
};
$("btnSounds").onclick = (e) => {
  const t = snapToFrame(store.playhead, store.project.settings.fps);
  menu(e.currentTarget, Object.entries(SOUND_EFFECTS).map(([sound, d]) => ({
    label: d.label,
    hint: `${d.duration}s`,
    action: async () => {
      try {
        await ensureSounds([sound]);
        runOp({ op: "add_sound", sound, time: t, volume: 1 });
      } catch (err) {
        toast(err.message, { error: true });
      }
    },
  })));
};

$("btnSplit").onclick = splitAtPlayhead;
$("btnDelete").onclick = (e) => deleteSelection(e.shiftKey);
$("btnMarker").onclick = addMarker;

// ---- resizable timeline ------------------------------------------------------------------

(() => {
  const pane = document.querySelector(".timeline-pane");
  let startY = null;
  let startH = 0;
  try {
    const saved = localStorage.getItem("claudeEditor.timelineH");
    if (saved) document.getElementById("app").style.setProperty("--timeline-h", saved);
  } catch {}
  pane.addEventListener("mousedown", (e) => {
    if (e.offsetY > 4 || e.target !== pane) return;
    startY = e.clientY;
    startH = pane.getBoundingClientRect().height;
    e.preventDefault();
  });
  window.addEventListener("mousemove", (e) => {
    if (startY == null) return;
    const hh = Math.max(140, Math.min(window.innerHeight - 260, startH + (startY - e.clientY)));
    document.getElementById("app").style.setProperty("--timeline-h", hh + "px");
  });
  window.addEventListener("mouseup", () => {
    if (startY == null) return;
    startY = null;
    try {
      localStorage.setItem("claudeEditor.timelineH", document.getElementById("app").style.getPropertyValue("--timeline-h"));
    } catch {}
  });
})();

// ---- keyboard (Premiere Pro layout by default; see keymap.js) ----------------------------

const fpsNow = () => store.project.settings.fps;
const src = () => sourceActive();

function clipUnderPlayhead() {
  const p = store.project;
  const t = store.playhead;
  const sel = [...store.selection].map((id) => p.clips.find((c) => c.id === id)).find((c) => c && t >= c.start && t < clipEnd(c));
  return sel || videoClipAt(p, t);
}

function liftOrExtract(ripple) {
  const a = store.markIn;
  const b = store.markOut;
  if (a == null || b == null || b <= a) return toast("Mark an In (I) and Out (O) point on the timeline first.", { error: true });
  store.commit(deleteRange(store.project, a, b, { ripple }));
  store.markIn = store.markOut = null;
  store.setPlayhead(a);
  toast(`${ripple ? "Extracted" : "Lifted"} ${(b - a).toFixed(2)}s`, { ms: 1500 });
}

function trimQW(which) {
  const p = store.project;
  const t = snapToFrame(store.playhead, fpsNow());
  const sel = [...store.selection].map((id) => p.clips.find((c) => c.id === id)).find((c) => c && t > c.start && t < clipEnd(c));
  const c = sel || videoClipAt(p, t);
  const next = trimToPlayhead(p, t, which, c?.trackId || null);
  if (!next) return toast("Put the playhead inside a clip first.", { error: true });
  store.commit(next);
  if (which === "start" && c) store.setPlayhead(c.start);
}

const ACTIONS = {
  playPause: () => (src() ? $("btnPlay").click() : togglePlay()),
  shuttleForward: () => (src() ? sourceShuttle(1) : shuttle(1)),
  shuttleBack: () => (src() ? sourceShuttle(-1) : shuttle(-1)),
  stop: () => (src() ? sourceStop() : pause()),
  frameBack: () => (src() ? sourceStep(-1) : step(-1)),
  frameForward: () => (src() ? sourceStep(1) : step(1)),
  secondBack: () => (src() ? sourceStep(-Math.round(fpsNow())) : step(-Math.round(fpsNow()))),
  secondForward: () => (src() ? sourceStep(Math.round(fpsNow())) : step(Math.round(fpsNow()))),
  prevEdit: () => {
    pause();
    const pts = editPoints(store.project).filter((x) => x < store.playhead - 1e-3);
    store.setPlayhead(pts.length ? pts[pts.length - 1] : 0);
  },
  nextEdit: () => {
    pause();
    const x = editPoints(store.project).find((x) => x > store.playhead + 1e-3);
    if (x != null) store.setPlayhead(x);
  },
  goStart: () => (src() ? $("btnStart").click() : (pause(), store.setPlayhead(0))),
  goEnd: () => (src() ? $("btnEnd").click() : (pause(), store.setPlayhead(store.duration))),
  markIn: () => (src() ? sourceMarkIn() : ((store.markIn = snapToFrame(store.playhead, fpsNow())), store.markOut != null && store.markOut <= store.markIn && (store.markOut = null))),
  markOut: () => (src() ? sourceMarkOut() : ((store.markOut = snapToFrame(store.playhead, fpsNow())), store.markIn != null && store.markIn >= store.markOut && (store.markIn = null))),
  clearInOut: () => (src() ? sourceClearMarks() : (store.markIn = store.markOut = null)),
  gotoIn: () => store.markIn != null && store.setPlayhead(store.markIn),
  gotoOut: () => store.markOut != null && store.setPlayhead(store.markOut),
  markClip: () => {
    const c = clipUnderPlayhead();
    if (c) (store.markIn = c.start), (store.markOut = clipEnd(c));
  },
  lift: () => liftOrExtract(false),
  extract: () => liftOrExtract(true),
  insert: () => (sourceMediaId() ? sourceEdit("insert") : toast("Open a clip in the Source monitor first (double-click it in the media pool).", { ms: 3000 })),
  overwrite: () => (sourceMediaId() ? sourceEdit("overwrite") : toast("Open a clip in the Source monitor first (double-click it in the media pool).", { ms: 3000 })),
  matchFrame: () => {
    const c = clipUnderPlayhead();
    if (c?.mediaId) openSource(c.mediaId, srcAt(c, store.playhead));
  },
  toggleMonitor: () => setMonitor(store.viewerMode === "source" ? "program" : "source"),
  addEdit: () => splitAtPlayhead(),
  addEditAll: () => {
    const t = snapToFrame(store.playhead, fpsNow());
    const p = splitAt(store.project, t);
    if (p.clips.length !== store.project.clips.length) store.commit(p);
  },
  rippleTrimPrev: () => trimQW("start"),
  rippleTrimNext: () => trimQW("end"),
  delete: () => (store.selection.size ? deleteSelection(false) : liftOrExtract(false)),
  rippleDelete: () => (store.selection.size ? deleteSelection(true) : liftOrExtract(true)),
  toolSelect: () => store.setTool("select"),
  toolRazor: () => store.setTool("razor"),
  toolRipple: () => store.setTool("ripple"),
  toolRoll: () => store.setTool("roll"),
  snapping: () => {
    store.snapping = !store.snapping;
    $("snapToggle").checked = store.snapping;
    toast(`Snapping ${store.snapping ? "on" : "off"}`, { ms: 1200 });
  },
  marker: () => addMarker(),
  zoomIn: () => zoomBy(1.5),
  zoomOut: () => zoomBy(1 / 1.5),
  zoomFit: () => zoomToFit(),
  undo: () => store.undo(),
  redo: () => store.redo(),
  selectAll: () => store.select(store.project.clips.map((c) => c.id)),
  deselect: () => store.select([]),
  save: () => store.save().then(() => toast("Saved")),
  import: () => openImport(),
  export: () => openExport(),
  pageEdit: () => setPage("edit"),
  pageColor: () => setPage("color"),
  help: () => openShortcuts(),
};

document.addEventListener("keydown", (e) => {
  if (!store.project) return;
  const tag = document.activeElement?.tagName;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || document.querySelector(".modal-backdrop")) return;
  const action = actionFor(e);
  if (!action || !ACTIONS[action]) return;
  e.preventDefault();
  ACTIONS[action]();
  redraw();
});

export function openShortcuts() {
  const layout = currentLayout();
  const byAction = {};
  for (const [k, a] of Object.entries(LAYOUTS[layout].keys)) (byAction[a] ||= []).push(prettyKey(k));
  const sel = h("select", { class: "input", style: { width: "auto" }, onchange: (e) => {
    setLayout(e.target.value);
    updateToolTitles();
    m.close();
    openShortcuts();
  } }, ...Object.entries(LAYOUTS).map(([id, l]) => h("option", { value: id, selected: id === layout }, l.label)));
  const rows = Object.entries(ACTION_LABELS)
    .filter(([a]) => byAction[a])
    .map(([a, label]) => h("div", { class: "job-row", style: { padding: "4px 0" } }, h("div", { class: "grow" }, label), h("div", { style: { fontFamily: "var(--mono)", fontSize: "12px" } }, [...new Set(byAction[a])].join("  ·  "))));
  const m = modal("Keyboard shortcuts", [h("div", { class: "field" }, h("label", {}, "Layout"), sel), h("div", {}, rows)], { width: 620 });
}

function updateToolTitles() {
  const keys = LAYOUTS[currentLayout()].keys;
  const keyOf = (action) => Object.entries(keys).filter(([, a]) => a === action).map(([k]) => prettyKey(k))[0] || "";
  const t = { select: ["Selection tool", "toolSelect"], razor: ["Razor / blade tool", "toolRazor"], ripple: ["Ripple edit tool: drag a clip edge, later clips follow", "toolRipple"], roll: ["Rolling edit tool: drag a cut between two clips", "toolRoll"] };
  document.querySelectorAll(".tool").forEach((b) => {
    const [label, action] = t[b.dataset.tool] || [];
    if (label) b.title = `${label} (${keyOf(action)})`;
  });
}
updateToolTitles();

// ---- background jobs -------------------------------------------------------------------------

let lastJobsKey = "";
async function pollJobs() {
  try {
    const jobs = await api.get("/api/jobs");
    const active = jobs.filter((j) => j.status === "running" || j.status === "queued");
    const ind = $("jobsIndicator");
    ind.hidden = active.length === 0;
    if (active.length) {
      const avg = active.reduce((a, j) => a + j.progress, 0) / active.length;
      ind.innerHTML = `<span>${active.length === 1 ? active[0].label : active.length + " tasks running"}</span><span class="bar"><i style="width:${Math.round(avg * 100)}%"></i></span>`;
      ind.title = active.map((j) => `${j.label}: ${j.message || j.status} ${Math.round(j.progress * 100)}%`).join("\n");
      ind.onclick = active.some((j) => j.kind === "export") ? openExport : null;
    }
    // Refresh media when processing jobs are active or have just finished.
    const key = jobs.map((j) => j.id + j.status + Math.round(j.progress * 20)).join();
    if (key !== lastJobsKey) {
      lastJobsKey = key;
      if (jobs.some((j) => j.kind === "prepare" || j.kind === "transcribe")) await store.refreshMedia();
    }
    for (const j of jobs) {
      if (j.kind === "export" && j.status === "done" && !seenDone.has(j.id)) {
        seenDone.add(j.id);
        if (seenInit) toast(`Export finished: ${j.result?.file}`, { ms: 6000 });
      }
    }
    seenInit = true;
    setTimeout(pollJobs, active.length ? 800 : 2500);
  } catch {
    setTimeout(pollJobs, 4000);
  }
}
const seenDone = new Set();
let seenInit = false;

// ---- live updates (AI agents over MCP, other windows) ----------------------------------------

function connectEvents() {
  const es = new EventSource("/api/events");
  es.onmessage = (m) => {
    let e;
    try {
      e = JSON.parse(m.data);
    } catch {
      return;
    }
    if (e.type === "project" && e.id === store.project?.id && e.clientId !== CLIENT_ID) {
      const who = e.source === "mcp" ? "AI agent" : "Another window";
      store.reloadExternal({ version: e.version, label: e.label ? `${who}: ${e.label}` : `${who} changed the project` });
    } else if (e.type === "media" && e.id === store.project?.id) {
      store.refreshMedia();
    }
  };
  es.onerror = () => {
    es.close();
    setTimeout(connectEvents, 3000);
  };
}

window.addEventListener("beforeunload", (e) => {
  if (store.dirty) {
    store.save();
    e.preventDefault();
  }
});

boot()
  .then(() => (pollJobs(), connectEvents()))
  .catch((e) => toast("Failed to start: " + e.message, { error: true, ms: 10000 }));

// Handy for debugging from the browser console.
window.claudeEditor = { store };

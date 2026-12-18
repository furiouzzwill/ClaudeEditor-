// Source monitor (Premiere-style): view a media file on its own, mark In/Out,
// then Insert (,) or Overwrite (.) it into the timeline, or drag it in.
// The viewer switches between "Source" and "Program" (the timeline).

import { store } from "./state.js";
import { h, toast } from "./ui.js";
import { pause as pauseProgram, transport } from "./viewer.js";
import { mediaById, formatTimecode, insertClip, placeClip, snapToFrame, trackById, uid } from "/shared/timeline.js";

const stage = document.getElementById("stage");
const stageWrap = document.getElementById("stageWrap");
const tcCurrent = document.getElementById("tcCurrent");
const tcDuration = document.getElementById("tcDuration");
const btnPlay = document.getElementById("btnPlay");

const video = document.createElement("video");
video.className = "source-video";
video.playsInline = true;
video.preload = "auto";
video.draggable = true;
stage.append(video);

const marks = new Map(); // mediaId -> { in, out } (remembered per clip, like Premiere)
let mediaId = null;
let shuttleSpeed = 0;
let reverseTimer = null;

store.viewerMode = "program";

// ---- viewer head tabs and scrub bar -----------------------------------------------

const headLabel = document.querySelector(".viewer .pane-head span");
const tabs = h("div", { class: "monitor-tabs" },
  h("button", { class: "mon-tab", "data-mode": "source", onclick: () => setMode("source"), title: "Source monitor" }, "Source"),
  h("button", { class: "mon-tab active", "data-mode": "program", onclick: () => setMode("program"), title: "Program (timeline)" }, "Program")
);
headLabel.replaceWith(tabs);

const bar = h("div", { class: "source-bar", hidden: true });
const range = h("div", { class: "sb-range" });
const head = h("div", { class: "sb-head" });
bar.append(range, head);
stageWrap.after(bar);

const btnInsert = h("button", { class: "btn ghost", hidden: true, title: "Insert into the timeline at the playhead, shifting later clips (,)", onclick: () => edit("insert") }, "⤵ Insert");
const btnOverwrite = h("button", { class: "btn ghost", hidden: true, title: "Overwrite the timeline at the playhead (.)", onclick: () => edit("overwrite") }, "⤓ Overwrite");
document.querySelector(".transport-buttons").append(btnInsert, btnOverwrite);

const fps = () => store.project?.settings.fps || 30;
const cur = () => (mediaId ? mediaById(store.project, mediaId) : null);
const mk = () => marks.get(mediaId) || { in: null, out: null };

export function setMode(mode) {
  if (mode === "source" && !cur()) {
    toast("Double-click a video or audio file in the media pool to open it in the Source monitor.", { ms: 3500 });
    mode = "program";
  }
  store.viewerMode = mode;
  tabs.querySelectorAll(".mon-tab").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  const src = mode === "source";
  video.style.display = src ? "block" : "none";
  bar.hidden = !src;
  btnInsert.hidden = btnOverwrite.hidden = !src;
  stage.classList.toggle("source-mode", src);
  if (src) {
    pauseProgram();
    transport.override = { toggle, back: () => step(-1), fwd: () => step(1), start: () => seek(0), end: () => seek(video.duration || 0) };
  } else {
    stop();
    transport.override = null;
    tcCurrent.textContent = formatTimecode(store.playhead, fps());
    tcDuration.textContent = formatTimecode(store.duration, fps());
  }
  updateBar();
}

export function openSource(id, time = null) {
  const m = mediaById(store.project, id);
  if (!m || m.isImage || m.isLut || m.sfx) return;
  if (!m.proxy) return toast("This file is still being prepared.", { ms: 2500 });
  if (mediaId !== id) {
    mediaId = id;
    video.src = `/media/${id}/proxy`;
  }
  setMode("source");
  if (time != null) seek(time);
  else if (mk().in != null) seek(mk().in);
}

function seek(t) {
  stop();
  video.currentTime = Math.max(0, Math.min(video.duration || cur()?.duration || 0, t));
  updateBar();
}
export function step(n) {
  seek(snapToFrame(video.currentTime + n / fps(), fps()));
}
export function stop() {
  shuttleSpeed = 0;
  clearInterval(reverseTimer);
  reverseTimer = null;
  if (!video.paused) video.pause();
  btnPlay.textContent = "▶";
}
function toggle() {
  if (shuttleSpeed) stop();
  else shuttle(1);
}
export function shuttle(dir) {
  const same = Math.sign(shuttleSpeed) === Math.sign(dir) && shuttleSpeed;
  shuttleSpeed = same ? Math.max(-8, Math.min(8, shuttleSpeed * 2)) : dir;
  clearInterval(reverseTimer);
  reverseTimer = null;
  if (shuttleSpeed > 0) {
    video.playbackRate = shuttleSpeed;
    video.play().catch(() => {});
  } else {
    video.pause();
    const stepMs = 1000 / 15;
    reverseTimer = setInterval(() => {
      const t = video.currentTime + (shuttleSpeed * stepMs) / 1000;
      if (t <= 0) return stop();
      if (!video.seeking) video.currentTime = t;
    }, stepMs);
  }
  btnPlay.textContent = shuttleSpeed === 1 ? "⏸" : `${shuttleSpeed > 0 ? "▶▶" : "◀◀"}${Math.abs(shuttleSpeed)}×`;
}

export function markIn() {
  const m = mk();
  marks.set(mediaId, { in: snapToFrame(video.currentTime, fps()), out: m.out != null && m.out > video.currentTime ? m.out : null });
  updateBar();
}
export function markOut() {
  const m = mk();
  marks.set(mediaId, { in: m.in != null && m.in < video.currentTime ? m.in : null, out: snapToFrame(video.currentTime, fps()) });
  updateBar();
}
export function clearMarks() {
  marks.delete(mediaId);
  updateBar();
}

// The marked range (defaults: whole file / from In to the end).
function sourceRange() {
  const m = cur();
  const { in: a, out: b } = mk();
  const start = a ?? 0;
  const end = b ?? m.duration;
  return end - start > 0.04 ? [start, end] : null;
}

// Insert (ripple) or overwrite at the program In point, or the playhead.
export function edit(kind) {
  const m = cur();
  if (!m) return;
  const r = sourceRange();
  if (!r) return toast("Mark an In point before the Out point.", { error: true });
  const p = store.project;
  const sel = [...store.selection].map((id) => p.clips.find((c) => c.id === id)).find(Boolean);
  const wantKind = m.hasVideo ? "video" : "audio";
  const trackId = sel && trackById(p, sel.trackId)?.kind === wantKind ? sel.trackId : m.hasVideo ? "V1" : "A1";
  const at = snapToFrame(store.markIn ?? store.playhead, fps());
  const clip = { id: uid(), trackId, mediaId: m.id, start: at, in: r[0], out: r[1], volume: 1, fit: "fit" };
  store.commit(kind === "insert" ? insertClip(p, clip) : placeClip(p, clip));
  store.markIn = store.markOut = null;
  store.setPlayhead(at + (r[1] - r[0]));
  toast(`${kind === "insert" ? "Inserted" : "Overwrote"} ${(r[1] - r[0]).toFixed(1)}s of ${m.name}`, { ms: 1800 });
}

// ---- scrub bar & timecode --------------------------------------------------------------

function updateBar() {
  const m = cur();
  if (store.viewerMode !== "source" || !m) return;
  const d = video.duration || m.duration || 1;
  const { in: a, out: b } = mk();
  range.style.left = `${((a ?? 0) / d) * 100}%`;
  range.style.width = `${(((b ?? d) - (a ?? 0)) / d) * 100}%`;
  range.classList.toggle("marked", a != null || b != null);
  head.style.left = `${(video.currentTime / d) * 100}%`;
  tcCurrent.textContent = formatTimecode(video.currentTime, fps());
  const r = sourceRange();
  tcDuration.textContent = r ? `${a != null || b != null ? "In→Out " : ""}${formatTimecode(r[1] - r[0], fps())}` : "--";
}
video.addEventListener("timeupdate", updateBar);
video.addEventListener("seeked", updateBar);
video.addEventListener("loadedmetadata", updateBar);
video.addEventListener("ended", stop);
(function loop() {
  if (store.viewerMode === "source" && !video.paused) updateBar();
  requestAnimationFrame(loop);
})();

bar.addEventListener("pointerdown", (e) => {
  bar.setPointerCapture(e.pointerId);
  const go = (ev) => {
    const r = bar.getBoundingClientRect();
    seek(((ev.clientX - r.left) / r.width) * (video.duration || cur()?.duration || 0));
  };
  go(e);
  bar.onpointermove = (ev) => ev.buttons && go(ev);
});

// Drag the source picture onto the timeline to place the marked range there.
video.addEventListener("dragstart", (e) => {
  const r = sourceRange();
  if (!r) return e.preventDefault();
  window.__draggingMedia = mediaId;
  window.__draggingRange = r;
  e.dataTransfer.setData("text/plain", cur().name);
  e.dataTransfer.effectAllowed = "copy";
});
video.addEventListener("dragend", () => {
  window.__draggingMedia = null;
  window.__draggingRange = null;
});

export const sourceActive = () => store.viewerMode === "source" && !!cur();
export const sourceMediaId = () => mediaId;

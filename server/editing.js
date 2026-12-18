// The editing service: applies timeline operations to a saved project. Used by
// the MCP server (any AI client) and available to anything server-side.
// Every change bumps the project version, is broadcast to open editor windows
// (which update live), and is recorded so it can be undone.

import * as store from "./store.js";
import { registerMedia } from "./media.js";
import { sfxFile } from "./sfx.js";
import { broadcast } from "./events.js";
import { applyOperations, timelineDuration, SOUND_EFFECTS } from "../shared/timeline.js";

const EDIT_KEYS = ["name", "settings", "tracks", "clips", "markers"];
const history = new Map(); // projectId -> [{ label, snapshot }]

// The project to use when a caller doesn't name one: the most recently edited.
export async function resolveProjectId(id) {
  if (id) return id;
  const list = await store.listProjects();
  if (!list.length) throw new Error("There are no projects yet. Create one with create_project.");
  return list[0].id;
}

// Import any built-in sound effects the operations use.
export async function ensureSounds(projectId, ops) {
  const p = await store.getProject(projectId);
  const want = [...new Set(ops.filter((o) => o.op === "add_sound").map((o) => String(o.sound).toLowerCase()))];
  for (const sound of want) {
    if (!SOUND_EFFECTS[sound] || p.media.some((m) => m.sfx === sound)) continue;
    const file = await sfxFile(sound);
    await registerMedia(projectId, { filePath: file, name: `SFX · ${SOUND_EFFECTS[sound].label}`, extra: { sfx: sound } });
  }
}

export async function applyOps(projectId, ops, { label = "AI edit", source = "mcp" } = {}) {
  if (!Array.isArray(ops) || !ops.length) throw new Error("No operations given");
  await ensureSounds(projectId, ops);
  let result;
  let before;
  const saved = await store.updateProject(projectId, (p) => {
    before = JSON.stringify(Object.fromEntries(EDIT_KEYS.map((k) => [k, p[k]])));
    result = applyOperations(p, ops);
    if (!result.applied.length) return p;
    for (const k of EDIT_KEYS) p[k] = result.project[k];
    p.version = (p.version || 0) + 1;
    return p;
  });
  if (result.applied.length) {
    const h = history.get(projectId) || [];
    h.push({ label, snapshot: before });
    if (h.length > 50) h.shift();
    history.set(projectId, h);
    broadcast({ type: "project", id: projectId, version: saved.version, source, label });
  }
  return {
    applied: result.applied.length,
    total: ops.length,
    error: result.error,
    duration: timelineDuration(saved),
    clips: saved.clips.length,
    version: saved.version,
  };
}

// Undo the most recent change made through this service.
export async function undo(projectId, { source = "mcp" } = {}) {
  const h = history.get(projectId) || [];
  const last = h.pop();
  if (!last) throw new Error("Nothing to undo (only changes made by AI tools are undoable here; use Cmd/Ctrl+Z in the editor for yours).");
  const snap = JSON.parse(last.snapshot);
  const saved = await store.updateProject(projectId, (p) => {
    Object.assign(p, snap);
    p.version = (p.version || 0) + 1;
    return p;
  });
  broadcast({ type: "project", id: projectId, version: saved.version, source, label: `Undo: ${last.label}` });
  return { undone: last.label, version: saved.version };
}

// Notify windows of a change saved by one of them (so other windows refresh).
export function notifySaved(projectId, version, clientId) {
  broadcast({ type: "project", id: projectId, version, source: "ui", clientId });
}

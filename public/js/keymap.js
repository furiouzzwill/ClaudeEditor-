// Keyboard layouts. "Premiere Pro" is the default; "DaVinci Resolve" keeps
// Resolve's tool keys. Keys are written like "mod+k" (mod = Cmd on Mac, Ctrl
// elsewhere), "shift+delete", "alt+x", ";", "'", ",", ".", "up", "space".

export const ACTION_LABELS = {
  playPause: "Play / pause",
  shuttleForward: "Shuttle forward (press again for 2×, 4×, 8×)",
  shuttleBack: "Shuttle backward (press again for faster)",
  stop: "Stop",
  frameBack: "Back one frame",
  frameForward: "Forward one frame",
  secondBack: "Back one second",
  secondForward: "Forward one second",
  prevEdit: "Go to previous edit point",
  nextEdit: "Go to next edit point",
  goStart: "Go to start",
  goEnd: "Go to end",
  markIn: "Mark In",
  markOut: "Mark Out",
  markClip: "Mark the clip under the playhead",
  clearInOut: "Clear In and Out",
  gotoIn: "Go to In",
  gotoOut: "Go to Out",
  lift: "Lift (remove In→Out, leave a gap)",
  extract: "Extract (remove In→Out and close the gap)",
  insert: "Insert from Source monitor",
  overwrite: "Overwrite from Source monitor",
  matchFrame: "Match frame (open the clip in the Source monitor)",
  toggleMonitor: "Switch Source / Program monitor",
  addEdit: "Add edit (cut) at the playhead",
  addEditAll: "Add edit on all tracks",
  rippleTrimPrev: "Ripple trim clip start to playhead (Q)",
  rippleTrimNext: "Ripple trim clip end to playhead (W)",
  delete: "Delete (leave a gap)",
  rippleDelete: "Ripple delete",
  toolSelect: "Selection tool",
  toolRazor: "Razor / blade tool",
  toolRipple: "Ripple edit tool",
  toolRoll: "Rolling edit tool",
  snapping: "Toggle snapping",
  marker: "Add marker",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  zoomFit: "Zoom to fit",
  undo: "Undo",
  redo: "Redo",
  selectAll: "Select all",
  deselect: "Deselect",
  save: "Save",
  import: "Import media",
  export: "Export",
  pageEdit: "Edit page",
  pageColor: "Color page",
  help: "Show keyboard shortcuts",
};

const COMMON = {
  space: "playPause",
  l: "shuttleForward",
  j: "shuttleBack",
  k: "stop",
  left: "frameBack",
  right: "frameForward",
  "shift+left": "secondBack",
  "shift+right": "secondForward",
  up: "prevEdit",
  down: "nextEdit",
  home: "goStart",
  end: "goEnd",
  i: "markIn",
  o: "markOut",
  "shift+i": "gotoIn",
  "shift+o": "gotoOut",
  "alt+x": "clearInOut",
  ";": "lift",
  "'": "extract",
  ",": "insert",
  ".": "overwrite",
  f: "matchFrame",
  "shift+2": "toggleMonitor",
  delete: "delete",
  backspace: "delete",
  "shift+delete": "rippleDelete",
  "shift+backspace": "rippleDelete",
  "alt+delete": "rippleDelete",
  "alt+backspace": "rippleDelete",
  m: "marker",
  "=": "zoomIn",
  "+": "zoomIn",
  "shift++": "zoomIn",
  "-": "zoomOut",
  "mod+z": "undo",
  "mod+shift+z": "redo",
  "mod+y": "redo",
  "mod+a": "selectAll",
  "mod+shift+a": "deselect",
  escape: "deselect",
  "mod+s": "save",
  "mod+i": "import",
  "mod+m": "export",
  "mod+e": "export",
  "shift+4": "pageEdit",
  "shift+5": "pageColor",
  "?": "help",
  "shift+/": "help",
};

export const LAYOUTS = {
  premiere: {
    label: "Premiere Pro",
    keys: {
      ...COMMON,
      v: "toolSelect",
      c: "toolRazor",
      b: "toolRipple",
      n: "toolRoll",
      s: "snapping",
      x: "markClip",
      q: "rippleTrimPrev",
      w: "rippleTrimNext",
      "mod+k": "addEdit",
      "mod+shift+k": "addEditAll",
      "\\": "zoomFit",
    },
  },
  resolve: {
    label: "DaVinci Resolve",
    keys: {
      ...COMMON,
      a: "toolSelect",
      v: "toolSelect",
      b: "toolRazor",
      t: "toolRipple",
      u: "toolRoll",
      n: "snapping",
      x: "markClip",
      "mod+b": "addEdit",
      "mod+\\": "addEdit",
      "mod+shift+[": "rippleTrimPrev",
      "mod+shift+]": "rippleTrimNext",
      "shift+z": "zoomFit",
    },
  },
};

export function currentLayout() {
  try {
    const v = localStorage.getItem("claudeEditor.keys");
    if (LAYOUTS[v]) return v;
  } catch {}
  return "premiere";
}
export function setLayout(id) {
  try {
    localStorage.setItem("claudeEditor.keys", id);
  } catch {}
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

// Turn a KeyboardEvent into a key spec like "mod+shift+k".
export function keySpec(e) {
  const k = e.key;
  let name =
    k === " " ? "space" : k === "ArrowLeft" ? "left" : k === "ArrowRight" ? "right" : k === "ArrowUp" ? "up" : k === "ArrowDown" ? "down" : k.length === 1 ? k.toLowerCase() : k.toLowerCase();
  // Shifted digits/symbols: use the physical key so "shift+4" works everywhere.
  if (e.shiftKey && /^Digit\d$/.test(e.code)) name = e.code.slice(5);
  if (e.shiftKey && e.code === "Slash") name = "/";
  if (k === "?") return "?";
  const parts = [];
  if (isMac ? e.metaKey : e.ctrlKey) parts.push("mod");
  if (e.altKey) parts.push("alt");
  if (e.shiftKey && name !== "?") parts.push("shift");
  // Alt changes e.key on Mac (e.g. Alt+X = "≈"), so use the physical key.
  if (e.altKey && /^Key[A-Z]$/.test(e.code)) name = e.code.slice(3).toLowerCase();
  parts.push(name);
  return parts.join("+");
}

export function actionFor(e, layout = currentLayout()) {
  const spec = keySpec(e);
  return LAYOUTS[layout].keys[spec] || null;
}

// Pretty key text for the shortcut list, e.g. "⌘K" or "Ctrl+K".
export function prettyKey(spec) {
  // "shift++" is Shift and the "+" key.
  const parts = spec === "+" ? ["+"] : spec.endsWith("++") ? [...spec.slice(0, -2).split("+").filter(Boolean), "+"] : spec.split("+");
  return parts
    .map((p) =>
      p === "mod" ? (isMac ? "⌘" : "Ctrl") : p === "alt" ? (isMac ? "⌥" : "Alt") : p === "shift" ? "Shift" : p === "space" ? "Space" : p === "up" ? "↑" : p === "down" ? "↓" : p === "left" ? "←" : p === "right" ? "→" : p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)
    )
    .join(isMac ? "" : "+");
}

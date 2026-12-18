// Color grading (DaVinci-style primaries, wheels and curves).
//
// A clip's grade is a small object of numbers. It is turned into a 3D LUT by
// buildLut(): the browser preview samples that LUT on the GPU (WebGL), and the
// export hands the very same LUT to FFmpeg (lut3d). One source of truth, so the
// graded preview and the exported video match.
//
// All math works on display-referred (gamma-encoded) RGB in 0..1, in this
// order, similar to a Resolve primary node:
//   exposure → white balance → offset → lift/gamma/gain → contrast →
//   highlights/shadows → saturation → curves → creative LUT
//
// grade = {
//   exposure: 0,          // stops, -4..4
//   contrast: 1,          // 0..3, around `pivot`
//   pivot: 0.435,
//   saturation: 1,        // 0..3
//   temperature: 0,       // -1 (cool) .. 1 (warm)
//   tint: 0,              // -1 (green) .. 1 (magenta)
//   highlights: 0,        // -1..1
//   shadows: 0,           // -1..1
//   lift, gamma, gain, offset: { r, g, b, y },   // wheels: color shift + master, each -1..1
//   curves: { y, r, g, b },   // arrays of [x, y] points (0..1), or null
//   lut: { id, strength } | null,   // an imported .cube LUT (media id), 0..1
//   bypass: false
// }

const WHEEL = () => ({ r: 0, g: 0, b: 0, y: 0 });

export function defaultGrade() {
  return {
    exposure: 0,
    contrast: 1,
    pivot: 0.435,
    saturation: 1,
    temperature: 0,
    tint: 0,
    highlights: 0,
    shadows: 0,
    lift: WHEEL(),
    gamma: WHEEL(),
    gain: WHEEL(),
    offset: WHEEL(),
    curves: { y: null, r: null, g: null, b: null },
    lut: null,
    bypass: false,
  };
}

const clampN = (v, def, a, b) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(a, Math.min(b, n)) : def;
};

function normCurve(pts) {
  if (!Array.isArray(pts) || pts.length < 2) return null;
  const p = pts
    .map((q) => [clampN(q?.[0], NaN, 0, 1), clampN(q?.[1], NaN, 0, 1)])
    .filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]))
    .sort((a, b) => a[0] - b[0])
    .slice(0, 16);
  // Drop points with duplicate x
  const out = [];
  for (const q of p) if (!out.length || q[0] - out[out.length - 1][0] > 1e-3) out.push(q);
  if (out.length < 2) return null;
  const identity = out.every(([x, y]) => Math.abs(x - y) < 1e-4);
  return identity ? null : out;
}

// Merge a (partial) grade onto defaults, clamping every value.
export function normalizeGrade(g) {
  const d = defaultGrade();
  if (!g || typeof g !== "object") return d;
  const out = {
    exposure: clampN(g.exposure, d.exposure, -4, 4),
    contrast: clampN(g.contrast, d.contrast, 0, 3),
    pivot: clampN(g.pivot, d.pivot, 0.05, 0.95),
    saturation: clampN(g.saturation, d.saturation, 0, 3),
    temperature: clampN(g.temperature, d.temperature, -1, 1),
    tint: clampN(g.tint, d.tint, -1, 1),
    highlights: clampN(g.highlights, d.highlights, -1, 1),
    shadows: clampN(g.shadows, d.shadows, -1, 1),
    curves: {},
    lut: null,
    bypass: !!g.bypass,
  };
  for (const w of ["lift", "gamma", "gain", "offset"]) {
    out[w] = {};
    for (const c of ["r", "g", "b", "y"]) out[w][c] = clampN(g[w]?.[c], 0, -1, 1);
  }
  for (const c of ["y", "r", "g", "b"]) out.curves[c] = normCurve(g.curves?.[c]);
  if (g.lut && typeof g.lut.id === "string" && g.lut.id) out.lut = { id: g.lut.id, strength: clampN(g.lut.strength, 1, 0, 1) };
  return out;
}

export function isNeutral(g) {
  if (!g || g.bypass) return true;
  const n = normalizeGrade(g);
  const d = defaultGrade();
  if (n.lut && n.lut.strength > 0) return false;
  for (const k of ["exposure", "contrast", "saturation", "temperature", "tint", "highlights", "shadows"]) if (Math.abs(n[k] - d[k]) > 1e-6) return false;
  for (const w of ["lift", "gamma", "gain", "offset"]) for (const c of ["r", "g", "b", "y"]) if (Math.abs(n[w][c]) > 1e-6) return false;
  return !Object.values(n.curves).some(Boolean);
}

// The LUTs a grade needs loaded (imported .cube media ids).
export const gradeLutIds = (g) => (g?.lut?.id && !g.bypass ? [g.lut.id] : []);

// ---- curves: monotone cubic (Fritsch–Carlson), no overshoot -----------------

function curveFn(pts) {
  if (!pts) return null;
  const pp = [...pts];
  if (pp[0][0] > 0) pp.unshift([0, pp[0][1]]);
  if (pp[pp.length - 1][0] < 1) pp.push([1, pp[pp.length - 1][1]]);
  const n = pp.length;
  const xs = pp.map((p) => p[0]);
  const ys = pp.map((p) => p[1]);
  const d = [];
  const m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  // Pre-sample into a 1024-entry table for speed.
  const N = 1024;
  const table = new Float32Array(N + 1);
  let seg = 0;
  for (let k = 0; k <= N; k++) {
    const x = k / N;
    while (seg < n - 2 && x > xs[seg + 1]) seg++;
    const h = xs[seg + 1] - xs[seg];
    const t = (x - xs[seg]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    table[k] =
      (2 * t3 - 3 * t2 + 1) * ys[seg] + (t3 - 2 * t2 + t) * h * m[seg] + (-2 * t3 + 3 * t2) * ys[seg + 1] + (t3 - t2) * h * m[seg + 1];
  }
  return (x) => {
    if (x <= 0) return table[0];
    if (x >= 1) return table[N];
    const f = x * N;
    const i = Math.floor(f);
    return table[i] + (table[i + 1] - table[i]) * (f - i);
  };
}

// Sample the curve at evenly spaced points (for drawing the curve editor).
export function sampleCurve(pts, steps = 128) {
  const f = curveFn(normCurve(pts) || [[0, 0], [1, 1]]) || ((x) => x);
  return Array.from({ length: steps + 1 }, (_, i) => [i / steps, f(i / steps)]);
}

// ---- .cube LUT files --------------------------------------------------------

// Parse an Adobe/Resolve .cube 3D LUT. Returns { size, data: Float32Array } with
// data in .cube order (red changes fastest), 3 floats per entry, in 0..1.
export function parseCube(text) {
  let size = 0;
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  const vals = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if (key === "LUT_3D_SIZE") size = parseInt(parts[1], 10);
    else if (key === "LUT_1D_SIZE") throw new Error("1D .cube LUTs aren't supported; use a 3D LUT");
    else if (key === "DOMAIN_MIN") min = parts.slice(1, 4).map(Number);
    else if (key === "DOMAIN_MAX") max = parts.slice(1, 4).map(Number);
    else if (key === "TITLE" || key === "LUT_3D_INPUT_RANGE") continue;
    else if (/^[-+.\deE]/.test(parts[0]) && parts.length >= 3) vals.push(+parts[0], +parts[1], +parts[2]);
  }
  if (!size || size < 2 || size > 128) throw new Error("Not a valid 3D .cube LUT (missing LUT_3D_SIZE)");
  if (vals.length !== size * size * size * 3) throw new Error(`The LUT should have ${size ** 3} entries but has ${vals.length / 3}`);
  const data = new Float32Array(vals.length);
  for (let i = 0; i < vals.length; i++) {
    const c = i % 3;
    data[i] = Math.max(0, Math.min(1, (vals[i] - min[c]) / (max[c] - min[c] || 1)));
  }
  return { size, data };
}

function sampleLut(lut, r, g, b) {
  const n = lut.size;
  const f = (v) => Math.max(0, Math.min(n - 1, v * (n - 1)));
  const x = f(r);
  const y = f(g);
  const z = f(b);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const z0 = Math.floor(z);
  const x1 = Math.min(n - 1, x0 + 1);
  const y1 = Math.min(n - 1, y0 + 1);
  const z1 = Math.min(n - 1, z0 + 1);
  const dx = x - x0;
  const dy = y - y0;
  const dz = z - z0;
  const idx = (i, j, k) => 3 * (i + n * (j + n * k));
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const v = (i, j, k) => lut.data[idx(i, j, k) + c];
    const c00 = v(x0, y0, z0) * (1 - dx) + v(x1, y0, z0) * dx;
    const c10 = v(x0, y1, z0) * (1 - dx) + v(x1, y1, z0) * dx;
    const c01 = v(x0, y0, z1) * (1 - dx) + v(x1, y0, z1) * dx;
    const c11 = v(x0, y1, z1) * (1 - dx) + v(x1, y1, z1) * dx;
    out[c] = (c00 * (1 - dy) + c10 * dy) * (1 - dz) + (c01 * (1 - dy) + c11 * dy) * dz;
  }
  return out;
}

// ---- the grade itself ---------------------------------------------------------

const LUMA = [0.2126, 0.7152, 0.0722];
const luma = (c) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
const toLin = (v) => Math.pow(Math.max(0, v), 2.2);
const toGam = (v) => Math.pow(Math.max(0, v), 1 / 2.2);

// Returns a function rgb(0..1) -> rgb(0..1) for a grade. `luts` maps LUT ids
// to parsed LUTs ({ size, data }).
export function gradeFunction(grade, luts = {}) {
  const g = normalizeGrade(grade);
  const ev = Math.pow(2, g.exposure);
  const wb = [1 + 0.16 * g.temperature + 0.04 * g.tint, 1 - 0.1 * g.tint, 1 - 0.16 * g.temperature + 0.04 * g.tint];
  const ch = ["r", "g", "b"];
  const off = ch.map((c) => (g.offset[c] + g.offset.y) * 0.25);
  const lift = ch.map((c) => (g.lift[c] + g.lift.y) * 0.25);
  const gain = ch.map((c) => 1 + (g.gain[c] + g.gain.y));
  const gam = ch.map((c) => Math.pow(2, -(g.gamma[c] + g.gamma.y) * 1.2));
  const cY = curveFn(g.curves.y);
  const cC = ch.map((c) => curveFn(g.curves[c]));
  const lut = g.lut && luts[g.lut.id] ? luts[g.lut.id] : null;
  const lutK = g.lut ? g.lut.strength : 0;

  return (r, gg, b) => {
    let c = [r, gg, b];
    // exposure + white balance, in (approximately) linear light
    if (ev !== 1 || g.temperature || g.tint) c = c.map((v, i) => toGam(toLin(v) * ev * wb[i]));
    // offset
    c = c.map((v, i) => v + off[i]);
    // lift / gain / gamma
    c = c.map((v, i) => {
      let o = v * (1 - lift[i]) + lift[i];
      o *= gain[i];
      return o > 0 ? Math.pow(o, gam[i]) : o;
    });
    // contrast
    if (g.contrast !== 1) c = c.map((v) => (v - g.pivot) * g.contrast + g.pivot);
    // highlights / shadows (luma-weighted)
    if (g.highlights || g.shadows) {
      const y = Math.max(0, Math.min(1, luma(c)));
      const add = g.highlights * 0.25 * y * y + g.shadows * 0.25 * (1 - y) * (1 - y);
      c = c.map((v) => v + add);
    }
    // saturation
    if (g.saturation !== 1) {
      const y = luma(c);
      c = c.map((v) => y + (v - y) * g.saturation);
    }
    c = c.map((v) => Math.max(0, Math.min(1, v)));
    // curves
    if (cY) c = c.map(cY);
    c = c.map((v, i) => (cC[i] ? cC[i](v) : v));
    // creative LUT
    if (lut && lutK > 0) {
      const l = sampleLut(lut, c[0], c[1], c[2]);
      c = c.map((v, i) => v + (l[i] - v) * lutK);
    }
    return [Math.max(0, Math.min(1, c[0])), Math.max(0, Math.min(1, c[1])), Math.max(0, Math.min(1, c[2]))];
  };
}

// A 3D LUT for a grade: { size, data } in .cube order (red fastest).
export function buildLut(grade, luts = {}, size = 33) {
  const fn = gradeFunction(grade, luts);
  const data = new Float32Array(size * size * size * 3);
  let i = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const o = fn(r / (size - 1), g / (size - 1), b / (size - 1));
        data[i++] = o[0];
        data[i++] = o[1];
        data[i++] = o[2];
      }
    }
  }
  return { size, data };
}

export function lutToCube({ size, data }, title = "grade") {
  const lines = [`TITLE "${title.replace(/"/g, "")}"`, `LUT_3D_SIZE ${size}`, "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1"];
  for (let i = 0; i < data.length; i += 3) lines.push(`${data[i].toFixed(6)} ${data[i + 1].toFixed(6)} ${data[i + 2].toFixed(6)}`);
  return lines.join("\n") + "\n";
}

// Convert a wheel puck position (x, y in -1..1, inside the unit disk) to an
// RGB shift that sums to zero (a pure color shift), and back.
export function wheelToRgb(x, y) {
  const s = Math.min(1, Math.hypot(x, y));
  const a = Math.atan2(y, x);
  const r = s * Math.cos(a);
  const g = s * Math.cos(a - (2 * Math.PI) / 3);
  const b = s * Math.cos(a + (2 * Math.PI) / 3);
  return { r: r * 0.5, g: g * 0.5, b: b * 0.5 };
}
export function rgbToWheel({ r = 0, g = 0, b = 0 }) {
  // Inverse of wheelToRgb (projects onto the zero-sum plane).
  const m = (r + g + b) / 3;
  const R = (r - m) * 2;
  const G = (g - m) * 2;
  const B = (b - m) * 2;
  const x = (2 / 3) * (R - 0.5 * G - 0.5 * B);
  const y = (2 / 3) * ((Math.sqrt(3) / 2) * G - (Math.sqrt(3) / 2) * B);
  return { x, y };
}

// Gray-world auto balance from sampled pixels (Uint8 RGBA). Returns a partial
// grade (temperature, tint, and a gentle exposure/contrast correction).
export function autoBalance(pixels) {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  const ys = [];
  for (let i = 0; i < pixels.length; i += 4) {
    const R = pixels[i] / 255;
    const G = pixels[i + 1] / 255;
    const B = pixels[i + 2] / 255;
    const y = luma([R, G, B]);
    ys.push(y);
    if (y < 0.05 || y > 0.95) continue; // ignore clipped areas
    r += toLin(R);
    g += toLin(G);
    b += toLin(B);
    n++;
  }
  if (!n) return {};
  r /= n;
  g /= n;
  b /= n;
  // Solve the white-balance multipliers used in gradeFunction for r ≈ g ≈ b.
  const temperature = Math.max(-1, Math.min(1, (b - r) / (r + b) / 0.16 / 1));
  const tint = Math.max(-1, Math.min(1, (g - (r + b) / 2) / g / 0.1 / 1.2));
  ys.sort((a, c) => a - c);
  const lo = ys[Math.floor(ys.length * 0.01)];
  const hi = ys[Math.floor(ys.length * 0.99)];
  const mid = ys[Math.floor(ys.length * 0.5)];
  const contrast = hi - lo > 0.05 ? Math.max(0.8, Math.min(1.4, 0.92 / (hi - lo))) : 1;
  const exposure = mid > 0.02 ? Math.max(-1.5, Math.min(1.5, Math.log2(0.42 / mid) * 0.5)) : 0;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  return { temperature: r3(temperature), tint: r3(tint), contrast: r3(contrast), exposure: r3(exposure) };
}

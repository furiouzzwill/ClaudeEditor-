// Renders still frames of the edit on the server, so AI clients can see what
// they're doing: the program (video tracks with their color grades, titles and
// animated graphics) at a timeline time, or a source file at a source time.
// FX-track effects (zoom, flash, shake…) aren't drawn in these stills.

import fsp from "node:fs/promises";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { run, FFMPEG } from "./ffmpeg.js";
import { mediaDir } from "./store.js";
import { loadGraphicImages } from "./render.js"; // also registers the fonts
import { loadLut } from "./media.js";
import { drawGraphic, fontFamily } from "../shared/graphics.js";
import { clipEnd, mediaById, srcAt, trackById, videoTracksBottomUp } from "../shared/timeline.js";
import { gradeFunction, isNeutral, gradeLutIds } from "../shared/color.js";

// One frame of a media file's proxy at a source time, as a loaded image.
async function sourceFrame(m, t, height) {
  const proxy = path.join(mediaDir(m.id), m.hasVideo ? "proxy.mp4" : "");
  const { stdout } = await run(
    FFMPEG,
    ["-hide_banner", "-nostdin", "-v", "error", "-ss", Math.max(0, t).toFixed(3), "-i", m.proxy ? proxy : m.path, "-frames:v", "1", "-vf", `scale=-2:${height}`, "-f", "image2pipe", "-vcodec", "png", "-"],
    { binary: true }
  );
  return loadImage(stdout);
}

function applyGrade(ctx, w, h, grade, luts) {
  const fn = gradeFunction(grade, luts);
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const o = fn(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255);
    px[i] = o[0] * 255;
    px[i + 1] = o[1] * 255;
    px[i + 2] = o[2] * 255;
  }
  ctx.putImageData(data, 0, 0);
}

// The program output at timeline time t, `width` pixels wide. Returns JPEG.
export async function programFrame(project, t, width = 960) {
  const { width: W, height: H } = project.settings;
  const s = width / W;
  const cw = Math.round(W * s);
  const ch = Math.round(H * s);
  const canvas = createCanvas(cw, ch);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, cw, ch);
  const at = (trackId) => project.clips.find((c) => c.trackId === trackId && t >= c.start - 1e-6 && t < clipEnd(c) - 1e-6);

  // Video tracks, bottom to top
  for (const [i, tr] of videoTracksBottomUp(project).entries()) {
    const c = at(tr.id);
    const m = c?.mediaId ? mediaById(project, c.mediaId) : null;
    if (!c || !m?.hasVideo) continue;
    let img;
    try {
      img = await sourceFrame(m, srcAt(c, t), Math.min(1080, Math.round(ch * 1.2)));
    } catch {
      continue;
    }
    const k = c.fit === "fill" ? Math.max(cw / img.width, ch / img.height) : Math.min(cw / img.width, ch / img.height);
    const w = Math.round(img.width * k);
    const h = Math.round(img.height * k);
    const layer = createCanvas(w, h);
    const lctx = layer.getContext("2d");
    lctx.drawImage(img, 0, 0, w, h);
    if (c.grade && !isNeutral(c.grade)) {
      const luts = {};
      for (const id of gradeLutIds(c.grade)) {
        const lm = mediaById(project, id);
        if (lm?.isLut) luts[id] = await loadLut(id, lm.lutSize);
      }
      applyGrade(lctx, w, h, c.grade, luts);
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, cw, ch);
    ctx.clip();
    ctx.drawImage(layer, (cw - w) / 2, (ch - h) / 2);
    ctx.restore();
    void i;
  }

  // Titles and graphics are drawn in project pixels, scaled down.
  ctx.save();
  ctx.scale(s, s);
  for (const c of project.clips) {
    if (!(t >= c.start && t < clipEnd(c))) continue;
    const kind = trackById(project, c.trackId)?.kind;
    if (kind === "text" && c.text) drawTitle(ctx, c, W, H);
  }
  for (const c of project.clips) {
    if (!c.graphic || !(t >= c.start && t < clipEnd(c))) continue;
    const images = await loadGraphicImages(c);
    drawGraphic(ctx, c, t - c.start, W, H, { images, makeCanvas: (w, h) => createCanvas(w, h) });
  }
  ctx.restore();
  return canvas.encode("jpeg", 85);
}

function drawTitle(ctx, c, W, H) {
  const st = c.style || {};
  const size = (st.size || 56) * (H / 1080);
  ctx.font = `${Math.round(size)}px ${fontFamily(700)}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const lines = String(c.text).split("\n");
  const lh = size * 1.2;
  const blockH = lines.length * lh;
  let y = st.position === "top" ? H * 0.08 + size : st.position === "center" ? (H - blockH) / 2 + size : H * 0.88 - blockH + size;
  for (const line of lines) {
    const w = ctx.measureText(line).width;
    if (st.box !== false) {
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      const pad = 18 * (H / 1080);
      ctx.fillRect(W / 2 - w / 2 - pad, y - size - pad / 2, w + pad * 2, lh + pad / 2);
    }
    if (st.outline) {
      ctx.lineWidth = 7 * (H / 1080);
      ctx.strokeStyle = "#000";
      ctx.lineJoin = "round";
      ctx.strokeText(line, W / 2, y);
    }
    ctx.fillStyle = st.color || "#fff";
    ctx.fillText(line, W / 2, y);
    y += lh;
  }
}

// A source file's frame at source time t. Returns JPEG.
export async function mediaFrame(m, t, width = 960) {
  const img = await sourceFrame(m, t, Math.round((width * (m.height || 9)) / (m.width || 16)));
  const c = createCanvas(img.width, img.height);
  c.getContext("2d").drawImage(img, 0, 0);
  return c.encode("jpeg", 85);
}

export async function keyframeFile(mediaId, file) {
  return fsp.readFile(path.join(mediaDir(mediaId), "keyframes", file));
}

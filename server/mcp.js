// MCP server: lets any MCP client (Claude Code, Claude Desktop, Cursor, other
// agents) drive the editor. Served over Streamable HTTP at /mcp on the local
// editor server; `bin/mcp-stdio.js` bridges it for stdio-only clients.
//
// Agents see the same project the person sees: every edit made here appears
// live in open editor windows and can be undone.

import path from "node:path";
import fsp from "node:fs/promises";
import os from "node:os";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as store from "./store.js";
import { registerMedia, getAnalysis, queueTranscribe, whisperAvailable } from "./media.js";
import { createJob, getJob } from "./jobs.js";
import { renderProject, QUALITY } from "./render.js";
import { applyOps, undo, resolveProjectId } from "./editing.js";
import { programFrame, mediaFrame } from "./frames.js";
import { graphicContactSheet } from "./preview.js";
import { PLAN_SCHEMA, normalizeOp, SYSTEM, compactGrade } from "./ai.js";
import { broadcast } from "./events.js";
import { APP_NAME } from "../shared/brand.js";
import { VIDEO_TYPES, videoTypeOf } from "../shared/presets.js";
import { OPERATION_TYPES, clipEnd, timelineDuration, speedOf, EFFECT_TYPES, SOUND_EFFECTS, GRAPHICS } from "../shared/timeline.js";
import { isNeutral } from "../shared/color.js";

const r2 = (t) => Math.round(t * 100) / 100;
const text = (s) => ({ type: "text", text: typeof s === "string" ? s : JSON.stringify(s, null, 1) });
const jpeg = (buf) => ({ type: "image", data: Buffer.from(buf).toString("base64"), mimeType: "image/jpeg" });
const ok = (...content) => ({ content });
const fail = (msg) => ({ content: [text(msg)], isError: true });
const projectArg = z.string().optional().describe("Project id. Omit to use the most recently edited project.");

// The operation catalog, from the same schema the built-in assistant uses.
function operationsCatalog() {
  return PLAN_SCHEMA.properties.operations.items.anyOf
    .map((s) => {
      const name = s.properties.op.enum[0];
      const fields = Object.entries(s.properties)
        .filter(([k]) => k !== "op")
        .map(([k, v]) => `${k}${v.enum ? ` (${v.enum.join("|")})` : v.type ? `: ${v.type}` : ""}`)
        .join(", ");
      return `- ${name} { ${fields} }\n  ${s.description}`;
    })
    .join("\n");
}

function timelineSummary(p) {
  return {
    id: p.id,
    name: p.name,
    video_type: videoTypeOf(p),
    settings: p.settings,
    duration: r2(timelineDuration(p)),
    tracks: p.tracks.map((t) => `${t.id} (${t.kind})`),
    clips: p.clips
      .slice()
      .sort((a, b) => a.start - b.start)
      .map((c) => ({
        id: c.id,
        track: c.trackId,
        start: r2(c.start),
        end: r2(clipEnd(c)),
        ...(c.mediaId && !c.hold ? { media: c.mediaId, in: r2(c.in), out: r2(c.out) } : {}),
        ...(c.hold ? { freeze_frame_of: c.mediaId, at: r2(c.holdAt) } : {}),
        ...(speedOf(c) !== 1 ? { speed: speedOf(c) } : {}),
        ...(c.text ? { text: c.text } : {}),
        ...(c.effect ? { effect: c.effect.type, intensity: c.effect.intensity } : {}),
        ...(c.graphic ? { graphic: c.graphic.template, ...(c.graphic.template === "custom" ? { name: c.graphic.spec?.name } : { props: c.graphic.props }) } : {}),
        ...(c.grade && !isNeutral(c.grade) ? { grade: compactGrade(c.grade) } : {}),
        ...(c.volume != null && c.volume !== 1 ? { volume: c.volume } : {}),
      })),
    markers: p.markers.map((m) => ({ time: r2(m.time), label: m.label })),
    media: p.media.map((m) => ({
      id: m.id,
      name: m.name,
      kind: m.isImage ? "image" : m.isLut ? "lut" : m.sfx ? "sound_effect" : m.hasVideo ? "video" : "audio",
      status: m.status,
      ...(m.duration ? { duration: r2(m.duration) } : {}),
      ...(m.hasVideo ? { resolution: `${m.width}x${m.height}` } : {}),
      ...(m.analysis ? { analysis: m.analysis } : {}),
    })),
  };
}

async function waitFor(fn, { timeoutMs, everyMs = 1000 }) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

export function createMcpServer() {
  const server = new McpServer(
    { name: "claude-editor", title: APP_NAME, version: "0.2.0" },
    {
      instructions:
        `${APP_NAME} is a local non-linear video editor. Workflow: get_project (timeline + media ids) → get_media_analysis (silences, loud moments, transcript, scene cuts) → view_frames / view_media_frames to see the footage → edit_timeline with operations → view_frames again to check → export_video. ` +
        "Read get_editing_guide once for the operation catalog and the editing/design rules. Edits appear live in the person's open editor and can be undone with undo_last_edit.",
    }
  );

  server.registerTool(
    "list_projects",
    { title: "List projects", description: "List editor projects, most recently edited first.", annotations: { readOnlyHint: true } },
    async () => ok(text(await store.listProjects()))
  );

  server.registerTool(
    "create_project",
    {
      title: "Create project",
      description: "Create a new, empty project.",
      inputSchema: {
        name: z.string().describe("Project name"),
        video_type: z.enum(Object.keys(VIDEO_TYPES)).optional().describe("Tunes editing style: " + Object.entries(VIDEO_TYPES).map(([k, v]) => `${k} = ${v.label}`).join(", ")),
      },
    },
    async ({ name, video_type }) => {
      const p = await store.newProject(name);
      if (video_type) await store.updateProject(p.id, (q) => void (q.settings.videoType = video_type));
      broadcast({ type: "projects" });
      return ok(text({ id: p.id, name: p.name }));
    }
  );

  server.registerTool(
    "get_project",
    {
      title: "Get project",
      description: "The project's timeline (every clip with its id, track, timing, effects, graphics, grade), markers, settings and media library.",
      inputSchema: { project_id: projectArg },
      annotations: { readOnlyHint: true },
    },
    async ({ project_id }) => ok(text(timelineSummary(await store.getProject(await resolveProjectId(project_id)))))
  );

  server.registerTool(
    "get_editing_guide",
    {
      title: "Editing guide",
      description: "The operation catalog for edit_timeline plus editing, effects, graphics, animation-design and color-grading guidance. Read this before editing.",
      inputSchema: { project_id: projectArg },
      annotations: { readOnlyHint: true },
    },
    async ({ project_id }) => {
      let typeText = "";
      try {
        const p = await store.getProject(await resolveProjectId(project_id));
        const t = VIDEO_TYPES[videoTypeOf(p)];
        typeText = `\n\nThis project's video type: ${t.label}.\n${t.guidance}`;
      } catch {}
      return ok(
        text(
          SYSTEM.replace(/You are the editing assistant inside [^.]+\. /, "") +
            typeText +
            "\n\nOperations for edit_timeline (JSON objects with an `op` field):\n" +
            operationsCatalog() +
            `\n\nEffects: ${Object.keys(EFFECT_TYPES).join(", ")}. Sounds: ${Object.keys(SOUND_EFFECTS).join(", ")} (imported automatically). Graphics templates: ${Object.keys(GRAPHICS).join(", ")}, or "custom" with a spec.`
        )
      );
    }
  );

  server.registerTool(
    "import_media",
    {
      title: "Import media",
      description: "Import video, audio, image (logo) or .cube LUT files from this computer by path. Files aren't copied. Video and audio are analyzed in the background (proxy, silences, scenes, loud moments, keyframes); with wait=true this returns when that's done.",
      inputSchema: {
        project_id: projectArg,
        paths: z.array(z.string()).min(1).describe("Absolute file paths (~ allowed)"),
        wait: z.boolean().optional().describe("Wait for analysis to finish (default true, up to 10 minutes)"),
      },
    },
    async ({ project_id, paths, wait = true }) => {
      const pid = await resolveProjectId(project_id);
      const added = [];
      for (const f of paths) {
        const abs = path.resolve(String(f).replace(/^~(?=$|\/|\\)/, os.homedir()));
        const st = await fsp.stat(abs).catch(() => null);
        if (!st?.isFile()) return fail(`Not a file: ${abs}`);
        added.push(await registerMedia(pid, { filePath: abs, name: path.basename(abs) }));
      }
      broadcast({ type: "media", id: pid });
      if (wait) {
        await waitFor(async () => {
          const p = await store.getProject(pid);
          return added.every((a) => p.media.find((m) => m.id === a.id)?.status !== "processing");
        }, { timeoutMs: 10 * 60 * 1000, everyMs: 1500 });
      }
      const p = await store.getProject(pid);
      return ok(text(added.map((a) => {
        const m = p.media.find((x) => x.id === a.id);
        return { id: m.id, name: m.name, status: m.status, duration: m.duration, analysis: m.analysis, error: m.error };
      })));
    }
  );

  server.registerTool(
    "get_media_analysis",
    {
      title: "Media analysis",
      description: "What the editor found in a media file (source-file seconds): scene cuts, silences, loud moments (reactions, impacts), transcript (if transcribed), and the times of its keyframe stills. Use view_media_frames to look at them.",
      inputSchema: { media_id: z.string(), include_transcript: z.boolean().optional().describe("Default true") },
      annotations: { readOnlyHint: true },
    },
    async ({ media_id, include_transcript = true }) => {
      const a = await getAnalysis(media_id);
      return ok(text({
        scene_cuts: (a.scenes || []).map(r2),
        silences: (a.silences || []).map((s) => [r2(s.start), r2(s.end)]),
        loud_moments: (a.loud || []).map((l) => [r2(l.start), r2(l.end), l.level]),
        keyframe_times: (a.keyframes || []).map((k) => k.time),
        transcript: include_transcript ? (a.transcript?.segments || []).map((s) => [r2(s.start), r2(s.end), s.text]) : undefined,
      }));
    }
  );

  server.registerTool(
    "view_frames",
    {
      title: "View the edit",
      description: "Render the program output (the edited timeline) at the given timeline times: video with its color grade, titles and animated graphics. Zoom/flash/shake effects aren't drawn. Use this to check your edits.",
      inputSchema: {
        project_id: projectArg,
        times: z.array(z.number().min(0)).min(1).max(8).describe("Timeline seconds"),
        width: z.number().int().min(160).max(1280).optional().describe("Image width in px (default 640)"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ project_id, times, width = 640 }) => {
      const p = await store.getProject(await resolveProjectId(project_id));
      const out = [];
      for (const t of times) {
        out.push(text(`t = ${t}s`));
        out.push(jpeg(await programFrame(p, t, width)));
      }
      return ok(...out);
    }
  );

  server.registerTool(
    "view_media_frames",
    {
      title: "View source footage",
      description: "Frames from a media file at source times (seconds), e.g. to look at candidate moments before cutting.",
      inputSchema: {
        project_id: projectArg,
        media_id: z.string(),
        times: z.array(z.number().min(0)).min(1).max(12),
        width: z.number().int().min(160).max(1280).optional().describe("Image width in px (default 480)"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ project_id, media_id, times, width = 480 }) => {
      const p = await store.getProject(await resolveProjectId(project_id));
      const m = p.media.find((x) => x.id === media_id);
      if (!m?.hasVideo) return fail("That media id isn't a video in this project.");
      const out = [];
      for (const t of times) {
        out.push(text(`${m.name} @ ${t}s`));
        out.push(jpeg(await mediaFrame(m, Math.min(t, m.duration - 0.05), width)));
      }
      return ok(...out);
    }
  );

  server.registerTool(
    "preview_graphic",
    {
      title: "Preview a graphic",
      description: "Four frames of an animated graphic clip over the video, to check layout, timing and readability.",
      inputSchema: { project_id: projectArg, clip_id: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ project_id, clip_id }) => {
      const p = await store.getProject(await resolveProjectId(project_id));
      const c = p.clips.find((x) => x.id === clip_id && x.graphic);
      if (!c) return fail("No graphic clip with that id.");
      const { jpeg: img, times } = await graphicContactSheet(p, c);
      return ok(text(`Frames at t = ${times.join("s, ")}s into the graphic:`), jpeg(img));
    }
  );

  server.registerTool(
    "edit_timeline",
    {
      title: "Edit the timeline",
      description:
        "Apply timeline operations in order (each sees the result of the previous). Cuts, inserts, trims, effects, sounds, slow motion, freeze frames, titles, animated graphics (templates or custom designs), color grades, markers, format. " +
        "See get_editing_guide for every operation and its fields. The change appears live in the editor and can be undone with undo_last_edit.\n\nOperations:\n" +
        operationsCatalog(),
      inputSchema: {
        project_id: projectArg,
        operations: z.array(z.object({ op: z.enum(OPERATION_TYPES) }).passthrough()).min(1),
        description: z.string().optional().describe("Short label for this edit, shown to the person (e.g. 'Cut silences')"),
      },
    },
    async ({ project_id, operations, description }) => {
      const pid = await resolveProjectId(project_id);
      const res = await applyOps(pid, operations.map(normalizeOp), { label: description || "AI edit" });
      const summary = `Applied ${res.applied}/${res.total} operations. Timeline is now ${r2(res.duration)}s with ${res.clips} clips.`;
      if (res.error) return { content: [text(`${summary}\nStopped at an error: ${res.error}`)], isError: res.applied === 0 };
      return ok(text(summary));
    }
  );

  server.registerTool(
    "undo_last_edit",
    { title: "Undo", description: "Undo the most recent edit made through these tools.", inputSchema: { project_id: projectArg } },
    async ({ project_id }) => {
      try {
        return ok(text(await undo(await resolveProjectId(project_id))));
      } catch (e) {
        return fail(e.message);
      }
    }
  );

  server.registerTool(
    "set_video_type",
    {
      title: "Set video type",
      description: "Set the project's video type, which tunes the built-in assistant and the guidance in get_editing_guide.",
      inputSchema: { project_id: projectArg, video_type: z.enum(Object.keys(VIDEO_TYPES)) },
    },
    async ({ project_id, video_type }) => {
      const pid = await resolveProjectId(project_id);
      const saved = await store.updateProject(pid, (p) => {
        p.settings.videoType = video_type;
        p.version = (p.version || 0) + 1;
      });
      broadcast({ type: "project", id: pid, version: saved.version, source: "mcp", label: `Video type: ${VIDEO_TYPES[video_type].label}` });
      return ok(text(`Video type set to ${VIDEO_TYPES[video_type].label}.`));
    }
  );

  server.registerTool(
    "transcribe_media",
    {
      title: "Transcribe",
      description: "Transcribe a video or audio file's speech with Whisper (runs locally; must be installed), so edits can follow what's said.",
      inputSchema: { project_id: projectArg, media_id: z.string(), wait: z.boolean().optional().describe("Wait for it to finish (default true, up to 15 minutes)") },
    },
    async ({ project_id, media_id, wait = true }) => {
      if (!whisperAvailable()) return fail("Whisper isn't installed. On a Mac: brew install openai-whisper (or: pip install -U openai-whisper).");
      const pid = await resolveProjectId(project_id);
      const p = await store.getProject(pid);
      const m = p.media.find((x) => x.id === media_id);
      if (!m) return fail("No media with that id.");
      const job = queueTranscribe(pid, m);
      if (!wait) return ok(text({ job_id: job.id }));
      const done = await waitFor(() => {
        const j = getJob(job.id);
        return j && ["done", "error", "cancelled"].includes(j.status) && j;
      }, { timeoutMs: 15 * 60 * 1000 });
      if (!done) return ok(text({ job_id: job.id, status: "still running" }));
      if (done.status !== "done") return fail(`Transcription failed: ${done.error}`);
      const a = await getAnalysis(media_id);
      return ok(text({ segments: a.transcript?.segments?.length || 0 }));
    }
  );

  server.registerTool(
    "export_video",
    {
      title: "Export video",
      description: "Render the timeline to an MP4 file from the original full-quality media. Returns the output file path when done (wait=true), or a job id to poll with get_job.",
      inputSchema: {
        project_id: projectArg,
        quality: z.enum(Object.keys(QUALITY)).optional().describe("draft | standard (default) | high"),
        file_name: z.string().optional(),
        wait: z.boolean().optional().describe("Wait for the render (default false; long videos take minutes)"),
      },
    },
    async ({ project_id, quality = "standard", file_name, wait = false }) => {
      const pid = await resolveProjectId(project_id);
      const p = await store.getProject(pid);
      const job = createJob("export", `Exporting ${p.name} (${quality})`, async (ctx) => {
        const file = await renderProject(p, { quality, fileName: file_name, onProgress: ctx.progress, signal: ctx.signal });
        const st = await fsp.stat(file);
        return { file: path.basename(file), path: file, size: st.size };
      }, { refId: pid });
      if (!wait) return ok(text({ job_id: job.id, status: "started" }));
      const done = await waitFor(() => {
        const j = getJob(job.id);
        return j && ["done", "error", "cancelled"].includes(j.status) && j;
      }, { timeoutMs: 30 * 60 * 1000, everyMs: 2000 });
      if (!done) return ok(text({ job_id: job.id, status: "still running" }));
      return done.status === "done" ? ok(text(done.result)) : fail(`Export failed: ${done.error}`);
    }
  );

  server.registerTool(
    "get_job",
    { title: "Job status", description: "Status and progress of a background job (export, transcription, media analysis).", inputSchema: { job_id: z.string() }, annotations: { readOnlyHint: true } },
    async ({ job_id }) => {
      const j = getJob(job_id);
      return j ? ok(text({ status: j.status, progress: r2(j.progress), message: j.message, result: j.result, error: j.error })) : fail("Unknown job id (finished jobs are forgotten after 30 minutes).");
    }
  );

  server.registerPrompt(
    "edit_video",
    {
      title: "Edit a video",
      description: "Edit the current project the way a professional editor would, using the editor's tools.",
      argsSchema: { request: z.string().describe("What you want done, e.g. 'cut the dead air and add an outro with my logo'") },
    },
    ({ request }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Edit my video in ${APP_NAME}: ${request}\n\n` +
              "Work like a professional editor: read get_editing_guide, call get_project, look at the analysis and some frames of the footage, make the edit with edit_timeline, then check the result with view_frames (and preview_graphic for graphics) and refine. Tell me what you changed. Don't export unless I ask.",
          },
        },
      ],
    })
  );

  return server;
}

// Streamable HTTP, stateless: a fresh server + transport per request.
export async function handleMcpRequest(req, res) {
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

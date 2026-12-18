import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Isolated data folder for this test.
process.env.CLAUDE_EDITOR_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "ce-mcp-"));
const { createMcpServer } = await import("../server/mcp.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

async function connect() {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer();
  await server.connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  return client;
}
const json = (r) => JSON.parse(r.content[0].text);

test("MCP: tools, project creation, edits and undo", async () => {
  const c = await connect();
  const names = (await c.listTools()).tools.map((t) => t.name);
  for (const n of ["get_project", "edit_timeline", "view_frames", "undo_last_edit", "export_video", "get_editing_guide"]) assert.ok(names.includes(n), n);

  const p = json(await c.callTool({ name: "create_project", arguments: { name: "T", video_type: "gaming" } }));
  const guide = (await c.callTool({ name: "get_editing_guide", arguments: { project_id: p.id } })).content[0].text;
  assert.match(guide, /Video type: Gaming|video type: Gaming/i);
  assert.match(guide, /set_grade/);

  const ed = await c.callTool({ name: "edit_timeline", arguments: { project_id: p.id, description: "Add title", operations: [
    { op: "add_text", start: 0, end: 2, text: "Hello", look: "impact", position: "center", size: 0, color: "" },
    { op: "add_graphic", template: "subscribe", start: 1, end: -1, props: { headline: "Like it?" } },
  ] } });
  assert.ok(!ed.isError, ed.content[0].text);
  let proj = json(await c.callTool({ name: "get_project", arguments: { project_id: p.id } }));
  assert.equal(proj.clips.length, 2);
  assert.equal(proj.video_type, "gaming");

  const bad = await c.callTool({ name: "edit_timeline", arguments: { project_id: p.id, operations: [{ op: "delete_clip", clipId: "nope", ripple: false }] } });
  assert.equal(bad.isError, true);

  await c.callTool({ name: "undo_last_edit", arguments: { project_id: p.id } });
  proj = json(await c.callTool({ name: "get_project", arguments: { project_id: p.id } }));
  assert.equal(proj.clips.length, 0);

  const prompt = await c.getPrompt({ name: "edit_video", arguments: { request: "cut the dead air" } });
  assert.match(prompt.messages[0].content.text, /cut the dead air/);
  await c.close();
});

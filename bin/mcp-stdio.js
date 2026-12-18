#!/usr/bin/env node
// stdio ↔ HTTP bridge for MCP clients that launch servers as a command
// (e.g. Claude Desktop). It forwards every message to the running editor's
// MCP endpoint, so the editor must be running (npm start / the launcher).
//
//   node bin/mcp-stdio.js            (uses http://localhost:5317/mcp)
//   CLAUDE_EDITOR_URL=http://localhost:5317 node bin/mcp-stdio.js

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = (process.env.CLAUDE_EDITOR_URL || `http://localhost:${process.env.PORT || 5317}`).replace(/\/$/, "");
const stdio = new StdioServerTransport();
const http = new StreamableHTTPClientTransport(new URL(base + "/mcp"));

stdio.onmessage = async (msg) => {
  try {
    await http.send(msg);
  } catch (e) {
    // Answer requests with a clear error instead of hanging the client.
    if (msg.id !== undefined) {
      await stdio.send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32000, message: `Can't reach the editor at ${base}. Start it first (npm start, or the Start Claude Editor launcher). ${e.message}` },
      });
    }
  }
};
http.onmessage = (msg) => stdio.send(msg);
http.onerror = (e) => process.stderr.write(`[claude-editor mcp] ${e.message}\n`);
stdio.onclose = () => process.exit(0);

await http.start();
await stdio.start();

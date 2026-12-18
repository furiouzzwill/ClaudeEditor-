// Server-sent events: tells open editor windows when a project changes from
// somewhere else (an AI agent over MCP, another window), so they update live.

import { EventEmitter } from "node:events";
import { jobEvents } from "./jobs.js";

export const bus = new EventEmitter();
bus.setMaxListeners(100);

export function broadcast(event) {
  bus.emit("event", event);
}

export function sseHandler(req, res) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  res.write(": connected\n\n");
  const send = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  const onJob = (job) => send({ type: "job", job });
  bus.on("event", send);
  jobEvents.on("update", onJob);
  const ping = setInterval(() => res.write(": ping\n\n"), 25000);
  req.on("close", () => {
    clearInterval(ping);
    bus.off("event", send);
    jobEvents.off("update", onJob);
  });
}

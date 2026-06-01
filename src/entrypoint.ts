import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Aggregator } from "./aggregator.js";
import { ServerConfig } from "./types.js";

const PORT = Number(process.env.PORT ?? 8080);

const SERVER_CONFIGS: ServerConfig[] = [
  { name: "gcloud", binPath: "/app/node_modules/.bin/gcloud-mcp" },
  { name: "observability", binPath: "/app/node_modules/.bin/observability-mcp" },
  { name: "storage", binPath: "/app/node_modules/.bin/storage-mcp" },
];

// In dev, paths under node_modules/.bin are relative to cwd; use that when not under /app.
function resolveConfigs(): ServerConfig[] {
  const isContainer = process.env.RUN_IN_CONTAINER === "true";
  if (isContainer) return SERVER_CONFIGS;
  return SERVER_CONFIGS.map((c) => ({
    ...c,
    binPath: c.binPath.replace("/app/", `${process.cwd()}/`),
  }));
}

async function main(): Promise<void> {
  const aggregator = new Aggregator(resolveConfigs());
  await aggregator.start();

  const mcpServer = new Server(
    { name: "the-gcloud-mcp", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  mcpServer.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: aggregator.listTools(),
  }));

  mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const result = await aggregator.callTool(name, args);
    return result;
  });

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
  });
  await mcpServer.connect(transport);

  const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? "/";
    if (url === "/health" || url === "/health/") {
      const health = aggregator.getHealth();
      const statusCode = health.status === "unhealthy" ? 503 : 200;
      res.writeHead(statusCode, { "Content-Type": "application/json" });
      res.end(JSON.stringify(health));
      return;
    }
    if (url === "/mcp" || url.startsWith("/mcp?")) {
      try {
        await transport.handleRequest(req, res);
      } catch (err) {
        console.error("[entrypoint] /mcp handler error:", err);
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "internal_error" }));
        }
      }
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });

  httpServer.listen(PORT, () => {
    console.log(`[entrypoint] MCP HTTP server listening on :${PORT}`);
    console.log(`[entrypoint] health: http://localhost:${PORT}/health`);
    console.log(`[entrypoint] mcp:    http://localhost:${PORT}/mcp`);
  });

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[entrypoint] received ${signal}, shutting down…`);
    httpServer.close();
    await aggregator.close();
    await mcpServer.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("[entrypoint] fatal:", err);
  process.exit(1);
});

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SubprocessClient } from "./subprocess-client.js";
import { ServerConfig, ToolOrigin, HealthReport } from "./types.js";

type ListToolsResult = Awaited<ReturnType<Client["listTools"]>>;
type ToolDef = ListToolsResult["tools"][number];
type CallToolResult = Awaited<ReturnType<Client["callTool"]>>;

const NAMESPACE_SEPARATOR = "__";

export class Aggregator {
  private readonly subprocesses = new Map<string, SubprocessClient>();
  private readonly toolOrigins = new Map<string, ToolOrigin>();

  constructor(private readonly configs: ServerConfig[]) {
    for (const config of configs) {
      this.subprocesses.set(config.name, new SubprocessClient(config));
    }
  }

  async start(): Promise<void> {
    const startupResults = await Promise.allSettled(
      Array.from(this.subprocesses.values()).map((sub) => sub.start()),
    );

    let readyCount = 0;
    for (const [index, result] of startupResults.entries()) {
      const config = this.configs[index]!;
      if (result.status === "fulfilled") {
        readyCount++;
      } else {
        console.error(`[aggregator] ${config.name} failed to start:`, result.reason);
      }
    }

    if (readyCount === 0) {
      throw new Error("[aggregator] no subprocess servers reached ready state");
    }

    this.rebuildToolRegistry();
    console.log(
      `[aggregator] started; ${readyCount}/${this.configs.length} servers ready, ${this.toolOrigins.size} tools registered`,
    );
  }

  private rebuildToolRegistry(): void {
    this.toolOrigins.clear();
    for (const [serverName, sub] of this.subprocesses) {
      if (!sub.isReady()) continue;
      for (const tool of sub.listTools()) {
        const namespacedName = `${serverName}${NAMESPACE_SEPARATOR}${tool.name}`;
        this.toolOrigins.set(namespacedName, { serverName, originalName: tool.name });
      }
    }
  }

  listTools(): ToolDef[] {
    const tools: ToolDef[] = [];
    for (const [serverName, sub] of this.subprocesses) {
      if (!sub.isReady()) continue;
      for (const tool of sub.listTools()) {
        tools.push({
          ...tool,
          name: `${serverName}${NAMESPACE_SEPARATOR}${tool.name}`,
          description: tool.description
            ? `[${serverName}] ${tool.description}`
            : `[${serverName}]`,
        });
      }
    }
    return tools;
  }

  async callTool(
    namespacedName: string,
    args: Record<string, unknown> | undefined,
  ): Promise<CallToolResult> {
    const origin = this.toolOrigins.get(namespacedName);
    if (!origin) {
      throw new Error(`Unknown tool: ${namespacedName}`);
    }
    const sub = this.subprocesses.get(origin.serverName);
    if (!sub || !sub.isReady()) {
      throw new Error(`Server ${origin.serverName} is not ready`);
    }
    return sub.callTool(origin.originalName, args);
  }

  getHealth(): HealthReport {
    const servers: HealthReport["servers"] = {};
    let readyCount = 0;
    let failedCount = 0;
    for (const [name, sub] of this.subprocesses) {
      const health = sub.getHealth();
      servers[name] = health;
      if (health.status === "ready") readyCount++;
      if (health.status === "failed") failedCount++;
    }

    const total = this.subprocesses.size;
    let status: HealthReport["status"];
    if (readyCount === total) status = "healthy";
    else if (readyCount === 0) status = "unhealthy";
    else status = "degraded";

    return { status, servers };
  }

  async close(): Promise<void> {
    await Promise.allSettled(
      Array.from(this.subprocesses.values()).map((sub) => sub.close()),
    );
  }
}

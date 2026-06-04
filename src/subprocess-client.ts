import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ServerConfig, ServerHealth } from "./types.js";

type ToolDef = Awaited<ReturnType<Client["listTools"]>>["tools"][number];
type CallToolResult = Awaited<ReturnType<Client["callTool"]>>;

const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const STABLE_UPTIME_MS = 60_000;
const MAX_CONSECUTIVE_FAILURES = 5;

export class SubprocessClient {
  private readonly config: ServerConfig;
  private client?: Client;
  private transport?: StdioClientTransport;
  private startedAt?: number;
  private stableTimer?: NodeJS.Timeout;
  private consecutiveFailures = 0;
  private restartTimer?: NodeJS.Timeout;
  private permanentlyFailed = false;
  private closing = false;
  private health: ServerHealth = { status: "starting" };
  private toolsCache: ToolDef[] = [];

  constructor(config: ServerConfig) {
    this.config = config;
  }

  async start(): Promise<void> {
    if (this.closing || this.permanentlyFailed) return;

    const transport = new StdioClientTransport({
      command: this.config.binPath,
      args: [],
      env: process.env as Record<string, string>,
      stderr: "pipe",
    });

    const client = new Client(
      { name: "the-gcloud-mcp-aggregator", version: "0.1.0" },
      { capabilities: {} },
    );

    transport.onerror = (err) => {
      console.error(`[${this.config.name}] transport error:`, err.message);
    };
    transport.onclose = () => {
      if (this.closing) return;
      console.warn(`[${this.config.name}] subprocess closed unexpectedly`);
      this.handleCrash();
    };

    await client.connect(transport);

    if (transport.stderr) {
      transport.stderr.on("data", (chunk: Buffer) => {
        const text = chunk.toString().trimEnd();
        if (text) console.error(`[${this.config.name}] ${text}`);
      });
    }

    this.transport = transport;
    this.client = client;
    this.startedAt = Date.now();
    this.health = { status: "ready", pid: transport.pid ?? -1 };

    this.stableTimer = setTimeout(() => {
      if (this.consecutiveFailures > 0) {
        console.log(`[${this.config.name}] stable for ${STABLE_UPTIME_MS}ms, resetting failure count`);
      }
      this.consecutiveFailures = 0;
    }, STABLE_UPTIME_MS);

    const result = await client.listTools();
    this.toolsCache = result.tools;
    console.log(`[${this.config.name}] ready, ${this.toolsCache.length} tools registered`);
  }

  private handleCrash(): void {
    this.cleanup();
    this.consecutiveFailures++;

    if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      this.permanentlyFailed = true;
      this.health = { status: "failed", consecutiveFailures: this.consecutiveFailures };
      console.error(
        `[${this.config.name}] permanently failed after ${this.consecutiveFailures} consecutive crashes`,
      );
      return;
    }

    const backoff = Math.min(
      INITIAL_BACKOFF_MS * 2 ** (this.consecutiveFailures - 1),
      MAX_BACKOFF_MS,
    );
    this.health = {
      status: "restarting",
      consecutiveFailures: this.consecutiveFailures,
      nextAttemptInMs: backoff,
    };
    console.warn(`[${this.config.name}] restarting in ${backoff}ms (failure #${this.consecutiveFailures})`);

    this.restartTimer = setTimeout(() => {
      this.start().catch((err) => {
        console.error(`[${this.config.name}] restart failed:`, err);
        this.handleCrash();
      });
    }, backoff);
  }

  private cleanup(): void {
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = undefined;
    }
    this.client = undefined;
    this.transport = undefined;
    this.startedAt = undefined;
    this.toolsCache = [];
  }

  listTools(): ToolDef[] {
    return this.toolsCache;
  }

  async callTool(name: string, args: Record<string, unknown> | undefined): Promise<CallToolResult> {
    if (!this.client) {
      throw new Error(`[${this.config.name}] not ready (health=${this.health.status})`);
    }
    return this.client.callTool({ name, arguments: args });
  }

  getHealth(): ServerHealth {
    return this.health;
  }

  isReady(): boolean {
    return this.health.status === "ready";
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = undefined;
    }
    if (this.client) {
      try {
        await this.client.close();
      } catch (err) {
        console.warn(`[${this.config.name}] error on close:`, err);
      }
    }
    this.cleanup();
  }
}

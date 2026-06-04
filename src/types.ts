export interface ServerConfig {
  name: string;
  binPath: string;
}

export interface ToolOrigin {
  serverName: string;
  originalName: string;
}

export type ServerHealth =
  | { status: "starting" }
  | { status: "ready"; pid: number }
  | { status: "restarting"; consecutiveFailures: number; nextAttemptInMs: number }
  | { status: "failed"; consecutiveFailures: number };

export interface HealthReport {
  status: "healthy" | "degraded" | "unhealthy";
  servers: Record<string, ServerHealth>;
}

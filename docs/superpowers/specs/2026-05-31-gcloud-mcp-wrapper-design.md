# the-gcloud-mcp: Design Spec

**Date:** 2026-05-31
**Status:** Draft

## Purpose

A containerized wrapper around Google's [gcloud-mcp](https://github.com/googleapis/gcloud-mcp) that exposes 3 MCP servers (gcloud, storage, observability) over HTTP/SSE. This lets Claude Code manage GCP infrastructure — spinning up VMs, Cloud Functions, databases, GKE clusters, storage buckets — via natural language, whether running locally or deployed to Cloud Run.

## Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| MCP servers | gcloud + storage + observability | Covers infra lifecycle, file storage, and debugging. Backupdr skipped (enterprise DR, not relevant). |
| Architecture | Thin entrypoint wrapper (Approach A) | Minimal custom code, single container, easy to maintain. |
| Transport | HTTP/SSE | Network-accessible from Claude Code, works both locally and on Cloud Run. |
| Auth (local) | Mount `~/.config/gcloud` | User runs `gcloud auth login` on host. No keys in the image. |
| Auth (Cloud Run) | Attached service account | Credentials auto-injected via metadata server. |
| Deploy target | Cloud Run | Scales to zero (cheap for personal use), single deploy command. |

## Architecture

A single Docker container running a thin Node.js entrypoint that imports the 3 gcloud-mcp server packages and exposes them via HTTP/SSE transport on port 8080.

```
┌─────────────────────────────────────┐
│  Docker Container                   │
│                                     │
│  ┌───────────────────────────────┐  │
│  │  entrypoint.ts                │  │
│  │  (imports + SSE transport)    │  │
│  │                               │  │
│  │  ┌─────────┐ ┌────────────┐  │  │
│  │  │ gcloud  │ │  storage   │  │  │
│  │  │  MCP    │ │    MCP     │  │  │
│  │  └─────────┘ └────────────┘  │  │
│  │  ┌──────────────┐            │  │
│  │  │ observability│            │  │
│  │  │     MCP      │            │  │
│  │  └──────────────┘            │  │
│  └───────────────────────────────┘  │
│                                     │
│  gcloud CLI  •  Node.js 20+        │
└──────────────┬──────────────────────┘
               │ :8080 (SSE)
               ▼
         Claude Code
```

### Components

**`src/entrypoint.ts`** — The only custom code. Responsibilities:
- Import the 3 MCP server packages and register all their tools into a single unified MCP server instance
- Create an HTTP server with SSE transport on the configured port
- Expose `/health` for container health checks
- Read config from environment variables (`PORT`, `GCP_PROJECT`)

All 3 upstream servers' tools are merged into one MCP server. Claude Code sees a single flat list of tools (e.g., `gcloud_run`, `storage_list_buckets`, `logs_query`). No routing or multiplexing needed — the MCP SDK handles tool dispatch.

**`Dockerfile`** — Multi-stage build:
- Stage 1: Node.js 20 base, install npm dependencies, compile TypeScript
- Stage 2: Slim runtime with Node.js 20 + gcloud CLI, copy compiled JS and node_modules

**`Makefile`** — Developer-facing interface for all operations:

| Target | What it does |
|--------|-------------|
| `make build` | Build Docker image |
| `make run` | Run container locally (mounts gcloud creds, maps port 8080) |
| `make stop` | Stop local container |
| `make logs` | Tail container logs |
| `make local` | Full cycle: stop → build → run → logs |
| `make deploy` | Deploy to Cloud Run via `deploy/cloud-run.sh` |
| `make test` | Smoke test: hit the SSE endpoint and verify response |

**`deploy/cloud-run.sh`** — Deployment script that:
- Builds and pushes image to Artifact Registry
- Deploys to Cloud Run with the configured service account
- Outputs the service URL

## File Structure

```
the-gcloud-mcp/
├── Dockerfile
├── Makefile
├── package.json
├── tsconfig.json
├── src/
│   └── entrypoint.ts
├── .env.example
├── .gitignore
├── deploy/
│   └── cloud-run.sh
├── docs/
│   └── ...
└── README.md
```

## Authentication

### Local Development

The container mounts `~/.config/gcloud` as a read-only volume. The user must have run `gcloud auth login` and `gcloud auth application-default login` on their host machine beforehand.

```bash
docker run -v ~/.config/gcloud:/root/.config/gcloud:ro ...
```

### Cloud Run

The Cloud Run service is deployed with an attached service account. Required IAM roles depend on what the user wants to manage, but at minimum:
- `roles/compute.admin` (VMs, networking)
- `roles/run.admin` (Cloud Run services)
- `roles/storage.admin` (GCS buckets)
- `roles/logging.viewer` (read logs)
- `roles/monitoring.viewer` (read metrics)
- `roles/container.admin` (GKE, if needed)

The deploy script will prompt the user to specify the service account.

### No Secrets in the Image

Auth is always external — mounted credentials locally, metadata server on GCP. The Docker image contains no secrets, keys, or credentials.

## Data Flow

1. Claude Code connects to `http://localhost:8080/sse` (local) or the Cloud Run URL (remote)
2. The unified MCP server receives tool call requests over SSE
3. The MCP SDK dispatches to the registered tool handler (from gcloud, storage, or observability)
4. The handler executes gcloud CLI commands or GCP API calls using the available credentials
5. Results flow back over SSE to Claude Code

## Error Handling

- `/health` endpoint returns 200 when the server is ready
- Cloud Run automatically restarts crashed containers
- Locally, `docker run` uses `--restart unless-stopped`
- gcloud-mcp servers have built-in safety restrictions (e.g., destructive gcloud commands require confirmation)

## Claude Code Configuration

### Local

Add to Claude Code's MCP config (`~/.claude/settings.json` or project `.claude/settings.json`):

```json
{
  "mcpServers": {
    "gcloud-mcp": {
      "type": "sse",
      "url": "http://localhost:8080/sse"
    }
  }
}
```

### Cloud Run

Same config, but with the Cloud Run URL and authentication header:

```json
{
  "mcpServers": {
    "gcloud-mcp": {
      "type": "sse",
      "url": "https://the-gcloud-mcp-HASH-REGION.a.run.app/sse",
      "headers": {
        "Authorization": "Bearer $(gcloud auth print-identity-token)"
      }
    }
  }
}
```

## Documentation (README.md)

The README will cover:

1. **What this is** — One-paragraph overview
2. **Prerequisites** — Node.js 20+, Docker, gcloud CLI, authenticated GCP account
3. **Quick Start (Local)** — 3 steps: clone, `make local`, add MCP config to Claude Code
4. **Deployment to Cloud Run** — Step-by-step: create service account, set IAM roles, `make deploy`, add MCP config
5. **Makefile Reference** — Table of all targets
6. **Environment Variables** — `PORT`, `GCP_PROJECT`
7. **Troubleshooting** — Common issues (auth failures, port conflicts, permission errors)

## Out of Scope

- Custom UI or dashboard
- Multi-user / multi-tenant support
- Authentication middleware (Cloud Run handles auth via IAM)
- The backupdr MCP server
- CI/CD pipeline (can be added later)

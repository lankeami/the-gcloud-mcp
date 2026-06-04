# the-gcloud-mcp: Implementation Plan (Revised)

**Date:** 2026-06-01
**Status:** In Progress — Phase 1 complete, Phase 2 redesigned
**Supersedes:** Original plan dated 2026-05-31
**Reason for revision:** During Phase 2 verification, discovered the original
architecture assumed importable libraries. In reality, Google ships each GCP
MCP server as a **standalone stdio MCP server** intended to be spawned via
`npx`. Package names also differ from the spec. Architecture pivoted to an
**aggregating proxy**.

## What changed from the original plan

| Original assumption | Reality |
|---|---|
| 3 packages: `@google-cloud/gcloud-mcp`, `…-storage`, `…-observability` | 3 packages (v0): `@google-cloud/gcloud-mcp`, `@google-cloud/observability-mcp`, `@google-cloud/storage-mcp` |
| Import as libraries, register tools | They are stdio binaries — no library API |
| Build one MCP server with merged tool list | Build an **MCP-to-MCP aggregating proxy**: spawn each as a child process, act as MCP client to each, expose a single MCP HTTP server upstream |
| MCP SDK `^1.0.0` | Pin to `^1.29.0` (current) |
| SSE transport | Use Streamable HTTP transport (modern MCP); SSE optional for legacy clients |
| Tools flat-namespaced naturally | Must explicitly namespace (tool name collisions exist, e.g. `list_buckets` in both `storage` and `observability`) |

## Architecture (Option A: Aggregating Proxy)

```
                                                  ┌──────────────────┐
                                                  │ gcloud-mcp       │
                                       ┌─stdio──→ │ (npx subprocess) │
                                       │          └──────────────────┘
                                       │          ┌──────────────────┐
  Claude Code                          │          │ observability-   │
       │                               ├─stdio──→ │ mcp (subprocess) │
       │ MCP over HTTP                 │          └──────────────────┘
       ▼                               │          ┌──────────────────┐
  ┌──────────────────────────────┐     │          │ storage-mcp      │
  │ entrypoint.ts (aggregator)   │─────┼─stdio──→ │ (subprocess)     │
  │                              │     │          └──────────────────┘
  │  - MCP Server (HTTP, :8080)  │     │          ┌──────────────────┐
  │  - 4× MCP Client (stdio)     │     └─stdio──→ │ backupdr-mcp     │
  │  - tool name namespacing     │                │ (subprocess)     │
  │  - request routing           │                └──────────────────┘
  └──────────────────────────────┘
```

**Namespacing scheme:** `{server}__{tool}` (double underscore separator).
Examples: `gcloud__run_gcloud_command`, `observability__list_log_entries`,
`storage__list_buckets`, `backupdr__list_backup_vaults`.

## Phase 1: Project Setup — ✅ COMPLETE

Committed in `9c93e47`:
- ✅ `.gitignore` (allow-list for `.env.example`)
- ✅ `.env.example`
- ✅ `.npmrc`
- ✅ `package.json` (deps need correction — see Task 2.0)
- ✅ `tsconfig.json`
- ✅ `README.md` (will need update once entrypoint API confirmed)
- ✅ `docs/IMPLEMENTATION_PLAN.md` (this file)

## Phase 2: Core Implementation

### Task 2.0: Correct `package.json` dependencies

**File:** `package.json`

**What:**
- Replace the 3 incorrectly named gcloud-mcp packages with the 4 real ones:
  - `@google-cloud/gcloud-mcp` (^0.5.3)
  - `@google-cloud/observability-mcp` (^0.2.3)
  - `@google-cloud/storage-mcp` (^0.6.0)
  - `@google-cloud/backupdr-mcp` (^0.1.0)
- Bump `@modelcontextprotocol/sdk` to `^1.29.0`
- Add `zod` (used by MCP SDK for schema)

**Why dependencies at all?** The subprocesses are spawned via `npx`, which
will fetch them on demand. But pinning in `package.json` (a) declares intent,
(b) lets us pre-install in the Docker image to avoid first-call latency, and
(c) ensures reproducible versions across local and Cloud Run.

**Success Criteria:**
- `npm install` resolves cleanly
- `node_modules/.bin/gcloud-mcp --help` runs (each binary is invokable)

---

### Task 2.1: `src/types.ts` — shared types

**File:** `src/types.ts`

**What:**
- Config interface: `{ serverName, packageName }`
- Type for a registered tool's origin: `{ serverName, originalName }`

**Success Criteria:** Compiles with `tsc --noEmit`

---

### Task 2.2: `src/subprocess-client.ts` — stdio MCP client per server

**File:** `src/subprocess-client.ts`

**What:**
- Class `SubprocessClient` that:
  - Spawns `npx -y @google-cloud/{packageName}` via MCP SDK's
    `StdioClientTransport`
  - Connects an MCP `Client` to it
  - Exposes `listTools()`, `callTool(name, args)`
  - Handles subprocess lifecycle: log stderr, restart-on-crash policy (TBD —
    initial implementation: log and propagate failure; do not auto-restart)
- Inherits env from parent (so `GOOGLE_APPLICATION_CREDENTIALS` etc. propagate)

**Success Criteria:**
- Can spawn one server, list its tools, call one tool, and receive a response
- Test by running against `@google-cloud/gcloud-mcp` only first

---

### Task 2.3: `src/aggregator.ts` — tool registry and routing

**File:** `src/aggregator.ts`

**What:**
- Class `Aggregator` that:
  - Holds N `SubprocessClient` instances
  - On `start()`: spawns all, collects their tool definitions, builds a
    namespaced registry keyed by `{server}__{tool}`
  - Exposes `listTools()`: returns the flat namespaced list
  - Exposes `callTool(namespacedName, args)`: routes to the correct subprocess
- Handles tool description prefixing (so the LLM knows which server provides
  it; e.g. prepend `[storage]` to descriptions)

**Success Criteria:**
- Starting the aggregator brings up all 4 servers
- `listTools()` returns the union, with no name collisions
- `callTool()` correctly routes to the originating subprocess

---

### Task 2.4: `src/entrypoint.ts` — HTTP MCP server

**File:** `src/entrypoint.ts`

**What:**
- Read env: `PORT` (default 8080), optional `GCP_PROJECT`
- Instantiate `Aggregator` with the 4-server config
- Start an MCP `Server` using `StreamableHTTPServerTransport` from
  `@modelcontextprotocol/sdk/server/streamableHttp.js`
- Register MCP handlers:
  - `ListToolsRequestSchema` → `aggregator.listTools()`
  - `CallToolRequestSchema` → `aggregator.callTool(name, args)`
- Expose `/mcp` (Streamable HTTP) and `/health` (200 + JSON)
- Graceful shutdown: SIGTERM/SIGINT → stop aggregator (kill all subprocesses)
  → close HTTP server
- Log startup: "MCP HTTP server listening on :8080, 4 subprocesses ready"

**Success Criteria:**
- `npm run build` produces clean JS, no TS errors
- `node dist/entrypoint.js` starts, brings up subprocesses, listens on 8080
- `curl http://localhost:8080/health` → `{"status":"healthy","servers":["gcloud","observability","storage","backupdr"]}`
- Manual MCP client (e.g. `npx @modelcontextprotocol/inspector`) can connect
  and list/call tools

---

### Task 2.5: `Dockerfile` (multi-stage)

**File:** `Dockerfile`

**Stage 1 (builder) — `node:20`:**
- Copy `package*.json`, `tsconfig.json`
- `npm ci`
- Copy `src/`
- `npm run build`

**Stage 2 (runtime) — `node:20-slim`:**
- Install `google-cloud-cli` via apt (needed because gcloud-mcp shells out to
  `gcloud`)
- Copy `package*.json`, `node_modules/`, `dist/` from builder
- `ENV PORT=8080`
- `EXPOSE 8080`
- `HEALTHCHECK` curl `/health`
- `ENTRYPOINT ["node", "dist/entrypoint.js"]`

**Pre-warm npx cache:** Run `npx -y @google-cloud/gcloud-mcp --version` (and
the other 3) at build time to avoid the first-call cold start. If that command
isn't supported, install them as a direct dep in stage 1 — they're already in
`node_modules`.

**Success Criteria:**
- `docker build -t the-gcloud-mcp:latest .` completes
- Image size reasonable (~1.5–2 GB with gcloud CLI)
- `docker run --rm -p 8080:8080 -v ~/.config/gcloud:/root/.config/gcloud:ro the-gcloud-mcp:latest` brings up server + 4 subprocesses
- `/health` responds 200

---

### Task 2.6: `Makefile`

**File:** `Makefile`

Same target list as original plan:
| Target | Notes |
|---|---|
| `build` | `docker build -t the-gcloud-mcp:latest .` |
| `run` | Mount `~/.config/gcloud:ro`, `-p 8080:8080`, `--restart unless-stopped` |
| `stop` | `docker stop the-gcloud-mcp` |
| `logs` | `docker logs -f the-gcloud-mcp` |
| `local` | `stop && build && run && logs` |
| `test` | `curl -fsS http://localhost:8080/health` |
| `deploy` | `./deploy/k8s-deploy.sh` (was `cloud-run.sh` — see Task 2.7) |

---

### Task 2.7: Deployment script — **DEFER**

**Status:** Not in this PR.

**Reason:** B&B org policy restricts internal-tool hosting to the company K8s
cluster behind Google OAuth ingress; Cloud Run is not approved. Deployment
requires a Tech-team request (https://forms.gle/yb99bwz2xGkHkKLy8). The
container we build is K8s-ready; the actual deployment manifests + ingress
config will be done in coordination with the Tech team after this PR.

We will still include a **stub** `deploy/README.md` explaining this and
pointing to the request form, so it's clear that the deployment path is
intentionally external to this repo.

---

## Phase 3: Configuration & Documentation

### Task 3.1: Update `README.md`

**What:**
- Correct package names (gcloud, observability, storage, backupdr)
- Update Claude Code config example to point at the HTTP MCP endpoint
  (`http://localhost:8080/mcp`), with the namespacing scheme documented
- Add a "How it works" diagram (ASCII version of the architecture above)
- Replace Cloud Run section with K8s deployment note + Tech-team form link
- Document the 4 servers' tool sets at a high level (link to upstream README
  rather than duplicating)

---

### Task 3.2: `LICENSE`

Choose license (likely Apache-2.0 to match upstream Google packages).

---

## Phase 4: Testing & Verification

### Task 4.1: Local cycle
- `make local` brings up the container
- All 4 subprocesses report ready in logs
- `make test` → 200
- Manual MCP inspector can list + call tools

### Task 4.2: Claude Code integration
- Add MCP HTTP config to `.claude/settings.json` (local)
- Restart Claude Code
- Verify all 4 namespaced tool prefixes appear
- Run one tool from each server end-to-end (e.g.
  `gcloud__run_gcloud_command` with `gcloud projects list`)

### Task 4.3: Defer K8s deployment testing
- Pre-requisite Tech-team request; out of scope for this PR

---

## Phase 5: Finalization

### Task 5.1: Commit phases as logical units
- Commit 1 (already done): Phase 1 setup
- Commit 2: package.json correction (Task 2.0)
- Commit 3: src/ implementation (Tasks 2.1–2.4)
- Commit 4: Dockerfile + Makefile + deploy/README (Tasks 2.5–2.7)
- Commit 5: README + LICENSE updates (Phase 3)

### Task 5.2: Draft PR against `main`
- Reference both this plan and the original design spec
- Note the architectural pivot from "library import" to "aggregating proxy"
- Note deployment is deferred pending Tech-team request

---

## Resolved Decisions

1. **Subprocess crash policy:** Auto-restart with exponential backoff.
   Start at 1s, double up to 30s cap. Reset backoff after 60s of stable
   uptime. After 5 consecutive failures without stabilizing, mark server
   permanently failed (no further restart) and report degraded health.
2. **Tool description prefixing:** Prefix descriptions with `[server]`.
3. **Initial scope:** 3 servers — `gcloud`, `observability`, `storage`.
   Skip `backupdr` for v0.
4. **License:** Apache-2.0 (matches upstream Google packages).

---

## Known Risks

| Risk | Mitigation |
|---|---|
| MCP SDK Streamable HTTP API still moving | Pin SDK version exactly (`1.29.0`); document upgrade path |
| Subprocess startup is slow (npx cold start ~3-5s × 4) | Pre-install in `node_modules`, spawn directly with `node node_modules/.bin/{server}` instead of `npx` |
| Tool name collisions across servers | Explicit `{server}__{tool}` namespacing |
| gcloud auth in container | Mount `~/.config/gcloud` locally; ADC + service account in K8s |
| Memory: 4 Node subprocesses + parent ≈ 4×~100MB | Acceptable for K8s; document min memory request as 512Mi |

# the-gcloud-mcp

An aggregating MCP proxy that bundles Google Cloud's three official MCP
servers — `gcloud`, `observability`, `storage` — behind a single HTTP
endpoint, so Claude Code can manage GCP from one place.

## What this is

Google ships each Cloud MCP server as a separate stdio binary, intended to
be spawned per-client via `npx`. This repo:

- Spawns those three binaries as child processes
- Speaks MCP to each of them over stdio (as an MCP client)
- Exposes a unified MCP **Streamable HTTP** endpoint at `/mcp`
- Namespaces tools by server so there are no collisions
  (e.g. `gcloud__run_gcloud_command`, `storage__list_buckets`,
  `observability__list_log_entries`)
- Auto-restarts subprocesses with exponential backoff if they crash
- Reports per-server health at `/health`

The result is a single, K8s-ready container that gives Claude Code access
to ~29 GCP tools through one MCP server entry.

## Architecture

```
                                         ┌──────────────────┐
                                         │ gcloud-mcp       │
                              ┌─stdio──→ │ (npx subprocess) │
                              │          └──────────────────┘
                              │          ┌──────────────────┐
  Claude Code                 │          │ observability-   │
       │                      ├─stdio──→ │ mcp (subprocess) │
       │ MCP over HTTP        │          └──────────────────┘
       ▼                      │          ┌──────────────────┐
  ┌─────────────────────┐     │          │ storage-mcp      │
  │ entrypoint.ts       │─────┴─stdio──→ │ (subprocess)     │
  │  - MCP HTTP server  │                └──────────────────┘
  │  - 3× MCP clients   │
  │  - tool namespacing │
  │  - crash recovery   │
  └─────────────────────┘
```

## Quick start (local)

### Prerequisites

- Docker
- `gcloud` CLI, authenticated (`gcloud auth login` and
  `gcloud auth application-default login`)
- A GCP project set as default (`gcloud config set project YOUR-PROJECT`)

### Run

```bash
make local
```

This stops any existing container, builds the image, starts it (mounting
`~/.config/gcloud` read-only), and tails the logs. You should see:

```
[gcloud] ready, 1 tools registered
[storage] ready, 15 tools registered
[observability] ready, 13 tools registered
[aggregator] started; 3/3 servers ready, 29 tools registered
[entrypoint] MCP HTTP server listening on :8080
```

### Smoke test

```bash
make test
# {
#   "status": "healthy",
#   "servers": {
#     "gcloud":        { "status": "ready", "pid": ... },
#     "observability": { "status": "ready", "pid": ... },
#     "storage":       { "status": "ready", "pid": ... }
#   }
# }
```

### Configure Claude Code

Add to `~/.claude/settings.json` or your project's `.claude/settings.json`:

```json
{
  "mcpServers": {
    "gcloud": {
      "type": "http",
      "url": "http://localhost:8080/mcp"
    }
  }
}
```

Restart Claude Code. You'll see 29 tools prefixed by server name
(`gcloud__…`, `storage__…`, `observability__…`).

### Stop

```bash
make stop
```

## Local dev without Docker

If you're modifying the TypeScript:

```bash
npm install
npm run build
PORT=8089 node dist/entrypoint.js
```

The entrypoint resolves the three MCP server binaries from
`./node_modules/.bin/` when `RUN_IN_CONTAINER` is not set, and from
`/app/node_modules/.bin/` otherwise.

## Makefile reference

| Target | What it does |
|---|---|
| `make build` | Build the Docker image |
| `make run` | Run container in background (mounts `~/.config/gcloud:ro`) |
| `make stop` | Stop and remove the container |
| `make logs` | Tail container logs |
| `make local` | `stop → build → run → logs` |
| `make test` | `curl /health` and pretty-print |
| `make clean` | Remove `dist/` and `node_modules/` |

`HOST_PORT` and `IMAGE` can be overridden via env vars
(`HOST_PORT=8089 make run`).

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8080` | HTTP port the MCP server listens on |
| `RUN_IN_CONTAINER` | unset | Set to `true` inside the Dockerfile; switches bin path resolution to `/app/node_modules/.bin/` |

## Deployment

**Not handled in this repo.** Per B&B internal tooling policy, hosted
internal tools live in the K8s cluster behind Google OAuth ingress; Cloud
Run / Vercel / etc. are not approved.

The container is K8s-ready. To request hosting, see
[`deploy/README.md`](deploy/README.md).

## Available tools

The three upstream servers contribute these tools (all prefixed with
`{server}__` once aggregated):

- **gcloud** (1): `run_gcloud_command`
- **observability** (13): `list_log_entries`, `list_log_names`,
  `list_buckets`, `list_views`, `list_sinks`, `list_log_scopes`,
  `list_metric_descriptors`, `list_time_series`, `list_alert_policies`,
  `list_traces`, `get_trace`, `list_group_stats`
- **storage** (15): `list_objects`, `read_object_metadata`,
  `read_object_content`, `delete_object`, `write_object`,
  `update_object_metadata`, `copy_object`, `move_object`, `upload_object`,
  `download_object`, `list_buckets`, `create_bucket`, `delete_bucket`,
  `get_bucket_metadata`, plus IAM and insights tools

For authoritative tool documentation see the
[upstream gcloud-mcp repo](https://github.com/googleapis/gcloud-mcp).

## Troubleshooting

**Port already in use**

The default port is `8080`, which collides with many local dev servers.
Use `HOST_PORT=8089 make run` (or `PORT=8089 node dist/entrypoint.js`
for non-Docker runs).

**`make test` returns "degraded"**

One or more subprocesses didn't come up. `make logs` will show which
server failed. Common causes:

- Stale or missing `gcloud auth application-default login` credentials
  → re-authenticate and `make stop && make local`
- Wrong project set → `gcloud config set project YOUR-PROJECT`

**Subprocess crash loop**

If a server hits 5 consecutive failures it is marked `failed` permanently
and `/health` returns `degraded`. Restart the container after fixing the
underlying cause (typically auth or quota).

## License

Apache-2.0. See [LICENSE](LICENSE).

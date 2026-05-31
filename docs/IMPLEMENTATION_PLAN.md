# the-gcloud-mcp: Implementation Plan

**Date:** 2026-05-31  
**Status:** In Progress  
**Previous:** Design spec approved (2026-05-31-gcloud-mcp-wrapper-design.md)

## Overview

This document breaks down the implementation of the containerized gcloud-mcp wrapper into discrete, sequenced tasks. The workflow follows: Design → Plan → Implement → Test → PR.

All tasks are organized by file/component with clear dependencies and success criteria.

## Phase 1: Project Setup (No Code Dependencies)

These tasks can run in parallel—they set up the project structure and configuration without requiring other components.

### Task 1.1: Create `.gitignore`

**File:** `.gitignore`

**What:**
- Standard Node.js ignore rules
- Include: `node_modules/`, `dist/`, `.env`, `.env.local`, Docker build artifacts, OS files

**Success Criteria:**
- File exists and prevents accidental commits of build artifacts, secrets, and node_modules

---

### Task 1.2: Create `.env.example`

**File:** `.env.example`

**What:**
- Template for environment variables
- Document PORT (default 8080), GCP_PROJECT (auto-detected)
- Non-secret values only

**Success Criteria:**
- File exists with clear documentation of each variable
- Users can copy to `.env` for local overrides

---

### Task 1.3: Create `package.json`

**File:** `package.json`

**What:**
- Node.js project metadata (name, version, description)
- Main entry point: `dist/entrypoint.js` (compiled TypeScript)
- Scripts: `build`, `dev`, `start`, `test`
- Dependencies:
  - `@modelcontextprotocol/sdk` (MCP SDK)
  - `@google-cloud/gcloud-mcp` (gcloud MCP server)
  - `@google-cloud/gcloud-mcp-storage` (storage MCP server)
  - `@google-cloud/gcloud-mcp-observability` (observability MCP server)
- Dev dependencies:
  - `typescript`
  - `@types/node`
  - `ts-node` (for local dev)
  - `nodemon` (for watch mode during dev)

**Success Criteria:**
- `npm install` resolves all dependencies without errors
- `npm run build` produces valid `dist/entrypoint.js`
- `npm start` runs the compiled entrypoint

---

### Task 1.4: Create `tsconfig.json`

**File:** `tsconfig.json`

**What:**
- Strict TypeScript configuration
- Target: ES2020 (Node.js 20+ supports it)
- Module: commonjs
- Lib: es2020
- Output: `dist/` directory
- Include: `src/**/*.ts`
- Exclude: `node_modules/`

**Success Criteria:**
- `tsc --noEmit` passes without errors on empty `src/` directory

---

### Task 1.5: Create `.npmrc` (Optional but Recommended)

**File:** `.npmrc`

**What:**
- Ensure consistent npm behavior across environments
- Set `legacy-peer-deps=true` if needed for MCP SDK compatibility (may not be required)

**Success Criteria:**
- File exists or is omitted if dependencies resolve cleanly without it

---

## Phase 2: Core Implementation (Sequential Dependencies)

These tasks build the runtime code. Task 2.1 is foundational; 2.2–2.4 are independent once 2.1 is complete.

### Task 2.1: Implement `src/entrypoint.ts`

**File:** `src/entrypoint.ts`

**What:**
- Import the 3 MCP server packages (gcloud, storage, observability)
- Register all tools from each server into a single unified MCP server instance
- Create an HTTP server with SSE transport on configured PORT
- Expose `/health` endpoint (returns `{"status":"healthy"}` with 200 status)
- Read `PORT` and `GCP_PROJECT` from environment
- Log startup messages: server listening, SSE endpoint ready

**Key Implementation Details:**
- Use MCP SDK's `SSEServerTransport` for HTTP/SSE
- Merge tool registrations from all 3 servers so they appear as a flat list to Claude Code
- Handle graceful shutdown (SIGTERM, SIGINT)
- All 3 servers' tools will have their own namespacing (e.g., `gcloud_run_list`, `storage_buckets_list`, `logs_query`)

**Success Criteria:**
- `npm run build` produces valid JavaScript with no TypeScript errors
- Compiled `dist/entrypoint.js` can be run with `node dist/entrypoint.js`
- Server listens on configured PORT
- `/health` returns 200 and `{"status":"healthy"}`
- `/sse` endpoint accepts SSE connections
- No runtime errors when entrypoint starts

---

### Task 2.2: Create `Dockerfile` (Multi-Stage Build)

**File:** `Dockerfile`

**What:**

**Stage 1 (Builder):**
- Base: `node:20`
- Copy `package*.json` and `tsconfig.json`
- Run `npm ci` (clean install for reproducibility)
- Copy `src/`
- Run `npm run build` to produce `dist/`

**Stage 2 (Runtime):**
- Base: `node:20-slim` (smaller image)
- Install `gcloud` CLI (via apt: `google-cloud-cli`)
- Copy `package*.json` from stage 1
- Copy `node_modules/` and `dist/` from stage 1
- Set `ENV PORT=8080`, `ENV GCP_PROJECT=` (empty, will auto-detect)
- Expose port 8080
- Health check: `curl http://localhost:8080/health`
- Entrypoint: `node dist/entrypoint.js`

**Success Criteria:**
- `docker build -t the-gcloud-mcp:latest .` completes without errors
- Image is ~1.2–1.5 GB (reasonable for Node + gcloud CLI)
- `docker run -p 8080:8080 the-gcloud-mcp:latest` starts the server
- Health check passes

---

### Task 2.3: Create `Makefile`

**File:** `Makefile`

**Targets:**

| Target | Command | Notes |
|--------|---------|-------|
| `build` | Build Docker image | `docker build -t the-gcloud-mcp:latest .` |
| `run` | Run container in background | Mount `~/.config/gcloud:ro`, map port 8080, `--restart unless-stopped` |
| `stop` | Stop running container | `docker stop the-gcloud-mcp` |
| `logs` | Tail container logs | `docker logs -f the-gcloud-mcp` |
| `local` | Full local cycle | `make stop && make build && make run && make logs` |
| `deploy` | Deploy to Cloud Run | Call `./deploy/cloud-run.sh` |
| `test` | Smoke test | `curl http://localhost:8080/health` |

**Success Criteria:**
- `make local` completes without errors
- `make test` returns 200 status and `{"status":"healthy"}`
- `make logs` tails output in real time
- `make stop` cleanly stops the container

---

### Task 2.4: Create `deploy/cloud-run.sh`

**File:** `deploy/cloud-run.sh`

**What:**
- Bash script for Cloud Run deployment
- Steps:
  1. Detect project ID from `gcloud config get-value project`
  2. Build Docker image locally
  3. Push image to Artifact Registry (`gcr.io/<PROJECT>/the-gcloud-mcp:latest`)
  4. Deploy to Cloud Run with specified service account
  5. Wait for deployment to complete
  6. Output the service URL
- Prompt user for:
  - Region (default: us-central1)
  - Service account email (e.g., `gcloud-mcp-runner@project.iam.gserviceaccount.com`)

**Success Criteria:**
- Script runs without errors when called with `make deploy`
- Image is pushed to Artifact Registry
- Cloud Run service is deployed
- Service URL is output to the user
- Service is accessible at the provided URL via `/health` endpoint

---

## Phase 3: Configuration & Documentation

These are lightweight, independent tasks that finalize the project.

### Task 3.1: Create `LICENSE`

**File:** `LICENSE`

**What:**
- Add appropriate license (user choice: MIT, Apache 2.0, etc.)
- Standard boilerplate

**Success Criteria:**
- File exists and matches the license selected

---

### Task 3.2: Verify `.claude/settings.json` Example

**File:** (No new file; reference in README)

**What:**
- Confirm the MCP configuration block in README matches the actual entrypoint structure
- Example for local: `http://localhost:8080/sse`
- Example for Cloud Run: includes Authorization header with gcloud token

**Success Criteria:**
- Configuration in README is accurate and tested

---

## Phase 4: Testing & Verification

### Task 4.1: Local Development Testing

**What:**
- Run `make local` and verify:
  - Container starts without errors
  - Logs show "Server listening on port 8080" and "SSE endpoint ready"
  - `make test` returns 200 and healthy status
  - Container can be stopped with `make stop`
  - Can be restarted with `make run`

**Success Criteria:**
- Full local development cycle works end-to-end

---

### Task 4.2: Cloud Run Deployment Testing

**What:**
- Run `make deploy` with test service account
- Verify:
  - Image builds and pushes successfully
  - Cloud Run service is created
  - Service URL is accessible
  - `/health` endpoint responds with 200
  - Logs are visible in Cloud Run console

**Success Criteria:**
- Service is deployed and responding to requests

---

### Task 4.3: Claude Code Integration Testing

**What:**
- Add MCP configuration to `.claude/settings.json`
- Restart Claude Code
- Verify gcloud tools appear in the Tools panel
- Test a simple query (e.g., list Cloud Storage buckets)

**Success Criteria:**
- Claude Code can invoke gcloud-mcp tools successfully

---

## Phase 5: Final Steps

### Task 5.1: Commit to Git

**What:**
- Add all new files to staging
- Create feature branch (e.g., `feature/implement-gcloud-mcp`)
- Commit with message: "Implement containerized gcloud-mcp wrapper"

**Success Criteria:**
- All implementation files are committed
- Branch is clean and ready for PR

---

### Task 5.2: Create Draft PR

**What:**
- Push feature branch to remote
- Open draft PR against `main`
- Reference the design spec in the PR description
- Link to the README for usage documentation

**Success Criteria:**
- Draft PR is visible on GitHub
- CI/CD checks pass (if configured)

---

## Dependency Graph

```
Phase 1 (Parallel)
├── Task 1.1: .gitignore
├── Task 1.2: .env.example
├── Task 1.3: package.json
├── Task 1.4: tsconfig.json
└── Task 1.5: .npmrc (optional)
    │
    └──▶ Phase 2 (Sequential within phase)
        ├── Task 2.1: entrypoint.ts (foundational)
        │   ├──▶ Task 2.2: Dockerfile
        │   ├──▶ Task 2.3: Makefile
        │   └──▶ Task 2.4: cloud-run.sh
        │
        └──▶ Phase 3 (Parallel)
            ├── Task 3.1: LICENSE
            └── Task 3.2: Verify .claude/settings.json
                │
                └──▶ Phase 4: Testing (Sequential)
                    ├── Task 4.1: Local testing
                    ├── Task 4.2: Cloud Run testing
                    └── Task 4.3: Claude Code integration
                        │
                        └──▶ Phase 5: Finalization
                            ├── Task 5.1: Git commit
                            └── Task 5.2: Draft PR
```

## Timeline Estimate

- **Phase 1 (Setup):** ~15–20 minutes (all parallel)
- **Phase 2 (Core):** ~45–60 minutes (entrypoint is the anchor; Dockerfile/Makefile/script follow)
- **Phase 3 (Config):** ~5–10 minutes
- **Phase 4 (Testing):** ~20–30 minutes (includes troubleshooting if needed)
- **Phase 5 (Finalization):** ~5–10 minutes

**Total:** ~90–130 minutes (1.5–2 hours) end-to-end, assuming no major blockers.

## Known Risks & Mitigation

| Risk | Mitigation |
|------|-----------|
| MCP server packages may have breaking changes | Pin versions in `package.json` after initial install; test against known-good versions |
| gcloud CLI installation in Dockerfile may fail | Use official Google Cloud image or apt source; test image build locally first |
| Port 8080 already in use locally | Makefile can accept `PORT=9000 make local` override |
| Service account permissions incomplete | Design spec outlines all required IAM roles; deployment script can re-run if roles added later |
| Large Docker image size | Use `node:20-slim` base; consider multi-stage optimization if size becomes prohibitive |

## Success Criteria (Whole Project)

1. ✓ Design spec reviewed and approved
2. ✓ README written with comprehensive Cloud Console instructions
3. ⏳ All Phase 1–5 tasks completed
4. ⏳ Local development cycle works (`make local` → container starts → `/health` responds)
5. ⏳ Cloud Run deployment works (`make deploy` → service created and accessible)
6. ⏳ Claude Code integration works (tools appear in MCP server list, can invoke queries)
7. ⏳ Draft PR created and reviewed

---

## Notes

- **Git workflow:** Follow user's preference (always feature branch + draft PR, never direct commit to main)
- **Code quality:** Ensure strict TypeScript, no `any` types; leverage MCP SDK's type definitions
- **Testing:** Each phase has clear success criteria; do not advance to next phase if current phase fails
- **Documentation:** README already comprehensive; update only if implementation details change

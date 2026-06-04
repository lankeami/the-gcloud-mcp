# Deployment

**Status:** Deployment is intentionally **not** included in this repo.

## Why

Per Boll & Branch internal tooling policy, all hosted internal tools, apps,
dashboards, and automations live in the company Kubernetes cluster behind
Google OAuth ingress. Third-party hosting (Cloud Run, Vercel, Heroku, etc.)
is not approved for internal tooling.

The container produced by this repo is K8s-ready. Building the actual
manifests, ingress configuration, and IAM bindings for the K8s cluster is
work the Tech team owns.

## How to request a deployment

Submit a hosting request to the Tech team:

👉 **https://forms.gle/yb99bwz2xGkHkKLy8**

What to include:

- Repo: `the-gcloud-mcp`
- Image: built from `Dockerfile` at repo root (`make build`)
- Listens on port `8080` (HTTP)
- Endpoints: `/mcp` (MCP Streamable HTTP), `/health` (liveness)
- Auth: requires GCP Application Default Credentials in the pod
  (Workload Identity recommended)
- Resource hint: ~512Mi memory request, ~1 vCPU (carries 3 Node subprocesses
  + a parent Node process)

## What to verify locally before requesting deployment

```bash
make local
make test    # → {"status":"healthy", …}
```

If `make test` reports healthy with all 3 servers (`gcloud`, `observability`,
`storage`) in `ready` state, the image is ready for hosting.

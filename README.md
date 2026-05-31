# the-gcloud-mcp

A containerized wrapper around Google's `gcloud-mcp` that lets Claude Code manage GCP infrastructure through natural language. Spin up VMs, Cloud Functions, databases, GKE clusters, and storage buckets—whether running locally or deployed to Cloud Run.

## What This Is

This project packages three Google Cloud MCP (Model Context Protocol) servers into a single Docker container:
- **gcloud** — manage Compute Engine VMs, Cloud Run services, networking, and other infrastructure
- **storage** — manage Cloud Storage buckets and objects
- **observability** — query Cloud Logs and Cloud Monitoring metrics

The container exposes these tools via HTTP/SSE (Server-Sent Events), making them accessible to Claude Code. You can run it locally for development or deploy to Cloud Run for shared access.

**Why use this?** Instead of manually clicking through the Cloud Console or typing gcloud commands, you can describe what you want in plain language: *"Create a VM in us-central1 with 4 CPUs and 16GB memory"* or *"List all buckets in the project and show their size."*

## Prerequisites

### For Local Development
- **Docker** (Windows, Mac, or Linux) — [install Docker Desktop](https://www.docker.com/products/docker-desktop)
- **gcloud CLI** — [install the Google Cloud CLI](https://cloud.google.com/sdk/docs/install)
- **Node.js 20+** (optional, only if you want to modify the code) — [install Node.js](https://nodejs.org/en/download)
- **A GCP project** with a configured account — see [Quick Start](#quick-start-local) below

### For Cloud Run Deployment
- Everything above, PLUS:
- **gcloud CLI** authenticated with `gcloud auth login`
- **Artifact Registry API** enabled in your GCP project
- A **service account** with appropriate IAM roles (created in the Cloud Console)

## Quick Start: Local Development

### Step 1: Clone and Prepare

```bash
git clone <this-repo-url>
cd the-gcloud-mcp
```

### Step 2: Authenticate with Google Cloud

You must be logged in to Google Cloud so the container can access your credentials.

```bash
gcloud auth login
gcloud auth application-default login
```

The container will mount your credentials from `~/.config/gcloud` (read-only—no secrets are copied into the Docker image).

### Step 3: Build and Run Locally

```bash
make local
```

This command:
1. Stops any existing container
2. Builds the Docker image
3. Runs the container (mounts your gcloud credentials, maps port 8080)
4. Tails the container logs

You should see output like:
```
[INFO] Server listening on port 8080
[INFO] SSE endpoint ready at http://localhost:8080/sse
```

### Step 4: Configure Claude Code

Add the MCP server to Claude Code's configuration:

**File location:**
- **Claude Code desktop app:** `~/.claude/settings.json` or project `.claude/settings.json`
- **Claude Code web (claude.ai):** Project `.claude/settings.json`

**Add this block to the `mcpServers` object:**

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

After saving, restart Claude Code. You should now see gcloud tools in the MCP server list.

### Step 5: Test It

In Claude Code, ask something like:
- *"What Cloud Run services are deployed in my GCP project?"*
- *"List my Cloud Storage buckets."*
- *"Show me the recent error logs from my services."*

### Stopping the Container

```bash
make stop
```

## Deployment to Cloud Run

Cloud Run allows you to deploy the container so Claude Code can access it from anywhere (not just your local machine). This section uses the **Google Cloud Console web interface** for all setup steps.

### Overview of the Process

You will:
1. Create a service account in the Cloud Console (identity for the Cloud Run service)
2. Grant it IAM roles (permissions to manage your GCP infrastructure)
3. Enable required APIs
4. Deploy the container using a script
5. Add the Cloud Run URL to Claude Code's configuration

### Step 1: Create a Service Account

A service account is a special Google Cloud identity that the Cloud Run service will use to access your infrastructure.

1. Go to the [Google Cloud Console](https://console.cloud.google.com)
2. From the top-left menu, click **Select a Project** and choose your project
3. In the left sidebar, search for or navigate to **IAM & Admin** → **Service Accounts**
4. Click **Create Service Account** (top of the page)
5. Fill in the form:
   - **Service account name:** `gcloud-mcp-runner` (or any name you prefer)
   - **Service account ID:** Auto-filled based on the name (you can customize this)
   - **Description (optional):** `Service account for the gcloud-mcp Cloud Run service`
6. Click **Create and Continue**
7. Skip the "Grant this service account access to project" step for now (you'll add roles next)
8. Click **Done**

### Step 2: Grant IAM Roles to the Service Account

The service account needs permissions to manage your GCP infrastructure.

1. In **IAM & Admin** → **Service Accounts**, find the service account you just created (`gcloud-mcp-runner`)
2. Click on the service account name to open its details page
3. Click the **Permissions** tab (or go back and click **Grant Access** in the service accounts list)
4. Click **Grant Access** (if not already on a grants page)
5. In the **Add principals** dialog:
   - Paste the service account email (visible on the service account details page, e.g., `gcloud-mcp-runner@YOUR-PROJECT.iam.gserviceaccount.com`)
   - Click in the **Role** dropdown and add these roles one at a time:
     - `Compute Admin` (manage VMs and networking)
     - `Cloud Run Admin` (manage Cloud Run services)
     - `Storage Admin` (manage Cloud Storage buckets)
     - `Logs Viewer` (read Cloud Logs)
     - `Monitoring Viewer` (read Cloud Monitoring metrics)
     - `Kubernetes Engine Admin` (manage GKE clusters, if needed)
6. Click **Save**

**Note:** These are broad permissions. In production, you can restrict roles to specific resources or use custom roles.

### Step 3: Enable Required APIs

The gcloud-mcp container makes API calls to various Google Cloud services. You must enable these APIs in your project.

1. In the Cloud Console, go to **APIs & Services** → **Library**
2. Search for each API below and enable it:
   - **Cloud Run API**
   - **Cloud Compute API**
   - **Cloud Storage API**
   - **Cloud Logging API**
   - **Cloud Monitoring API**
   - **Artifact Registry API** (needed to push the Docker image)
   - **Kubernetes Engine API** (if you plan to manage GKE)

For each API:
1. Click the API name in the search results
2. Click **Enable**
3. Wait for the confirmation message

### Step 4: Deploy to Cloud Run

1. **From your terminal** (where you cloned this repo), run:

```bash
make deploy
```

This script will:
- Build the Docker image
- Push it to Google Artifact Registry (a private container repository)
- Deploy the image to Cloud Run
- Create a service URL (something like `https://the-gcloud-mcp-HASH-REGION.a.run.app`)

During the deployment, the script may prompt you for:
- **Region:** Choose a region close to your data (e.g., `us-central1`)
- **Service account:** Enter the service account email you created in Step 1 (e.g., `gcloud-mcp-runner@YOUR-PROJECT.iam.gserviceaccount.com`)

2. **Copy the service URL** from the output. It will look like:
```
Service deployed to: https://the-gcloud-mcp-HASH-REGION.a.run.app
```

### Step 5: Verify Deployment in the Cloud Console

You can verify the deployment succeeded by checking Cloud Run in the console:

1. Go to [Google Cloud Console](https://console.cloud.google.com)
2. Search for **Cloud Run** in the sidebar
3. You should see a service named `the-gcloud-mcp-wrapper` with a green checkmark
4. Click on it to see:
   - The service URL
   - Deployment details
   - Logs and metrics

### Step 6: Configure Claude Code for Cloud Run

Add the Cloud Run URL to Claude Code's MCP configuration:

**File location:** Project `.claude/settings.json` (checked into your repo)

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

Replace `the-gcloud-mcp-HASH-REGION.a.run.app` with your actual Cloud Run service URL.

The `Authorization` header automatically generates a token from your gcloud credentials. When Claude Code calls the service, it includes this token to authenticate.

## Makefile Reference

| Command | What it does |
|---------|-------------|
| `make build` | Build the Docker image locally |
| `make run` | Run the container in the background (mounts gcloud credentials, maps port 8080) |
| `make stop` | Stop the running container |
| `make logs` | Tail container logs in real-time |
| `make local` | Full local cycle: `stop → build → run → logs` |
| `make deploy` | Deploy to Cloud Run (builds image, pushes to Artifact Registry, deploys to Cloud Run) |
| `make test` | Run a smoke test (HTTP GET to `/health` endpoint) |

## Environment Variables

The container reads these environment variables at startup:

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `8080` | Port on which the SSE server listens |
| `GCP_PROJECT` | Auto-detected | GCP project ID (usually auto-set; override if needed) |

You can override these when running locally:

```bash
docker run -e PORT=9000 -e GCP_PROJECT=my-project ...
```

## Architecture

The container is a thin Node.js entrypoint that imports the 3 gcloud-mcp server packages and merges their tools into a single MCP server. All tools are exposed over HTTP/SSE.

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

## Troubleshooting

### Local Development

**"Port 8080 is already in use"**
- Another service is using port 8080
- Solution: Stop the other service, or edit the Makefile to use a different port (e.g., `PORT=9000`)

**"Docker daemon is not running"**
- Docker Desktop is not started
- Solution: Open Docker Desktop

**"authentication required" error when running container**
- The gcloud credentials were not properly mounted or authenticated
- Solution:
  ```bash
  gcloud auth login
  gcloud auth application-default login
  make stop
  make local
  ```

**"Tool not found" in Claude Code**
- The MCP server is not properly registered
- Solution:
  1. Check that `make test` returns a 200 response
  2. Restart Claude Code
  3. Verify the URL in your `.claude/settings.json` is correct (check logs with `make logs`)

### Cloud Run Deployment

**"Unauthorized" or "403 Forbidden" error**
- The service account doesn't have the required IAM roles
- Solution: Go back to Step 2 of the deployment section and verify all 6 roles were added

**"Image push failed" during `make deploy`**
- The Artifact Registry API is not enabled
- Solution: Go to Step 3 (Enable Required APIs) and enable **Artifact Registry API**

**"Service account not found"**
- The service account email is incorrect or doesn't exist
- Solution:
  1. Go to Cloud Console → **IAM & Admin** → **Service Accounts**
  2. Copy the exact service account email
  3. Run `make deploy` again and paste the correct email when prompted

**"Quota exceeded" error**
- You've hit API rate limits or quota limits in your GCP project
- Solution:
  1. Wait a few minutes and retry
  2. Check your GCP billing and quota settings in the Cloud Console

**Cloud Run service appears but returns errors**
- Check the logs in Cloud Run:
  1. Go to Cloud Console → **Cloud Run**
  2. Click the `the-gcloud-mcp-wrapper` service
  3. Click the **Logs** tab
  4. Look for error messages and debug based on the output

### General Debugging

1. **Check container health:**
   ```bash
   curl http://localhost:8080/health
   ```
   Should return `{"status":"healthy"}` and a 200 status code.

2. **View detailed logs:**
   ```bash
   make logs
   ```

3. **Test a specific tool:** In Claude Code, use the Tools panel to manually test a specific gcloud or storage tool and inspect the response.

4. **Reset everything and start fresh:**
   ```bash
   make stop
   docker image rm the-gcloud-mcp:latest
   make local
   ```

## Next Steps

- **Customize IAM roles** for production use (apply least-privilege access)
- **Set up monitoring** in Cloud Run to track usage and errors
- **Configure auto-scaling** settings for Cloud Run if you expect heavy load
- **Implement cost budgets** in the Cloud Console to monitor GCP spending

## Support

For issues or questions:
1. Check the Troubleshooting section above
2. Review the [design spec](docs/superpowers/specs/2026-05-31-gcloud-mcp-wrapper-design.md) for technical architecture details
3. Consult the [gcloud-mcp documentation](https://github.com/googleapis/gcloud-mcp) for upstream server behavior

## License

See LICENSE file in this repository.

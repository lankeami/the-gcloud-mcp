.PHONY: help build run stop logs local test clean

IMAGE        ?= the-gcloud-mcp:latest
CONTAINER    ?= the-gcloud-mcp
HOST_PORT    ?= 8080
GCLOUD_CFG   ?= $(HOME)/.config/gcloud

help: ## Show this help
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z_-]+:.*?## / {printf "  %-12s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

build: ## Build the Docker image
	docker build -t $(IMAGE) .

run: ## Run the container (background), mounts ~/.config/gcloud read-only
	docker run -d \
	  --name $(CONTAINER) \
	  --restart unless-stopped \
	  -p $(HOST_PORT):8080 \
	  -v $(GCLOUD_CFG):/root/.config/gcloud:ro \
	  $(IMAGE)

stop: ## Stop and remove the container
	-docker stop $(CONTAINER)
	-docker rm $(CONTAINER)

logs: ## Tail container logs
	docker logs -f $(CONTAINER)

local: stop build run logs ## Full local cycle: stop, build, run, tail logs

test: ## Hit /health on the running container
	curl -fsS http://localhost:$(HOST_PORT)/health | jq .

clean: ## Remove build artifacts and dependencies
	rm -rf dist node_modules

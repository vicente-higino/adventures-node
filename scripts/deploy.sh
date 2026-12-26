#!/bin/bash

# Deploys one published version of the server.
#
#   ssh server 'REPO_PATH=/path/to/repo IMAGE_TAG=1.10.10 bash -s' < ./scripts/deploy.sh
#
# To roll back, deploy an earlier version. Database migrations are not undone.
#
# The compose file in REPO_PATH must use ${IMAGE_TAG:-latest} in the server's image, and
# should give the server a healthcheck: without one, only "running" is checked.

set -euo pipefail

KEEP_IMAGES=3
WAIT_SECONDS=120

# In a function so bash reads the whole script from stdin before running it.
main() {
    cd "${REPO_PATH:?REPO_PATH is required}"
    : "${IMAGE_TAG:?IMAGE_TAG is required, e.g. 1.10.10}"
    export IMAGE_TAG="${IMAGE_TAG#v}"

    local image container previous="none"
    # May also list the images of services the server depends on.
    image=$(docker compose config --images server | grep -E "/adventures-node:" || true)
    if [[ "$image" != *":$IMAGE_TAG" ]]; then
        echo "The server's image is '${image:-not found}', expected tag '$IMAGE_TAG'." >&2
        echo "Use \${IMAGE_TAG:-latest} in the server's image in the compose file." >&2
        exit 1
    fi

    container=$(docker compose ps -q server)
    if [[ -n "$container" ]]; then
        previous=$(docker inspect --format '{{.Config.Image}}' "$container")
    fi
    echo "Deploying $image (currently $previous)"

    docker compose pull server
    if ! docker compose up -d --no-deps --wait --wait-timeout "$WAIT_SECONDS" server; then
        docker compose logs --tail 100 server
        echo "Deploy of $image failed. Previous image: $previous" >&2
        exit 1
    fi

    # A manual "docker compose up" uses "latest", so point it at this version.
    # Not stored in .env: the databases load it too and would be recreated.
    docker tag "$image" "${image%:*}:latest"

    # Keep this app's newest images. Docker refuses to remove one that is in use.
    docker image ls "${image%:*}" --format '{{.ID}}' | awk '!seen[$0]++' | tail -n "+$((KEEP_IMAGES + 1))" |
        while read -r id; do docker image rm "$id" || true; done

    docker compose ps server
    docker compose logs --tail 50 server
    echo "Deployed $image"
}

main

#!/bin/sh
set -eu

if [ -n "${CONTAINER_ENGINE:-}" ]; then
  ENGINE="$CONTAINER_ENGINE"
elif command -v podman >/dev/null 2>&1; then
  ENGINE="podman"
elif command -v docker >/dev/null 2>&1; then
  ENGINE="docker"
else
  echo "Error: neither podman nor docker was found in PATH." >&2
  echo "Install Podman or Docker Desktop (or set CONTAINER_ENGINE) to run local PostgreSQL 18.7." >&2
  exit 1
fi

CONTAINER_NAME="lesslonely-postgres"

if "$ENGINE" container inspect "$CONTAINER_NAME" >/dev/null 2>&1; then
  "$ENGINE" start "$CONTAINER_NAME"
else
  "$ENGINE" run -d --name "$CONTAINER_NAME" \
    --publish 127.0.0.1:54329:5432 \
    --env POSTGRES_USER=lesslonely \
    --env POSTGRES_PASSWORD=lesslonely \
    --env POSTGRES_DB=lesslonely \
    --volume lesslonely-postgres:/var/lib/postgresql \
    docker.io/library/postgres:18.7
fi

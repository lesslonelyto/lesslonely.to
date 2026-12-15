#!/bin/sh

status=0
podman container exists lesslonely-postgres || status=$?
case "$status" in
  0) podman start lesslonely-postgres ;;
  1) podman run -d --name lesslonely-postgres \
       --publish 127.0.0.1:54329:5432 \
       --env POSTGRES_USER=lesslonely \
       --env POSTGRES_PASSWORD=lesslonely \
       --env POSTGRES_DB=lesslonely \
       --volume lesslonely-postgres:/var/lib/postgresql \
       docker.io/library/postgres:18.7 ;;
  *) exit "$status" ;;
esac

#!/bin/sh
set -eu

if [ "${RUN_MIGRATIONS:-false}" = "true" ]; then
  ./node_modules/.bin/prisma migrate deploy
fi

if [ "$#" -gt 0 ]; then
  exec "$@"
fi

case "${APP_ROLE:-api}" in
  api)
    exec node dist/apps/api/main.js
    ;;
  worker)
    exec node dist/apps/worker/main.js
    ;;
  migrate)
    exec ./node_modules/.bin/prisma migrate deploy
    ;;
  *)
    echo "Unsupported APP_ROLE: ${APP_ROLE}" >&2
    exit 64
    ;;
esac

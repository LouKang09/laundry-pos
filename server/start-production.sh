#!/bin/sh
set -eu

# Fail closed: never accept traffic before the schema and initial settings exist.
# Both commands are idempotent and preserve existing business data.
if [ "${COMMERCIAL_MODE:-false}" != "true" ]; then
  npm run db:migrate
  npm run db:seed
fi
exec node server/src/index.js

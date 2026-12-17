#!/usr/bin/env bash
# Starts the local Postgres DB, then runs the local API (:3001) and the frontend (:5173).
# Run it with `npm run dev:all` (keeps DB data) or `npm run dev:all:reset` (resets the DB first).
# Ctrl+C stops both servers; the DB container keeps running
# (stop it with: npm run dev:db:down --workspace=api).
set -euo pipefail

cd "$(dirname "$0")/../.."

if [ "${1:-}" = reset ]; then
  npm run dev:db:reset
else
  docker compose -f api/docker-compose.yml --profile dev up -d --wait postgres-dev
fi

# Note: Ctrl+C makes npm print "Lifecycle script failed (code 130)"; that's expected.
npm run dev:api & npm run dev:local & wait

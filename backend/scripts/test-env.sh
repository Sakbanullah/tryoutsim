# test-env — point this shell at the isolated test database before running the DB tests.
#
#   . ./scripts/test-env.sh
#   node --test --test-concurrency=4
#
# The credentials are the ones already in ../.env; only the database name changes to `tryoutsim_test`.
# The source database may be named `tryoutsim` (local) or `postgres` (hosted Supabase), so the rewrite
# replaces the final path segment before the optional query string, not one hard-coded name.
# Nothing is created, migrated or granted here: the test database must already exist and be provisioned.
# Never sourced by the app.

T=$(printf '%s' "$DATABASE_URL" | sed -E 's#/[^/?]+(\?|$)#/tryoutsim_test\1#')
A=$(printf '%s' "$DATABASE_URL_APP" | sed -E 's#/[^/?]+(\?|$)#/tryoutsim_test\1#')
export DATABASE_URL="$T" DATABASE_URL_SERVE="$T" DATABASE_URL_APP="$A"
# A hosted database adds network latency to every interactive transaction; Prisma's 5 s default expires
# mid-transaction on the submit path. This is a test-only override — production keeps the documented default.
export PRISMA_TX_TIMEOUT_MS="${PRISMA_TX_TIMEOUT_MS:-60000}"
export PGPOOL_CONNECT_TIMEOUT_MS="${PGPOOL_CONNECT_TIMEOUT_MS:-30000}"

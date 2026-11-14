# test-env — point this shell at the isolated test database before running the DB tests.
#
#   . ./scripts/test-env.sh
#   node --test --test-concurrency=4
#
# The credentials are the ones already in ../.env; only the database name changes (tryoutsim -> tryoutsim_test).
# Nothing is created, migrated or granted here: the test database must already exist and be provisioned.
# Never sourced by the app.

T=$(printf '%s' "$DATABASE_URL" | sed -E 's#(/tryoutsim)(\?|$)#\1_test\2#')
A=$(printf '%s' "$DATABASE_URL_APP" | sed -E 's#(/tryoutsim)(\?|$)#\1_test\2#')
export DATABASE_URL="$T" DATABASE_URL_SERVE="$T" DATABASE_URL_APP="$A"

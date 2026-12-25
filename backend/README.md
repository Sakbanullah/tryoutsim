# Backend

The local API over PostgreSQL 18. It implements the contracts in:

- [docs/backend/API_SPECIFICATION.md](../docs/backend/API_SPECIFICATION.md) and
  [API_ENDPOINTS.md](../docs/backend/API_ENDPOINTS.md)
- [docs/backend/DATABASE_SCHEMA.md](../docs/backend/DATABASE_SCHEMA.md) over PostgreSQL 18
  ([ADR-002](../docs/decisions/ADR-002-sqlite.md))
- [docs/examination/SCORING_METHODOLOGY.md](../docs/examination/SCORING_METHODOLOGY.md)

## Run

```sh
node src/main.js        # after the one-time provisioning in db/README.md
node --test             # unit and database tests
```

The process binds loopback only, refuses any other `HOST`, applies no migration at start and serves
`/api/v1`. Migrations are an operator step: `npm run migrate:status` and `npm run migrate:deploy`
under the migration role (`prisma.config.ts`). The database tests need the isolated database prepared
by `scripts/test-env.sh` (`. ./scripts/test-env.sh` before `node --test`).

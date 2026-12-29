# TryoutSim

TryoutSim is a local-first, single-user study app for the Indonesian **CPNS SKD** exam. It runs
tryouts and practice sessions, scores them deterministically from a frozen session snapshot, and
keeps the data on your own machine. It serves CPNS only — no other recruitment pathway is in scope.

SKD stands for *Seleksi Kompetensi Dasar*. Its three sub-tests are **TWK** (Tes Wawasan Kebangsaan),
**TIU** (Tes Intelegensia Umum), and **TKP** (Tes Karakteristik Pribadi).

The project is not production-ready yet. It is an actively developed personal tool, and some
screens still read mock data while the backend catches up. See [Current status](#current-status).

---

## Why this project exists

### Measure base knowledge

I wanted a way to see how well I actually understand the material I am studying, beyond simply
answering another set of questions. A tryout produces a score, but the more useful question is
whether my understanding is improving. TryoutSim is meant to make that kind of periodic check
possible.

### Track learning progress over time

The long-term goal is to make progress visible:

- establish a baseline before regular practice,
- follow results across repeated sessions,
- find competencies and sub-materials that remain weak,
- check whether study habits are producing real improvement,
- compare results from different points in time.

These are project goals, not a claim that every analysis feature is finished. The current
implementation already stores sessions, answers, and score results; the analytics and
recommendation endpoints that turn this history into progress reports are still being completed.
See [Current status](#current-status) for the exact boundary.

### Run without a subscription

A main reason for building this was to have a practice platform that does not depend on a paid
subscription. The design principle is:

- the core flow must not require a paid service,
- free and self-hosted software is preferred,
- operational cost should stay as low as possible,
- optional AI features must remain optional.

This is a design target, not a promise that every possible deployment is free. The app runs on
software you install yourself, but you still provide the computer, storage, electricity, and
backups. If you enable AI question generation, the chosen AI provider may charge for its own API
usage. The app does not hide that cost or require a provider for the non-AI parts to work.

### Keep full control

I also wanted control over the platform itself:

- the source code and implementation,
- the database and its schema,
- the question and material collections,
- the business logic and user flow,
- the ability to add features without waiting for a vendor.

The project is deliberately local-first and single-user. It is also a way to learn software
engineering by building and operating the system directly, including database provisioning,
migrations, testing, and deployment.

---

## What TryoutSim is

TryoutSim is a personal CPNS SKD preparation workspace. The intended user is one learner running
the app on a local Windows machine; it is not a multi-user service and has no login or account
system.

The main learner flow is:

1. **Beranda** shows the next useful action and the latest standing.
2. **Tryout** starts a full SKD simulation or a single-subtest package. The exam configuration is
   resolved by the server and frozen into the session; the learner does not choose a config.
3. The runner supports question navigation, flagging, answer persistence, and a timer based on
   accumulated active time. A session can be paused and resumed.
4. Submitting scores the session from its frozen snapshot. Explanations are withheld until the
   session ends.
5. **Latihan** provides practice by sub-material, with feedback after each answer.
6. **Progres** and **Kelola** hold the longer-term views and management screens: question bank,
   generation jobs, AI settings, exam configs, review, materials, packages, settings, and
   notifications.

The application is designed around a few hard rules:

- **CPNS only.** No screen, package, report, or prompt offers another recruitment pathway.
- **Snapshot-first scoring.** Scoring is a pure function over the submitted answers, the frozen
  session snapshot, and the scoring version. It does not read live configuration or the network.
- **Score and verdict are separate.** A score is always produced. A pass/fail verdict is shown only
  when the relevant threshold set has a valid approval.
- **The frontend renders; it does not recompute.** Scores, percentages, and verdicts come from the
  backend contract. The client does not re-derive them.
- **Regulatory honesty.** When a CPNS 2026 instrument is not verified, the app uses a
  `provisional` configuration labelled **Belum Terverifikasi**. It does not present that basis as
  official. See [docs/examination/CPNS_2026_REGULATIONS.md](docs/examination/CPNS_2026_REGULATIONS.md).
- **Secrets stay secret.** Database credentials live in a local, git-ignored `.env` file. AI provider
  keys are write-only through the API and are kept in the operating system's credential store when
  it is available, with an in-memory fallback when it cannot be opened. Keys are not stored in the
  database or the frontend bundle.

TryoutSim is not an official exam simulator, not a source of legal or regulatory truth, and not a
replacement for the official CPNS announcement.

---

## Current status

The repository contains a working frontend, a working backend, and a PostgreSQL schema. It is still
under active development, and the documentation was re-baselined on 2026-11-08; some planning
documents describe earlier states. Where this README and an old status line disagree, this README
follows the code in the repository.

### Available now

- **Frontend application** — React SPA with the learner screens and the management screens:
  Beranda, Tryout, Latihan, Progres, and Kelola (questions, generation, AI settings, exam configs,
  review, materials, packages, settings, notifications).
- **HTTP mode (default)** — the frontend sends requests through the Vite proxy to the backend.
  Screens whose backend route does not exist yet show an explicit "not available" outcome rather
  than fabricated data.
- **Mock data mode (opt-in)** — set `VITE_API_MODE=mock` to run without a backend. This is the
  Gate 2 mock data set, including fixtures and runnable self-checks.
- **Backend API** on `127.0.0.1:4317`, under `/api/v1`:
  - health and bootstrap,
  - taxonomy and Latihan sub-material listing,
  - exam-config read and provisional approval,
  - package read, retirement, and session start,
  - session runner, answer autosave, pause/resume, submit, score, result, review, deletion impact,
    and deletion,
  - question bank, lifecycle changes, review, reports, bulk archive, duplicate clusters, and
    sampling outcomes,
  - materials and material lifecycle,
  - notifications,
  - AI providers, model capabilities, routing, and generation jobs.
- **PostgreSQL persistence** — Prisma schema and versioned migrations, with separate migration and
  application roles.
- **Provisioning and recovery scripts** — PowerShell scripts for roles, database, grants, password
  rotation, and the local environment file.
- **Backend tests** — `node:test` suites covering domain rules, routes, database behaviour, and
  provisioning helpers.
- **Frontend checks** — TypeScript type checking, production build, and fixture/HTTP-client
  self-checks.

### In progress or incomplete

- **Analytics and trends** — the frontend has Progres screens, but the backend does not yet serve
  `/analytics` or `/analytics/trends`. In HTTP mode those areas report that the route is not
  available.
- **Recommendations and targeted drills** — recommendation and drill endpoints are not implemented
  yet.
- **Backup and restore** — the specification exists, but the backend does not serve the backup or
  restore routes yet.
- **Authoring exam configs and packages** — the backend exposes read/approval/retire operations, but
  not the create routes the frontend anticipates. A fresh database therefore starts without exam
  configs or packages.
- **Fresh-install content** — taxonomy can be seeded with a script. There is no seed path yet for
  exam configs, packages, or questions.
- **End-to-end coverage** — there is no browser or full end-to-end test suite. The frontend checks
  are fixture and contract checks, not a substitute for a UI test suite.
- **Production packaging** — no installer, Windows service, auto-start, or container image is
  provided. The documented setup is a local development setup.

### Planned

- Complete the missing API routes and wire the remaining screens to the HTTP client.
- Add a supported seed/bootstrap path so a clean installation is immediately usable.
- Finish analytics, recommendations, backup/restore, and their tests.
- Add end-to-end coverage for the main learner flow.
- Revisit deployment and backup automation after the core flow is stable.

The project is **not production-ready** and should not be described as such until those gaps are
closed and verified.

---

## Technology

| Layer | Technology | Notes |
|---|---|---|
| Frontend | React 19, TypeScript 5.9, Vite 8 | React Router 7 for routing |
| Styling | Tailwind CSS 4 | Via `@tailwindcss/vite` |
| Backend | Node.js 24, `node:http` | No HTTP framework |
| Database | PostgreSQL 18 | Local server, manually provisioned |
| ORM / access | Prisma ORM 7, `@prisma/adapter-pg`, `pg` | Prisma for the schema and typed client; raw SQL where the schema needs it |
| Migrations | Prisma Migrate | SQL migrations in `backend/prisma/migrations`; never `prisma db push` |
| Backend tests | `node:test` | Run with `npm test` |
| Frontend checks | TypeScript and Node scripts | No browser test runner in the repository |
| Secrets | OS credential store | AI provider keys are write-only; database role passwords live in a local `.env` |

The backend requires **Node.js 24 or newer** (`engines` in `backend/package.json`). The frontend is
verified with the same Node.js version. PostgreSQL 18 is the documented and provisioned database
version.

There is no root workspace `package.json`. Install and run dependencies separately in `frontend/`
and `backend/`.

---

## Architecture

```text
Browser
  |
  |  http://127.0.0.1:5173
  v
React SPA (Vite dev server)
  |
  |  /api/v1  (Vite proxy, same origin)
  v
node:http server on 127.0.0.1:4317
  |
  +-- router -> route modules
  +-- domain services: scoring, validation, lifecycle, clock, approval
  +-- repositories
  |
  +-- Prisma 7 + @prisma/adapter-pg + pg
  |
  v
PostgreSQL 18 (local instance, database "tryoutsim")

Optional, only when configured:
  generation jobs -> OpenAI-compatible AI provider
```

Key boundaries:

- The frontend has one data seam (`frontend/src/data/`). Screens do not know whether the mock or
  the HTTP client answered.
- The backend owns configuration binding, snapshot creation, scoring, and verdict decisions.
- PostgreSQL is the only datastore. There is no fallback database.
- The backend binds to loopback and takes a single-instance lock. It is not designed to be exposed
  to a network.
- AI generation is a background job. The rest of the app remains usable when no provider is
  configured.

More detail lives in
[docs/architecture/SYSTEM_ARCHITECTURE.md](docs/architecture/SYSTEM_ARCHITECTURE.md) and
[docs/architecture/DATA_FLOW.md](docs/architecture/DATA_FLOW.md).

---

## Running locally

The provisioning scripts currently target Windows and PowerShell. The steps below describe a clean
local setup: install the tools, provision PostgreSQL, apply migrations, start the backend, and start
the frontend.

### 1. Prerequisites

- Windows with PowerShell.
- Git.
- Node.js 24 or newer and npm.
- PostgreSQL 18, installed and running locally, with `psql` available on `PATH`.
  - If `psql` is not on `PATH`, the provisioning script accepts `-PsqlPath`; for example
    `-PsqlPath "C:\Program Files\PostgreSQL\18\bin\psql.exe"`.
- A PostgreSQL superuser account (normally `postgres`) whose password you know. The provisioning
  script asks for it once at the console and does not store it.
- Optional: an OpenAI-compatible AI provider endpoint and API key, if you want to generate
  questions. The core app does not require one.

### 2. Clone the repository

```powershell
git clone <repository-url> tryoutsim
cd tryoutsim
```

Replace `<repository-url>` with the actual clone URL.

### 3. Install dependencies

There are two independent packages:

```powershell
cd frontend
npm install

cd ..\backend
npm install
```

### 4. Prepare the environment file

Do **not** copy a real `.env` into the repository, and never commit it. The provisioning script
creates the local file at the repository root (`.env`) with the two database role connection
strings. It is covered by `.gitignore` and should be readable by your Windows account only.

The expected shape is shown in [backend/db/.env.example](backend/db/.env.example). Use placeholders
like these in local notes; never commit actual values:

```ini
DATABASE_URL="postgresql://tryoutsim_migrator:<migrator-password>@127.0.0.1:5432/tryoutsim"
DATABASE_URL_APP="postgresql://tryoutsim_app:<app-password>@127.0.0.1:5432/tryoutsim"
NODE_ENV=development
PORT=4317
```

The backend reads only `DATABASE_URL_APP`. Prisma Migrate reads only `DATABASE_URL`. The PostgreSQL
superuser password is not stored in this file; `provision.ps1` reads it from the console without
echo.

If the file exists but is not owner-only, fix its permissions once:

```powershell
icacls .env /inheritance:r /grant:r "$env:USERNAME:(F)"
```

### 5. Provision PostgreSQL

With PostgreSQL 18 running, run the provisioning script from `backend/`:

```powershell
cd backend
.\db\provision.ps1
```

It creates the `tryoutsim_migrator` and `tryoutsim_app` roles, creates the `tryoutsim` database, and
writes the connection strings to the root `.env`. It is idempotent: re-running it leaves credentials
the server already accepts alone. These are explicit operator actions; the running application
never creates a database, role, or password on its own.

The application role owns nothing and has no DDL or `CREATEDB` rights. The migration role owns the
schema objects and runs migrations.

### 6. Apply migrations and grants

Load the environment into the current PowerShell session, then apply the versioned migrations as the
migration role:

```powershell
. .\db\Load-Env.ps1
npm run migrate:status
npm run migrate:deploy
```

Then apply the grants, once per machine and again only when a new table or function is added:

```powershell
psql -X -v ON_ERROR_STOP=1 -d tryoutsim -U tryoutsim_migrator `
  -v app_role=tryoutsim_app -v migrator_role=tryoutsim_migrator -v database=tryoutsim `
  -f .\db\provision-grants.sql
```

`psql` may prompt for the migrator role password. Do not put that password in a command that will
be committed or pasted into a public log. Use the value stored in the local `.env` when prompted.

Do **not** use `prisma db push`. This project deliberately uses Prisma Migrate and the checked-in
SQL migrations.

### 7. Seed the taxonomy

A freshly migrated database has no taxonomy rows. Seed them from the canonical taxonomy document:

```powershell
node scripts/seed-taxonomy.mjs
```

This script is idempotent and connects as the migration role. It fills the competency tree, which
the frontend needs for competency names and Latihan sub-material lists.

A fresh database still has no exam configs, packages, or questions. Those authoring and seeding
paths are not complete yet; see [Current status](#current-status).

### 8. Start the backend

From `backend/`, in the same PowerShell session that loaded the environment (or after loading it
again):

```powershell
. .\db\Load-Env.ps1
npm start
```

Expected log line:

```text
{"level":"info","event":"ready","host":"127.0.0.1","port":4317}
```

Check readiness:

```powershell
curl.exe http://127.0.0.1:4317/api/v1/health
```

The backend needs the database to be reachable. A missing or rejected connection is a start failure
with a stated remedy, not a silent fallback. It also refuses to start if another TryoutSim instance
holds the single-instance lock.

The `npm start` script does not load `.env` by itself. Use `db/Load-Env.ps1`, or set the environment
variables in the process some other way, before starting it.

### 9. Start the frontend

Open a second PowerShell window:

```powershell
cd frontend
npm run dev
```

Open **http://127.0.0.1:5173**.

By default the frontend uses the backend through the Vite proxy, so start the backend first. To run
without a backend, create `frontend/.env.local` (git-ignored) with:

```ini
VITE_API_MODE=mock
```

Then restart `npm run dev`. The proxy sends `/api/v1` to `http://127.0.0.1:4317`, so the backend must
be running on its default port. The browser stays same-origin; the backend does not send CORS
headers.

#### Single-origin start (no Vite)

`npm start` serves the built UI from the same origin as the API, so the app needs no dev server and no
CORS grant (AUD-20):

```powershell
cd frontend
npm run build          # once per change, and after every `npm ci`
cd ..\backend
. .\db\Load-Env.ps1
npm start
```

Open **http://127.0.0.1:4317**. The ready line names the folder being served (`"ui":"…frontend\\dist"`),
or `"ui":"api-only"` when no build exists. `UI_DIR` overrides that folder. A page route falls back to
`index.html`, a missing asset stays a `404`, and the built app shares the loopback-only, `Host`-checked,
CSRF-header rules the API already enforces.

### 10. Run the tests and checks

Frontend:

```powershell
cd frontend
npm run typecheck
npm run fixtures
npm run build
```

`npm run fixtures` runs the fixture, mock-route, session-clock, HTTP-client, and related self-checks.
There is no browser test suite in the repository.

Backend:

```powershell
cd backend
. .\db\Load-Env.ps1
npm test
```

`npm test` uses `node:test`. Database-backed tests run when `DATABASE_URL_APP` is set and the
application role can connect; otherwise they are reported as skipped rather than silently passing.
Without any environment loaded, the suite still runs the unit and domain tests.

For the provisioning scripts' own probe suite, see
[backend/db/README.md](backend/db/README.md).

---

## Project structure

```text
tryoutsim/
  backend/
    db/                 PowerShell provisioning, environment, grants, recovery
    prisma/             Prisma schema and SQL migrations
    scripts/            operator scripts (taxonomy seed, batch promotion)
    src/                HTTP server, routes, domain logic, repositories
    test/               node:test suites
  frontend/
    scripts/            runnable fixture and contract checks
    src/
      features/         learner and Kelola screens
      data/             mock/HTTP client seam
      mock/             Gate 2 fixtures
      state/            small shared UI state
      ui/               design-system components
  docs/                 canonical product, examination, backend, frontend, and AI docs
  graphify-out/         local knowledge-graph output (generated, ignored by Git)
```

The documentation set is the source of truth for product and examination rules. Start with
[docs/README.md](docs/README.md).

---

## Documentation map

| Area | Entry point |
|---|---|
| Product requirements | [docs/product/PRD.md](docs/product/PRD.md) |
| Packages and session assembly | [docs/product/PACKAGE_SPECIFICATION.md](docs/product/PACKAGE_SPECIFICATION.md) |
| CPNS 2026 regulations and evidence | [docs/examination/CPNS_2026_REGULATIONS.md](docs/examination/CPNS_2026_REGULATIONS.md) |
| Competency taxonomy | [docs/examination/COMPETENCY_TAXONOMY.md](docs/examination/COMPETENCY_TAXONOMY.md) |
| Questions and validation | [docs/examination/QUESTION_SPECIFICATION.md](docs/examination/QUESTION_SPECIFICATION.md) |
| Scoring and snapshots | [docs/examination/SCORING_METHODOLOGY.md](docs/examination/SCORING_METHODOLOGY.md) |
| API and error envelope | [docs/backend/API_SPECIFICATION.md](docs/backend/API_SPECIFICATION.md) |
| Database schema | [docs/backend/DATABASE_SCHEMA.md](docs/backend/DATABASE_SCHEMA.md) |
| Migrations | [docs/backend/MIGRATION_STRATEGY.md](docs/backend/MIGRATION_STRATEGY.md) |
| Deployment, provisioning, backup | [docs/architecture/DEPLOYMENT_AND_BACKUP.md](docs/architecture/DEPLOYMENT_AND_BACKUP.md) |
| Database provisioning steps | [backend/db/README.md](backend/db/README.md) |
| Frontend information architecture | [docs/frontend/FRONTEND_INFORMATION_ARCHITECTURE.md](docs/frontend/FRONTEND_INFORMATION_ARCHITECTURE.md) |
| Frontend data contracts | [docs/frontend/FRONTEND_DATA_CONTRACTS.md](docs/frontend/FRONTEND_DATA_CONTRACTS.md) |
| AI provider architecture | [docs/ai/AI_PROVIDER_ARCHITECTURE.md](docs/ai/AI_PROVIDER_ARCHITECTURE.md) |
| Roadmap and gates | [docs/roadmap/DEVELOPMENT_ROADMAP.md](docs/roadmap/DEVELOPMENT_ROADMAP.md) |
| Audit register | [docs/AUDIT.md](docs/AUDIT.md) |
| Everything | [docs/README.md](docs/README.md) |

---

## Notes and open items

- **Windows-first setup.** The provisioning scripts are PowerShell and the documented database path
  is a local PostgreSQL 18 installation. Running on another operating system is not documented or
  verified yet.
- **No root package manager.** There is no root `package.json` or workspace script. Run commands in
  `frontend/` and `backend/` separately.
- **No production deployment path yet.** There is no installer, service registration, container
  image, or auto-start flow. The setup above is for local development and personal use.
- **AI is optional.** Question generation needs an OpenAI-compatible provider. Without one, the
  non-AI screens and the manual question/material flow remain usable.
- **No license file is present.** The repository does not currently declare a license.

For setup or behavior that differs from this guide, check the canonical documentation and the source
before filing it as a bug. Several gaps listed above are known work in progress, not hidden
requirements.

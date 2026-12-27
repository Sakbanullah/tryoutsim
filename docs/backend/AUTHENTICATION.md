# Authentication

Canonical authentication and identity posture. Product Owner decision 2026-12-26 (AUD-135) replaces the original
"no auth" decision (ADR-009) for the admin surface; learners still never create an account.

---

## 1. Actors

| Actor | Identity | Credential |
|---|---|---|
| Owner (admin) | the person who installs and manages the app | password → server-side session cookie |
| Participant (learner) | one browser doing tryouts and latihan | opaque server-issued participant cookie |
| Anonymous visitor | a browser with no cookie | read-only public routes; a participant cookie is issued on first learner request |

## 2. Owner admin

- One credential row (`owner_credential`, id `owner`). The password is at least 12 characters and stored only as a
  scrypt hash with the parameters and per-row salt embedded (`scrypt$N$r$p$salt$key`). Plaintext never reaches the
  database, a log or a response.
- `POST /auth/setup` is allowed only while no credential exists. `POST /auth/login` verifies in constant time and
  creates a session. `POST /auth/password` requires the current password and drops every session.
- Five failed attempts per client per 15 minutes are refused with `429 RATE_LIMITED`; a success clears the count.
- **The client key is the loopback peer, so the allowance is global** (SEC-15, accepted design 2026-12-27): the server
  binds `127.0.0.1`, every local client shares `remoteAddress`, and there is no other unforgeable identity to key on.
  A local process can therefore lock the owner out for the window. That is deliberate: this is a single-owner,
  single-machine app, anyone who can reach the port can already stop the process, and a key the client controls would
  let an attacker reset the counter at will. The lockout protects the password, not the availability of an app the same
  user can restart.
- Sessions: 8-hour fixed lifetime, random 256-bit token in an `HttpOnly; SameSite=Lax` cookie (`tryoutsim_owner`),
  only the token's SHA-256 stored. `Secure` is added when the deployment is behind TLS (`COOKIE_SECURE=true`).
- The admin boundary is server-side (`src/auth/access.js`): management routes require the session, learner routes do
  not, and an unknown route defaults to admin. The client-side gate in Kelola is convenience, never the control.

## 3. Participant identity

- Separate cookie (`tryoutsim_participant`), separate table, `HttpOnly; SameSite=Lax`, one year. It is not
  authentication: it identifies one anonymous learner so their sessions belong to them and to no one else.
- The token is a random 256-bit value; only its SHA-256 is stored. A missing, unknown or forged token is replaced by a
  freshly issued participant, never reused. `lastSeenAt` is touched at most hourly.
- The server issues the cookie on the first learner request and puts the participant id on the request. Every session
  read, write, delete and both analytics reads (snapshot and trend) are filtered by it; a session owned by another
  participant answers `404`, so existence is never confirmed. The owner surface passes no participant and still sees
  every row.
- A fresh start removes participant rows that no session points at; sessions themselves go through the sanctioned
  delete path first. Session ids are never the only authorization.

## 4. Why learners never log in

A password for a learner would add a secret that protects a browser the person already controls, while making the
first tryout require an account. The participant cookie gives isolation without a login. The owner password protects
the management surface, which is the part that can change the bank, configs, keys and the database itself.

## 5. Threat conditions that would change this

| condition | then |
|---|---|
| Remote/LAN binding | keep `COOKIE_SECURE=true`, require TLS, and keep the Host allowlist |
| Multiple owners or roles | add roles and per-route authorization, not a shared password |
| A learner must resume on another device | add an explicit export/import token, never a password |

Provider API keys remain outbound credentials, handled by [SECRETS.md](./SECRETS.md), never by this login.

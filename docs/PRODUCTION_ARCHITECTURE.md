# TokenCare production architecture and security

## Source layout

- `web/app/`: Next.js App Router entry pages, static export.
- `web/components/`: role-based clinic, patient and admin UI; shared request, live-update, speech and language utilities.
- `web/worker/api.mjs`: HTTP route composition, authorization orchestration, tenant-scoped writes.
- `web/worker/core/security.mjs`: request size and content-type enforcement, validation, errors, JSON responses, security headers and persistent rate limiting.
- `web/worker/core/auth.mjs`: password hashing, cookie sessions, authentication and account-level rate limiting.
- `web/worker/domain/`: scheduling, queue state, Razorpay payments, browser push notifications. These modules do not depend on Next.js or Vercel.
- `web/server/`: MongoDB repositories, schema/index definitions, configuration, standalone HTTP and live stream adapter.
- `web/api/dispatch.mjs`: Vercel adapter for the same shared backend.
- `web/tests/`: isolated API contract tests, deployment-adapter tests and security regression tests.
- `mobile/lib/`: Flutter shared Android/iOS client, consuming the same HTTPS API.
- `deploy/`: self-hosting assets and reverse-proxy configuration.

The generated deployment is `web/dist/server/`, including the core/domain modules. Never edit generated output; build from source.

## Security boundaries

- Production rejects caller-supplied legacy identity headers; the legacy fixture flag exists solely in the isolated test bundle.
- Server checks role, clinic membership and entitlement on each protected action; hiding UI is not authorization.
- Session tokens are random, hashed in MongoDB, expiring, and delivered in HttpOnly, Secure, SameSite cookies in production.
- State-changing requests require the configured same-origin value. Razorpay webhooks instead require a verified HMAC and validated provider identifiers.
- JSON request bodies are byte-limited before parsing, and operator/prototype keys are rejected recursively.
- Account, IP, and identity+IP rate limits are persisted in MongoDB.
- Clinic-level transactions and uniqueness constraints serialize token numbers and subscription actions.
- Public token responses expose token status, not the clinic's private waiting-list details.
- Payment activation requires captured provider payment, matching amount/currency/order and live mode; payment verification and refund notifications are checked server-side.
- HTML has CSP with frame-ancestors protection; full referrers are suppressed to reduce disclosure of token/appointment capability URLs.
- Live streams are bounded per process and clinic and reauthorize periodically. Web clients use one-shot snapshots.
- Secrets are stored server-side only; mobile builds include only the public API base URL.

## Local quality gate

From `web/`, run `npm ci` then `npm run check`. This builds the real production bundle, separately builds the test fixture bundle, type-checks and runs regression tests. For disposable replica-set integration tests set `MONGODB_TEST_URI` and use `npm run test:integration`. Never point that variable at a production cluster. Run `npm audit --omit=dev` with registry access and review each advisory; do not use forced dependency upgrades blindly.

## Before a real clinic launch

1. Rotate any MongoDB or payment credentials that have appeared in chat, logs or screenshots; use a minimally privileged service account, valid TLS certificates, restricted network access and provider-side backups.
2. Set production environment variables in Vercel or the server. Do not rotate the encryption key without a planned migration: it protects stored password verifiers and notification identity.
3. Enable provider MFA on GitHub, Vercel and Atlas, protect the main branch, and restrict production deployments. Implement application-level MFA and tested account recovery for Super Admin as a separate release.
4. Establish monitoring, backup restore drills, quota/abuse alerts, vulnerability scanning, retention/deletion policies for patient names, and appropriate privacy notices.
5. Test real MongoDB transaction behavior, mobile Android/iOS builds, payments with authorized test credentials, browser devices, and realistic load before a clinic rollout.
6. Run an independent security review before handling sensitive healthcare data. The system is a queue/appointment tool, not an audited medical-record platform. No software can be guaranteed fully secure.

The modular refactor preserves existing database collections, API paths, QR links, and credentials.

# Production deployment

## Automatic flow

Only pushes to `main` deploy. Pushes to `test-branch` and pull requests targeting
`main` run the same validation without SSH, migrations, or production restart.
GitHub Actions uses Node.js 22 to install locked dependencies, generate the
Prisma client, type-check, build and run tests. A
placeholder localhost database URL is used in CI; CI never receives the VPS
database credentials and does not run production migrations itself.

Branch-specific concurrency groups queue runs rather than cancelling an active
deployment, without blocking test-branch checks behind production. The tested
`scripts/deploy.sh` is passed over SSH as base64 so it can
check the VPS and lock the checkout before fetching, including on the first run
when that checkout does not yet contain this script. The payload contains source
code only, not secrets. `script_stop: true` and Bash strict mode propagate errors.

The VPS script:

1. Requires the deployment user `ramoj745`, never root; checks required tools,
   writable Git/build directories, readable environment files, the service
   working directory and noninteractive restart permission.
2. Locks `.git/hans-deploy.lock` across checkout, build, migrations and restart.
   Rejects a dirty tracked checkout or a branch other than `main`. It never resets
   local changes, repairs ownership automatically or scans/changes uploads.
3. Fetches `origin/main`, verifies the tested SHA belongs to it and fast-forwards
   to that exact SHA. It refuses a newer/different checkout rather than silently
   deploying a commit CI did not test or rolling backwards.
4. Runs `npm ci --include=dev`, Prisma generation and the build as `ramoj745`.
   Compilation succeeds before any migration is attempted. It writes the
   non-secret tested revision to `dist/deployment.json`.
5. Runs the production environment validator against the VPS's effective
   environment. Missing settings, placeholders, unsafe JWT secrets, test Stripe
   keys, sandbox UPS mode, and invalid formats stop deployment before migrations
   or restart. Errors report variable names and fixed guidance, never values.
6. Applies committed migrations with `NODE_ENV=production npx prisma migrate
   deploy`, then checks migration status. A failed/blocked migration stops the
   run before restart. There is no automatic `resolve`, reset, db push or seed.
7. Restarts `hans-api`, checks systemd state, then polls the loopback readiness
   endpoint for at most 90 seconds. The API must return the exact tested revision
   and confirm production mode, and pass a read-only, zero-row check of all
   expected tables and scalar columns. Production app startup also validates its
   own effective configuration before importing routes or starting background jobs.

Any failure marks the job failed. A failed post-restart readiness check does not
silently claim success and does not automatically roll back database changes.
Inspect the service logs and recover deliberately. This remains an in-place
deployment, not an atomic/zero-downtime release or automatic backup system.

## Environment and ownership

VPS secrets remain in its environment files; deployment never provisions or
overwrites them. Prisma CLI and runtime now share `src/config/env.ts` precedence:
`.env.production.local`, `.env.production`, `.env.local`, then `.env`. Exported
variables take priority. Do not point systemd and CLI at different databases.

Set `NODE_ENV=production` in the service environment **before Node starts**, not
just in an environment file that the app loads later. The deploy script's
per-command setting does not change systemd's environment. If needed, run
`sudo systemctl edit hans-api` and add:

```ini
[Service]
Environment=NODE_ENV=production
```

Run `sudo systemctl daemon-reload` afterward. The next successful deployment
will restart the service; it will fail readiness if the service is not actually
running in production mode. Existing `.env.production.local` / `.env.production`
files or exported variables can override `.env`, so review those deliberately.

### Production configuration validation

After building, run the same local-only check used by CD:

```bash
npm run check:env:production
```

Run this on the VPS from `/srv/hans-mobile-api`. It loads the production file
precedence above. Do not copy a developer's `.env` to production to make it pass.
It never starts the app, connects to the database, sends mail, charges a card,
creates a shipment, or prints configuration values.

Required settings:

| Group | Variables and checks |
| --- | --- |
| Core | `NODE_ENV=production`; `DATABASE_URL` must be a PostgreSQL URL with host, database and non-placeholder credentials; `JWT_SECRET` must pass minimum length/basic-strength checks. |
| Public API | `PUBLIC_API_URL` must be the public HTTPS origin, without `/api`, query, or fragment. Invoice checkout links append `/api/payments/checkout-complete` to it. |
| Stripe | `STRIPE_SECRET_KEY` must be `sk_live_...` or `rk_live_...`; `STRIPE_PUBLISHABLE_KEY` must be `pk_live_...`; `STRIPE_WEBHOOK_SECRET` must be `whsec_...`. |
| Email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`; host, port and sender syntax are checked. The current transport uses STARTTLS, not implicit TLS, so port 465 is rejected. |
| UPS | `UPS_ENV=production`, `UPS_CLIENT_ID`, `UPS_CLIENT_SECRET`, `UPS_ACCOUNT_NUMBER`; account number must have six alphanumeric characters. |
| Origin | `UPS_SHIPPER_NAME`, `UPS_SHIPPER_ADDRESS1`, `UPS_SHIPPER_CITY`, `UPS_SHIPPER_STATE`, `UPS_SHIPPER_ZIP`, `UPS_SHIPPER_COUNTRY`, `UPS_SHIPPER_PHONE`; US address/phone formats are checked. |
| Appointments | `ZOOM_MEETING_LINK` must be an HTTPS URL without embedded credentials. |

Optional settings:

- `PORT` defaults to 5656; when set it must be an integer from 1 to 65535.
- `UPS_SHIPPER_ADDRESS2` may be empty; `UPS_DEFAULT_PACKAGE_WEIGHT_LBS` defaults
  to 1 and must be a positive finite number when supplied.
- `EXPO_ACCESS_TOKEN` is optional in code; configure it if Expo push security
  requires authenticated requests for this project.
- The seven `STRIPE_PRICE_*` training/observer overrides are optional because
  code fallbacks exist. Supplied overrides must be Price IDs, not Product IDs.
- `PRODUCT_CATALOG_FILE` is an optional seed override; selecting the known test
  catalog is rejected in production. Deployment does not seed automatically.

This is configuration validation, not provider credential verification. Prefixes
cannot prove that Stripe keys belong to the same account, that Price IDs are
live, or that a webhook signing secret belongs to the deployed endpoint. SMTP
authentication/delivery, Expo credentials, UPS account access, real address
validity and carrier availability still require their normal external smoke
checks. A restricted Stripe key must also have every permission the app needs.
The existing database readiness probe remains responsible for schema access.

Tests use synthetic settings and temporary files to check required/optional
variables, production file precedence, exported overrides, redacted failures,
and deployment ordering. A source contract test requires every newly referenced
runtime environment variable to be classified as required or optional and
given an appropriate validation policy. CI tests the validator without receiving
production secrets; CD validates the real configuration on the VPS.

### Generate a JWT secret

On the VPS:

```bash
openssl rand -hex 32
```

This generates 32 random bytes encoded as 64 hex characters. Set the generated
value as `JWT_SECRET` in the VPS's secret configuration; never put it in Git or
CI logs. Do not automatically replace an existing secret on each deployment.
Changing it invalidates existing sign-in and password-reset tokens, and a
restart is needed to use the new value. The validator rejects short secrets,
obvious placeholders and trivially repeated characters, but minimum checks do
not establish entropy; generate the secret randomly.

Run Git/npm/Prisma as `ramoj745`, without sudo. Use sudo only for administrative
ownership repairs and service management. The configured sudo permission must
allow a noninteractive `systemctl restart hans-api`. Never use `chmod 777`, blanket
ownership changes covering uploads, or forced Git resets to get a green deploy.

Permission errors name the offending path; repair its intended ownership on the
VPS once, then retry. Existing uploads and environment-file permissions remain
under the operator's control.

## Health endpoints

`GET /api/health` keeps its original `200 {"status":"API is up!"}` liveness
response. It does not prove database readiness.

`GET /api/health/ready` returns
`200 {"status":"ready","revision":"<sha>","production":true}` or
`503 {"status":"not_ready","revision":"<sha>","production":true}`. The production
flag is false for a non-production process. Development builds without a
deployment marker return a null revision; production deployment requires an
exact SHA match. The revision is captured at process startup, not re-read while
an older process is still running. This public endpoint returns no records,
credentials, connection strings or internal database errors. Schema probes use
a bounded read-only transaction and LIMIT 0; probes are cached/shared for five
seconds to limit database load.

The readiness metadata assumes the current unmapped `public` table/column
names. A CI contract test requires an update to this check if Prisma database
name/schema mappings are introduced.

## Migration failure recovery

Take a database backup before applying or recovering migrations. Automatic
migration deployment does not mean automatic failure recovery. For `P3009`,
inspect `_prisma_migrations.logs` and the actual schema. Complete or reverse only
the necessary steps, then reconcile that one migration using Prisma's documented
production recovery process. Never blindly mark a failed migration applied.

After recovery, run production migration deployment/status and verify the app.
Do not use `migrate dev`, `migrate reset`, or `db push` on the production database.

## Local verification

```bash
npm run build
npm test
```

The shell tests use disposable folders and mocked Git/npm/Prisma/systemd commands
to exercise permission, checkout, migration, restart and readiness failures.
HTTP/schema readiness tests use injected probes and localhost servers. They do
not start the app's background jobs, send mail, or charge Stripe.

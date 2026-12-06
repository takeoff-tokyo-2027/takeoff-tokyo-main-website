# Takeoff Tokyo website and ticketing

React/Vite frontend using `@takeoff-tokyo/ui`, a Cloudflare Worker with static assets, ticketing APIs and automatic Brevo email delivery, Supabase Postgres/Auth, and Stripe Checkout. Startup and Investor are the initial public ticket types. Staff can add public types and issue private Crew tickets in the staff app. Sales default to **disabled**.

The shared footer links to the public Terms & Conditions (`/terms-conditions`), Privacy Policy (`/privacy-policy`), and Commercial Disclosure (`/scta`) pages. `/terms-and-conditions` and `/commercial-disclosure` also open the corresponding documents. These React pages use the Worker's existing SPA asset fallback for direct visits and refreshes and do not require sign-in. Their supplied content is maintained in `src/pages/LegalPage.tsx`.

Google Analytics uses measurement ID `G-Y1MHMNDZHN` through `src/analytics.ts`, enabled on the public homepage and legal pages in production builds on `takeoff-tokyo.com` and `www.takeoff-tokyo.com`. Links from the homepage into the account area load a new document so private navigation stays outside analytics. In the GA4 web stream, enable Enhanced measurement → Page views → Page changes based on browser history events to measure React navigation. The app uses Google's automatic pageviews; it does not send additional manual pageviews. See [Google's SPA measurement guide](https://developers.google.com/analytics/devguides/collection/ga4/single-page-applications).

The homepage's Who's Joining section is maintained in `src/components/WhosJoiningSection.tsx`. Edit the `startups` and `investors` lists there (`name`, `fullName`, `url`, `src`), with logo files in `public/images/logos/startups/` and `public/images/logos/investors/`. The section renders a tile for each list entry.

## API contracts

The public Worker serves [its OpenAPI 3.1 document](public/openapi.json) at `/openapi.json`. It covers sponsor invoice reads, view recording and checkout. The public response schema in `contracts/http.js` selects the invoice fields a visitor can see. The Worker and sponsor page use these schemas for validation and TypeScript types. After changing a schema or operation, run `npm run openapi:generate`. The test suite checks that the committed document is current.

The [staff app](https://github.com/takeoff-tokyo-2027/takeoff-tokyo-admin#api-contracts) manages discounts and invoices in the same Supabase schema. Its sponsor links open this website’s `/thanks-<slug>` page. The staff scanner sends credentials from the website’s `GET /api/tickets/:id/qr` endpoint to `POST /api/checkins` on the staff Worker. Configure the same `QR_SIGNING_SECRET` on both Workers within each environment. Staff resends queue registration emails and call the private `TicketEmail.wake(environment)` entry point. Email links use the public website’s origin.

### Pricing service deployment

The staff Worker calls the private `TicketPricing` entry point for price publication and ticket type edits. A rename of a priced type publishes a replacement price. Use a website Stripe key with **Products write** and **Prices write** in the matching Stripe account. Update any existing read-only restricted key in Stripe. Local and production expose the entry point on the website Worker. For staging, deploy the website repo’s private service with `npx wrangler deploy --config workers/wrangler.pricing-staging.toml`. Set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `STRIPE_SECRET_KEY` on that service using the same staging Supabase project and Stripe sandbox as the dev Preview. Deploy the provider before its staff binding.

## Code quality

Run `bun run lint` for ESLint checks and `bun run format:check` to check Prettier formatting. Use `bun run lint:fix` for automatic lint fixes and `bun run format` to format the code. The commands also work through `npm run`.

After each branch push, the Code quality GitHub Actions workflow runs Prettier. When files change, the Actions bot adds a formatting commit to the same branch. Run `git pull --ff-only` to pick up that commit before starting your next change. Branch rules must allow the bot to push for this step to succeed.

The workflow checks the resulting commit on branch pushes and the proposed merge on pull requests. It runs lint, formatting checks, the production build, backend tests, a Worker runtime check, and browser tests. Generated files, local configuration and assets are excluded from formatting.

To receive pass and fail emails for your workflow runs, enable **Email** under **System → Actions** in your GitHub notification settings and clear **Only notify for failed workflows**. [GitHub Actions notification settings](https://docs.github.com/en/subscriptions-and-notifications/how-tos/managing-github-actions-notifications)

## Test data

Use clearly fictional company names for all automated and manual testing, fixtures, mocks, seed data, demos, screenshots, and test records in every environment, including production. Never use actual company, sponsor, customer, startup, investor, or organization names as test identities. Use dummy names such as `Example Company`, `Demo Sponsor`, or `Test Investor`, with matching dummy slugs and reserved example domains for contact details. This is a standing project rule; see `AGENTS.md`.

## CSS styling

The app loads `@takeoff-tokyo/ui/css`, then `src/styles/tokens.css`, global typography/layout rules, and component styles. Reuse the library's `--takeoff-*` colors, fonts, borders, and radii. Site typography and layout conventions live in `tokens.css` as `--site-*` variables. Spacing uses a 4px scale in rem (for example, `--site-space-4` is 1rem).

The Vite `uiFonts` plugin replaces the library's embedded TTF URLs with compressed WOFF2 files in `assets/fonts`. Its manifest verifies the original font hashes; the library's families, weights, and theme rules stay intact. After a UI package update that changes fonts, run `python3 scripts/prepare-ui-fonts.py` with `fonttools[woff]` available and commit the regenerated fonts and manifest. Python is not required for normal builds. The panel logo imports the same library SVG as a separate image asset rather than including its data URL in the application JavaScript.

Body and UI text use `--site-font-size-body: 1rem` (16px at the default root). Public section headings use `--site-font-size-section-title: 2rem` (32px). Keep these shared sizes in `tokens.css`; use weight, font family, spacing, and color for other distinctions. The root remains `100%` so user font preferences and browser text resizing still apply.

`typography.css` applies the shared size to native headings and the UI library's components. Standard text uses a 1.5 line height; long-form copy uses 1.65. Keep TT Lakes Neue for display headings and Lato for body/UI text.

Public section headings use `className="section-title"` for the same font, weight, line height, alignment, capitalization, and bottom spacing. Keep these rules in `typography.css`; public component styles inherit the shared font size rather than repeating it.

Apply `.site-container` once at each outer page or section boundary. It centers content and applies the same responsive 16–32px gutter. Select a narrower or wider container by setting `--site-container-width: var(--site-width-...)` on that element. Nested grids, cards, and forms use the existing gutter rather than adding another container.

| `--site-width-*` | Maximum outer width | Use                                              |
| ---------------- | ------------------- | ------------------------------------------------ |
| `auth`           | 32rem / 512px       | Sign-in and compact forms                        |
| `form`           | 45rem / 720px       | Attendee forms, dialogs, newsletter section      |
| `reading`        | 52rem / 832px       | Legal documents, ticket offers, hero copy region |
| `page`           | 75rem / 1200px      | Public sections, footer, account pages           |

Use `--site-measure-copy` (65ch) for prose, `--site-section-spacing` (48–80px) for public section padding, `--site-heading-gap` for heading separation, `--site-grid-gap` for content grids, and `--site-card-padding` for cards. The hero media remains full width. Breakpoints are **480, 640, 768, 1024, and 1200px**; use range syntax such as `(width < 768px)` and `(width >= 768px)` so fractional viewport widths have no gaps. Small forms compact at 480px, ticket offers stack below 640px, general two-column content stacks below 768px, and account navigation scrolls horizontally below 1024px.

Use CSS classes for component styling, including hover states and responsive rules. Component-specific geometry (grid columns, aspect ratios, video sizing), structural values (`0`, `100%`, visually hidden dimensions), and media-query breakpoints stay in their stylesheets; native CSS variables cannot be used as media-query conditions. Keep responsive component variables such as `--hero-spacing` and `--dialog-pad` local and derive them from shared tokens.

Run `npm run check:styles` to check all source stylesheets for undefined variables, literal colors, typography/spacing values that bypass tokens, undocumented font roles, arbitrary maximum widths/breakpoints, and source components for inline styles, embedded style tags, and direct style assignments. The check also runs with `npm test`, `npm run build`, `npm run build:staging`, and `npm run build:cloudflare`.

Email HTML in `workers/email-template.js` and `../takeoff-tokyo-supabase/supabase/templates/email-otp.html` retains inline literal styles for email-client compatibility; those templates do not load the app's CSS variables. Generated builds, dependency CSS, and SVG artwork are outside the site-style policy.

## Local setup

For both apps in one terminal, see [Local testing with tmux](#local-testing). To start them individually, use the steps below.

1. Install dependencies with `bun install --frozen-lockfile` using Bun **1.4.2**, pinned in `package.json`. The `npm run` scripts use Node.js. CI uses Node.js 24.
2. Check out the canonical schema repository at `../takeoff-tokyo-supabase` or set `SCHEMA_REPO_DIR` to its location. Run `npm run local:start` and `npm run local:prepare` with Docker running. These commands apply the local migrations and generate `.env.local-testing.local` with local Supabase credentials and a QR signing secret.
3. Run `npm run dev` and open http://127.0.0.1:8788.
4. For payment tests, set a sandbox `STRIPE_SECRET_KEY` in `.env` before `local:prepare`, or set it in `.env.local-testing.local`. Run `npm run local:stripe` in a separate terminal and restart `npm run dev` after the CLI saves its webhook signing secret. Keep both processes running. Never expose service, Stripe, Brevo, or signing secrets as `VITE_*` variables.
5. Keep the public Worker running. In a second terminal, open the sibling `takeoff-tokyo-admin` checkout and follow its [local setup guide](https://github.com/takeoff-tokyo-2027/takeoff-tokyo-admin#local-setup) to install dependencies and configure the staff app against the same local Supabase. In that checkout, run `npm run dev`. Sign in as `admin@example.com` at http://127.0.0.1:8789/ticket-types using the code from the local inbox to set prices and open sales.

Price changes create immutable versions. Renaming a priced type publishes a same-amount price with a Stripe Product carrying the new name. For ticket types renamed before this release, saving the current price again publishes the current catalog name to Stripe. Old prices remain usable by existing checkout sessions and order items retain their captured amounts. Purchased ticket types cannot be deleted, including successful 100% discounts; pause public purchase instead. Unused types can be deleted and restored. A payment from a checkout opened before deletion still fulfills, permanently protecting that type. Codes are permanent identifiers and cannot be reused for another type.

Currency amounts in questionnaire APIs are integer minor units (USD 12.34 = 1234; JPY 1234 = 1234). Supported questionnaire currencies: JPY, USD, EUR, GBP.

## Staff application

Staff sign in at **https://a.takeoff-tokyo.com/**. The sibling `takeoff-tokyo-admin` repository owns staff sign-in, registrations, Crew, ticket pricing, discounts, sponsor invoice management and check-in. The website returns HTTP 404 for the former `/admin` pages, `/api/admin` endpoints and `/api/checkins`.

## API

All API responses are JSON with `Cache-Control: no-store`. Errors include an `error` message and may include a machine-readable `code`. The catalog, checkout creation, discount preview, guarded OTP request, and public sponsor routes are available without sign-in. All account and ticket-management routes require `Authorization: Bearer <Supabase access token>`. Browser mutations with an `Origin` header must match `SITE_URL`. Staging also accepts same-origin requests from the configured project's legacy `dev` and hexadecimal Pages preview hosts. The Stripe webhook uses signature verification. RLS is enabled and direct browser table/RPC access is revoked. Service-only transactions enforce ownership and staff roles.

| Endpoint                            | Behavior                                                                                                                                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/ticket-types`             | Public prices, sales flag, sector and currency options; never Crew.                                                                                                                                                                         |
| `POST /api/auth/request-code`       | `{email,purpose?,transferToken?}`. Purpose defaults to `tickets` and also accepts `orders` and `transfer`. A transfer requires a matching valid token.                                                                                      |
| `GET /api/me`                       | Verified email, ticket and order access flags, pending transfer flag, and buyer's order summaries.                                                                                                                                          |
| `POST /api/create-checkout`         | Public `{name, email, qty:{<public-ticket-code>:quantity}, requestKey:<UUID>, discountCode?}`; returns `{orderId,url}`. Max 100 total tickets, price selected server-side. Reusing a request key requires identical input, including email. |
| `GET /api/orders/:id`               | Buyer-only order/items and ticket status; transferred attendees' PII and QR codes are omitted.                                                                                                                                              |
| `GET /api/me/tickets`               | Current holder's tickets, attendee/questionnaire data, pending transfer.                                                                                                                                                                    |
| `PATCH /api/tickets/:id/attendee`   | `{name,company?,role?,profile:{...}}`; email always comes from verified sign-in. Optional typed fields follow the SQL profile column names; investor `sectors` is an array of sector codes.                                                 |
| `GET /api/tickets/:id/qr`           | Holder-only opaque signed `{credential}`; requires a completed basic attendee profile. Rendered locally as a QR image.                                                                                                                      |
| `POST /api/tickets/:id/transfers`   | `{email}`; queues an invitation, valid for 72 hours or until event start.                                                                                                                                                                   |
| `DELETE /api/transfers/:id`         | Sender cancels a pending transfer.                                                                                                                                                                                                          |
| `POST /api/transfers/:token/accept` | Recipient's verified email must match invitation. Atomically changes holder, revokes the old QR and clears old profile answers.                                                                                                             |
| `POST /api/stripe-webhook`          | Signed Checkout Session events. Never accepts browser proof of payment.                                                                                                                                                                     |

The buyer initially controls every purchased admission; each QR requires explicit attendee details. Bulk buyers can transfer unused admissions without completing those details. Recipients accept after email sign-in, then provide their own profile and questionnaire. Their ticket does not grant access to the original order. Forwarding an existing QR is not a transfer: accepting a transfer revokes the prior credential. The new holder may transfer onward before first admission. The buyer cannot reclaim an accepted transfer.

## Deployment and email delivery

- Apply the pending canonical migrations in `../takeoff-tokyo-supabase/supabase/migrations/` to the hosted production database in filename order. They require the Supabase `auth.users`, `anon`, `authenticated`, and `service_role` objects. In that repository, run `npm run db:sponsors:sql -- /tmp/website.sql`, review the generated SQL, and apply it next. For hosted staging, use the [staging bundle](#hosted-staging-schema).
- Apply the canonical order payment status migration before the website sponsor payment status migration. Together they convert historical `refunded` orders, sponsor invoices, and checkout attempts to `needs_review` while preserving payment references, timestamps, and admission state.
- Deploy the website as a **Cloudflare Worker**. Root `wrangler.toml` defines `workers/entry.js` as the entry point and `dist` as the static asset directory. Build first, then run `npx wrangler deploy` for production. Workers Builds settings are below. The Worker reuses the API in `functions/api/[[path]].js`. API requests always reach the Worker, including browser navigation. It returns 404 for retired staff paths and serves account deep links through the SPA fallback. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as build variables. Use a restricted Stripe API key with access to create and retrieve Checkout Sessions, create and update Products, create Prices, and create Coupons for discounts. Set `SITE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `QR_SIGNING_SECRET` as website Worker runtime secrets. Keep the QR signing secret stable; changing it invalidates issued QR codes.
- **Build settings are separate from runtime settings.** `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` belong under Settings → Builds → Variables and Secrets. Backend credentials belong under Settings → Variables and Secrets for the selected runtime environment. A key added only under Builds is unavailable to API requests. The deployed website, email and staging pricing configs use `keep_vars = true` so subsequent deployments preserve dashboard-managed runtime variables; secrets are also preserved. If `/api/ticket-types` reports "Ticketing service is not configured", check that `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` exist in the deployed runtime, not just in Builds.
- Set `BREVO_API_KEY` and `BREVO_SENDER_EMAIL` as runtime secrets on the **website Worker**, alongside its existing site/Supabase settings. Successful payments and transfer creation or acceptance trigger background delivery on the website. Staff registration resends wake the bound email service after the database queues the job. The website Worker's committed cron runs every minute to recover already-pending messages and retry failures. Deploying the website includes this email processing; a separate production email Worker is optional. If one already exists, shared database leases prevent simultaneous workers from claiming the same job. Supabase Auth SMTP remains separate and uses a Brevo SMTP key; application ticket messages use the Brevo API key. Local messages continue to use the local inbox.
- Subscribe exclusively to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired` at the production webhook URL. Payment methods are selected dynamically from your Stripe dashboard configuration, including delayed methods when enabled. Stripe webhook fulfillment verifies server-retrieved payment totals, is transactional, and is safe to retry concurrently. Configure live prices separately from test prices before enabling sales.
- Configure the Supabase production Site URL, production SMTP, and Brevo verified sender before launch. Enable email OTP sign-in with six-digit codes and a ten-minute expiry. Use the [HTML email template](#html-email-templates). Test both a new account and an existing account. Requesting a code alone must not authenticate, and incorrect, expired, or reused codes must fail. Successful verification must preserve the current ticket selection or pending transfer invitation.
- Outbox jobs have a five-minute lease, exponential retry delay, and eight attempts. Check `email_outbox where status='failed'` and Cloudflare Worker logs. After fixing configuration, requeue failed messages by resetting `status='pending', attempts=0, available_at=now()`. Delivery is at least once: a crash after Brevo accepts an email but before marking it sent can produce a duplicate email, never duplicate tickets. Transfer secrets are removed from successful jobs.
- Verify Stripe price tax behavior and pricing before enabling live sales. The app leaves Stripe Tax unconfigured.

## Verification

With dependencies installed in both sibling app checkouts, run `npm --prefix ../takeoff-tokyo-admin run test:cross-app` for QR, pricing and discount code compatibility. The staff repo also owns the [local sponsor invoice smoke test](https://github.com/takeoff-tokyo-2027/takeoff-tokyo-admin#cross-app-smoke-test) against both running Workers.

- Run `npm test` for the website API and email tests. The schema repository runs the PostgreSQL suites.
- Run `npm run build` with both public Supabase build settings.
- After building, `npm run check:worker` checks Wrangler's deployment bundle for the website Worker and its assets. `npm run email:check` checks the optional standalone email Worker's bundle. Both are dry runs. `check:functions` is an alias for `check:worker`.
- After building, `npm run test:worker` runs the real Worker/assets router locally with dummy credentials, checking SPA deep links, API navigation, authentication, and environment/origin guards. It does not use a hosted database.
- Before launch, use a Stripe sandbox and two distinct verified emails to purchase multiple ticket types, transfer one admission, confirm the old QR is rejected, and test the staff scanner against test-event days in an isolated Supabase project. Also verify canceled checkout, delayed webhook/confirmation, failed email delivery, staff revocation, and mobile camera permissions.

## Discount codes

Checkout previews and revalidates the discount on the server. A positive ticket order total must be at least ¥50. Fully discounted orders can total ¥0. Savings are computed on the combined eligible ticket subtotal and rounded once to the nearest whole yen (half up). Ineligible tickets remain at full price. Each ticket type must have a distinct Stripe Product. The API creates an order-specific, product-restricted Stripe coupon for the exact calculated saving. The restricted Stripe API key therefore also needs **Coupons write** and **Prices write** permissions for catalog publishing. Keep additional dashboard discounts disabled for these sessions. A 100% discount can fulfill through the signed `checkout.session.completed` event when the retrieved session reports `payment_status: no_payment_required`.

New codes have a staff-defined maximum use count. Earlier unlimited codes keep their terms. Each successful order consumes one use of its discount code, regardless of quantity. Pending checkouts reserve one use. An unlinked order stops reserving a use after 30 minutes. The server checks remaining uses at quote and checkout time. A checkout that already captured a discount keeps its terms after staff edit or disable the code. Staff manage limits and see usage in the [staff discount guide](https://github.com/takeoff-tokyo-2027/takeoff-tokyo-admin#discount-codes).

Both endpoints accept guest requests.

| Endpoint                    | Behavior                                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------------------------- |
| `POST /api/discounts/quote` | Send `{discountCode, qty:{<public-ticket-code>:quantity}}` for the validated subtotal, savings and total. |
| `POST /api/create-checkout` | Include the optional `discountCode` in the buyer’s selection. Changing it requires a new request key.     |

## Account pages

The home page presents ticket cards below About. For a positive catalog price, the card shows that price as 50% off a displayed reference price of twice the catalog amount. Checkout uses the catalog amount before any eligible discount code. Register scrolls to Tickets; each card opens the shared purchase modal. Prices and purchase availability come from the public catalog, including any additional public ticket types. Closed sales, paused types, and catalog failures disable card purchase actions. `/account/tickets` and `/account/orders` provide dedicated management pages, with refreshable detail routes and OTP sign-in. `/account/transfer` accepts incoming invitations; existing `?tickets=1`, `?order=...`, and transfer-fragment email links remain supported. The dashboard has no Buy tickets button; registration is available from the home page.

The purchase modal first collects ticket quantities with a live total, then the buyer's name, email and optional discount code before secure payment. Edit tickets returns to selection without losing buyer details. Purchasing requires no OTP or existing account. Successful Checkout returns to `/account/tickets?order=...`, where email OTP is required to access tickets. Verified account reads associate unclaimed purchases with the Auth email; they never trust a submitted email for account access. Webhooks still confirm payment and issue tickets, including before the buyer signs in. Delayed confirmation refreshes account capabilities as well as tickets after sign-in, including an existing holder’s first purchase. Order data remains restricted to its original buyer. Canceled payment returns to the purchase modal with the saved selection and buyer details, without OTP. Failed, expired, or aged unlinked attempts return HTTP 409 with `code: checkout_restart_required`, exposing **Restart payment**. Completed purchases return `checkout_already_completed`, exposing **View purchases** and an explicit **Buy again** action. Recovery uses a fresh request key only after the user chooses it and keeps the form values. Pending attempts and transient errors retain their original key across retries and reloads. Checkout responses save their order ID with the request; payment confirmation clears storage only when the confirmed request key or order identity matches, preserving unrelated pending purchases.

A valid sign-in request receives the same acknowledgement for every address. Only eligible addresses receive a code, subject to provider throttling. My tickets requests an OTP only when the database confirms a current, nonrevoked ticket for that email, including unclaimed admissions from completed purchases. Unknown emails and pending purchases receive no code. The server rechecks account access for existing sessions. Valid transfer invitations have a separate token-bound sign-in check, and staff use the separate staff app. Original buyers retain access to Orders for completed purchases, including receipts after a ticket transfer. Recipients cannot see the Orders tab or open another buyer's order; recipients who make separate purchases see only their own order history.

Browser verification: install Chromium with `bunx playwright install chromium`, then run `npm run test:browser`. Playwright builds the site with public test settings into `.local-testing/browser-dist` and serves that build on port 4173; keep that port available. Tests use mocked APIs and a synthetic local session, never live Supabase/Stripe credentials. They cover direct page refreshes, second-day QR access, mobile layouts, enlarged text, and motion preferences. CI runs the full browser suite, backend suite, and the Worker runtime check alongside lint, formatting, and the build. The schema repository tests database authorization and staff registration search.

## Three environments: local, dev Preview, main Production

| Environment    | Website                                                | Database                                                | Auth / email                                                                            |
| -------------- | ------------------------------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Local          | `http://127.0.0.1:8788`                                | Local Docker Supabase, `public`                         | Separate local Auth users; OTP and ticket messages captured at `http://127.0.0.1:54324` |
| Hosted staging | `dev` branch, Cloudflare Worker Preview                | Existing hosted project, `staging` / `staging_private`  | Shared hosted Auth; separate staging staff roles and allowlisted ticket emails          |
| Production     | `main` branch, Cloudflare Worker production deployment | Existing hosted project, `public` / `ticketing_private` | Production Auth and email settings                                                      |

The staff app connects its local, staging and production Workers to the corresponding database above. The Free-plan workaround separates staging **tables, RPC implementations, orders, roles, discounts, QR signing and payment events**. Hosted Auth users, Auth email configuration, database extensions, service-role credentials, and project quotas are shared. Staging is logical isolation within one project, not a separate security boundary against someone holding that project's service key. Production data is not copied into staging. Only local testing is a completely independent Supabase stack.

### Local testing

Check out `takeoff-tokyo-main-website`, `takeoff-tokyo-admin`, and `takeoff-tokyo-supabase` side by side. Run `bun install --frozen-lockfile` in each app repo. For other checkout locations, set `ADMIN_REPO_DIR` and `SCHEMA_REPO_DIR`. With Docker running and tmux installed, run this from the website checkout for local testing without payment forwarding.

```sh
npm run local:tmux -- --without-stripe
```

The launcher starts local Supabase, applies migrations, prepares credentials, and opens the public Worker (http://127.0.0.1:8788), staff Worker (http://127.0.0.1:8789), ticket email worker, and shell in separate panes of the same session. Sign in to the staff app as `admin@example.com` using the OTP from Mailpit at http://127.0.0.1:54324. The local staff Worker grants that account admin access after verification. Both apps use the same local database and QR signing secret. Staff build output and credentials go in the staff checkout’s ignored `.local-testing/tmux/` directory.

For payment tests, install the Stripe CLI, configure a sandbox key as described in [Local setup](#local-setup), and start the session with `npm run local:tmux`. This adds a Stripe webhook forwarding pane and configures its signing secret before the public Worker starts.

Running the same command again reattaches to the existing session without restarting services. To change the Stripe option or pick up the new staff pane in an older session, stop the existing session and run the launcher again. From inside tmux it switches sessions. Use `npm run local:tmux -- --detach` to start without attaching, or `--session NAME` to choose a session name. Detach with `Ctrl+b`, then `d`; the services keep running. `tmux kill-session -t takeoff-tokyo` stops the pane processes; run `npm run local:stop` separately to stop the Supabase containers. Failed processes remain visible in their panes so their errors can be inspected.

For manual startup, follow [Local setup](#local-setup). The Supabase CLI is pinned in `package.json`.

`local:prepare` gets keys from **local** CLI status and writes ignored `.env.local-testing.local`. `dev:local` builds into a separate `.local-testing` directory and runs the same website Worker entry point under `wrangler dev --local`, using a generated config and validated local `.dev.vars`. It disables Wrangler's automatic `.env` fallback. It polls the local email outbox every five seconds. Workspace sandbox `.env` is never overwritten. Inspect database records in Studio at `http://127.0.0.1:54323`. Read app sign-in codes from Mailpit at `http://127.0.0.1:54324`. With manual staff setup, run `npm --prefix ../takeoff-tokyo-admin run local:user -- staff@example.test checkin` from the website checkout to create a scanner account. With tmux, run `node ../../scripts/local-user.mjs staff@example.test checkin` from the staff checkout’s `.local-testing/tmux/` directory.

`dev:local` and `dev:functions` are aliases for `dev`. Stop the website with Ctrl+C and the Supabase stack with `npm run local:stop`. Local volumes persist.

### Hosted staging schema

In the schema repository run:

```sh
node scripts/render-staging.mjs /tmp/takeoff-staging.sql
npm run db:sponsors:sql -- --staging /tmp/takeoff-staging-additions.sql
```

Review and apply those two bundles in order to the existing project using the Supabase SQL editor. The first applies the canonical migrations to `staging` and `staging_private`, with a separate migration ledger; rerunning it applies only new versions. It does not update production tables or copy their data. **Do not apply the original public-schema migrations as your staging setup.**

Add **only `staging`** to the project's Data API exposed schemas (keep `public` for production); never expose `staging_private`. Service-role-only grants and RLS remain in force—do not copy generic example grants that give anonymous users table access. Assign staging admins in `staging.event_staff`, independently of production admins. Auth users are shared, so use dedicated staging emails; do not delete hosted Auth users as a staging cleanup operation.

### Cloudflare Git branch configuration

Connect the repository to the **website Worker** in Workers & Pages → Settings → Builds. Use [Worker Previews](https://developers.cloudflare.com/workers/previews/get-started/) for staging.

[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/#package-manager-versions) reads the Bun version pinned in `package.json`. If you use a `BUN_VERSION` build override, match the pinned version.

1. Production branch: **`main`**.
2. Use **`dev`** as the staging branch. Cloudflare's preview-build toggle can schedule builds for other non-production branches too. The build script accepts only `main` and `dev`, so those other builds stop before deployment. See [Cloudflare's branch controls](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/).
3. Build command: **`npm run build:cloudflare`**. Production deploy command: **`npx wrangler deploy`**. Preview command: **`npx wrangler preview --name dev`**. Use repository root `/`; assets come from `dist` in Wrangler config, with no Pages output-directory setting. Existing Workers may need the one-time Worker Previews setup in Builds settings; do not use `wrangler versions upload` for this staging configuration.
4. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as **build** variables. Workers Builds injects `WORKERS_CI_BRANCH`; the script derives `VITE_APP_ENV` (`main` → production, `dev` → staging) and rejects other branches. Build variables are separate from runtime secrets.
5. Set backend secrets separately under **Production** and **Previews Base** in Worker settings, including `BREVO_API_KEY` and `BREVO_SENDER_EMAIL` for automatic ticket emails. Root `wrangler.toml` fixes Production to `APP_ENV=production` / `SUPABASE_DB_SCHEMA=public` and `previews.vars` to `APP_ENV=staging` / `SUPABASE_DB_SCHEMA=staging`. Previews do not inherit production secrets. Use `.env.production.example` and `.env.staging.example` as the credential lists.
6. Preview needs the shared Supabase URL/service key, a **sandbox Stripe key**, a webhook signing secret registered for the **Preview** endpoint, and an independent QR signing secret. Do not reuse the production QR secret or live Stripe keys. CLI equivalents are `npx wrangler secret put KEY` for production and `npx wrangler preview base-config secret put KEY` for new Previews. Changing Base secrets affects new Previews only; update the existing dev Preview using `npx wrangler preview secret put KEY --name dev` as well.
7. Root `wrangler.toml` sets the non-secret preview runtime `SITE_URL` to `https://dev-takeoff-tokyo-main-website.ankhasgreens.workers.dev`. Redeploy the **dev Preview** to apply it. If `SITE_URL` was previously stored as a secret, remove that obsolete secret from **dev Preview** and **Previews Base** before deploying the configured variable. Configure Stripe's sandbox webhook destination as `https://dev-takeoff-tokyo-main-website.ankhasgreens.workers.dev/api/stripe-webhook` and copy its signing secret to staging's `STRIPE_WEBHOOK_SECRET`. Use a `STRIPE_SECRET_KEY` from the same sandbox. The staging email Worker, account emails, and Checkout redirects use this site origin. Set production's runtime `SITE_URL` to `https://takeoff-tokyo.com`. Production redirects HTTP and www page visits to this origin before rendering the login form.

If browser POST requests (including `/api/auth/request-code`) fail while `GET /api/ticket-types` works, check the selected Preview's **runtime** `SITE_URL`. The origin check runs before sign-in or database access and requires an absolute HTTP(S) URL. Missing or malformed values return HTTP 503 and log the setting name. A Builds variable or an edit to `.env.staging.local` affects builds only. Redeploy the dev Preview with the `SITE_URL` configured in `wrangler.toml`.

`npm run staging:prepare` creates an ignored `.env.staging.local` from the workspace `.env`. It refuses to overwrite an existing staging file or copy a live Stripe key. `npm run build:staging` validates the local configuration and writes the staging frontend to `dist-staging`. Cloudflare Git builds use `build:cloudflare` and the dashboard's build variables. Set the webhook signing secret and email allowlist on the hosted Preview runtime.

Set a comma-separated `STAGING_EMAIL_ALLOWLIST` on the dev Preview, alongside its Supabase/Brevo runtime secrets. The Preview drains due email jobs after confirmed payments and transfer actions. Staff resends wake the standalone staging email Worker. Before deploying the staging staff Worker, deploy its `TICKET_EMAIL` provider from this checkout with `npx wrangler deploy --config workers/wrangler.toml --env staging`. Configure that service with the staging Supabase credentials, Brevo sender and API key, recipient allowlist, and public Preview `SITE_URL`. Its minute schedule resumes delivery after provider backoff or an interrupted Preview request. It reads only staging outbox jobs. Emails to other recipients fail without sending. Auth OTP messages use the shared Supabase Auth configuration and are not governed by that ticket-email allowlist. Production Worker secrets are not inherited by staging.

Payment sessions carry their environment in Stripe metadata. The webhook acknowledges and ignores sessions from other environments and live-mode events sent to non-production. The frontend sends its environment on API calls. Mismatched builds and runtime settings fail before database access. Separate browser session storage prevents automatic account-panel session reuse across environments.

### Stripe sandbox baseline

Copy `.env.example` to `.env` in the website checkout for the **sandbox baseline**. Local testing and hosted staging can share a Stripe sandbox key. Their Supabase tables remain separate, and payment metadata lets each environment filter the events it handles. `local:prepare` takes only the Stripe sandbox key from `.env` and obtains Supabase credentials from the local stack.

The generated `.env.staging.local` uses that same sandbox key. Configure it as the website Worker's **Previews Base** Stripe secret for `dev`. Use `.env.production.example` and independently supplied live keys for Cloudflare **Production** on `main`. Live keys are rejected by local/staging, and explicit production rejects sandbox keys.

A webhook signing secret belongs to its receiving endpoint or Stripe CLI listener. Keep the local listener's secret in `.env.local-testing.local` and the sandbox Preview endpoint's secret in `.env.staging.local`/Preview secrets. An existing workspace webhook secret should be assigned only after confirming which endpoint it belongs to. These scripts do not guess or duplicate it between endpoints.

### Sponsor invoices

Public sponsor links use `/thanks-<slug>`. Apply both migration phases from the schema repository before running either app.

Stripe’s definitive amount-too-small rejection releases the reservation immediately. An open Checkout locks invoice edits and deletion for up to 31 minutes. Retries from the same payer email resume that attempt. Checkout prices and package details are captured server-side. Before replacing a linked checkout after its local timer ends, the server checks that Stripe reports it expired and unpaid. An asynchronous payment keeps the invoice locked against new checkouts, edits, and deletion until its outcome is known. A Stripe return URL never marks an invoice paid. Signed webhooks check session identity, amount, currency, and environment before updating status and queuing one email per successful attempt. An invoice marked paid gets a sponsorship confirmation. A payment that needs review gets a receipt.
Delayed payments against an edited or deleted invoice and additional payments require admin review.

For local verification, use the existing `local:stripe` listener and local inbox; for staging, use the stable dev Preview origin and an allowlisted receipt email. Complete a sandbox payment, check that the invoice becomes paid, and verify the branded email. Register the same four Checkout Session events as ticket purchases. Checkout explicitly overrides its header business name to Takeoff Tokyo 2027 using [Stripe's session branding settings](https://docs.stripe.com/api/checkout/sessions/create#create_checkout_session-branding_settings). Stripe still uses account-level business details in receipts and terms; review those and the account logo in the Stripe Dashboard before release if the account previously served Super Office Hours.

### Verify local sandbox payments

Keep `npm run local:stripe` running alongside `npm run dev`. Complete a checkout created by the local website in Stripe sandbox mode. The verified webhook marks its local `orders` row paid, saves the Checkout Session ID and payment timestamp, and records the PaymentIntent ID when present. It issues `tickets`, records a deduplicated `stripe_events` entry, and queues the purchase email. Discount usage and purchasing emails derive from fulfilled orders, including 100% discounts. Check-in usage is tracked separately in `ticket_checkins`. The website stores no card numbers or CVCs.

Inspect local data at http://127.0.0.1:54323, or use the admin registration, price and discount pages. Redirecting back from checkout alone does not mark an order paid. If the listener was off during payment, its pending local order needs the genuine Stripe event delivered again; do not manually mark it paid. Local sessions carry environment metadata so the shared sandbox’s staging events are ignored.

### HTML email templates

Purchase, registration resend, transfer, accepted-transfer, Crew and sponsor payment messages include both HTML and plain-text bodies. `workers/email-template.js` contains the shared email layout and inline styles for email-client compatibility. Local Mailpit receives the same HTML as Brevo. The OTP template at `../takeoff-tokyo-supabase/supabase/templates/email-otp.html` matches this design. Update both Supabase **Magic Link** and **Confirm Signup** email templates with that HTML before hosted release. Retain `{{ .Token }}` and the six-digit, ten-minute OTP settings. Hosted Auth configuration is shared between staging and production in the existing Supabase project.

HTML emails use the full Takeoff Tokyo wordmark from `/images/takeoff-tokyo-logo.png` in the header, displayed at 242×80 with responsive scaling. The existing PNG wordmark is used for email-client compatibility. Ticket messages load it from the email Worker's `SITE_URL`; the OTP template uses Supabase's `{{ .SiteURL }}`. Deploy the website's public assets at that origin so email clients can retrieve the image. The image has `Takeoff Tokyo` alt text for clients that block external images.

### Account links

Accepted-transfer emails link to `/account`. Signed-out visitors can choose **My tickets** or **Orders** before requesting a code; signed-in visitors go to a page their account can access. The same sign-in options are available on both account entry pages, so original buyers can access receipts after transferring their last ticket. Eligibility checks and original-buyer order authorization still apply.

### Stored invitations and checkout selections

A newly opened transfer link routes to its invitation once. A stored invitation alone does not redirect visits to the home page. **Dismiss invitation** works before authentication and after eligibility errors, removes the stored token, and returns to registration.

Order details are cleared whenever the route changes and displayed only for the current order and signed-in user. Loading or failing to open another order never displays the previous receipt.

While event-wide sales are open, saved selections containing paused or deleted ticket types appear under **Unavailable tickets** with removal controls. An unchanged pending selection can still use **Resume payment** with its original key and captured checkout prices. Removing unavailable types updates only the form until the user submits the fresh selection, which receives a new key.

Antti sends his regards...

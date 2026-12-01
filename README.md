# Takeoff Tokyo website and ticketing

React/Vite frontend using `@takeoff-tokyo/ui`, a Cloudflare Worker with static assets, ticketing APIs and automatic Brevo email delivery, Supabase Postgres/Auth, and Stripe Checkout. Startup and Investor are public ticket types; Crew is issued only through admin APIs. Sales default to **disabled**.

The shared footer links to the public Terms & Conditions (`/terms-conditions`), Privacy Policy (`/privacy-policy`), and Commercial Disclosure (`/scta`) pages. `/terms-and-conditions` and `/commercial-disclosure` also open the corresponding documents. These React pages use the Worker's existing SPA asset fallback for direct visits and refreshes and do not require sign-in. Their supplied content is maintained in `src/pages/LegalPage.tsx`.

Google Analytics uses measurement ID `G-Y1MHMNDZHN` through `src/analytics.ts`, enabled on the public homepage and legal pages in production builds on `takeoff-tokyo.com` and `www.takeoff-tokyo.com`. Links from the homepage into the account area load a new document so private navigation stays outside analytics. Registration search terms stay in browser history state and out of page URLs. In the GA4 web stream, enable Enhanced measurement → Page views → Page changes based on browser history events to measure React navigation. The app uses Google's automatic pageviews; it does not send additional manual pageviews. See [Google's SPA measurement guide](https://developers.google.com/analytics/devguides/collection/ga4/single-page-applications).

The homepage's Who's Joining section is maintained in `src/components/WhosJoiningSection.tsx`. Edit the `startups` and `investors` lists there (`name`, `fullName`, `url`, `src`), with logo files in `public/images/logos/startups/` and `public/images/logos/investors/`. The initial lists contain only the first desktop row (seven companies each) from Super Office Hours 2026 for later editing.

## Code quality

Run `bun run lint` for ESLint checks and `bun run format:check` to check Prettier formatting. Use `bun run lint:fix` for automatic lint fixes and `bun run format` to format the code. The commands also work through `npm run`.

After each branch push, the Code quality GitHub Actions workflow runs Prettier. When files change, the Actions bot adds a formatting commit to the same branch. Run `git pull --ff-only` to pick up that commit before starting your next change. Branch rules must allow the bot to push for this step to succeed.

The workflow checks the resulting commit on branch pushes and the proposed merge on pull requests. It runs lint, formatting checks, the production build, backend tests against two disposable PostgreSQL databases, a Worker runtime check, and browser tests. Generated files, local configuration, assets, and the separately maintained Supabase files are excluded from formatting.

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
| `wide`           | 90rem / 1440px      | Admin pages and their header                     |

Use `--site-measure-copy` (65ch) for prose, `--site-section-spacing` (48–80px) for public section padding, `--site-heading-gap` for heading separation, `--site-grid-gap` for content grids, and `--site-card-padding` for cards. The hero media remains full width. Breakpoints are **480, 640, 768, 1024, and 1200px**; use range syntax such as `(width < 768px)` and `(width >= 768px)` so fractional viewport widths have no gaps. Small forms compact at 480px, ticket offers stack below 640px, general two-column content stacks below 768px, admin navigation becomes a sidebar at 1024px, and catalog grids expand at 1200px.

Use CSS classes for component styling, including hover states and responsive rules. Component-specific geometry (grid columns, aspect ratios, video sizing), structural values (`0`, `100%`, visually hidden dimensions), and media-query breakpoints stay in their stylesheets; native CSS variables cannot be used as media-query conditions. Keep responsive component variables such as `--hero-spacing` and `--dialog-pad` local and derive them from shared tokens.

Run `npm run check:styles` to check all source stylesheets for undefined variables, literal colors, typography/spacing values that bypass tokens, undocumented font roles, arbitrary maximum widths/breakpoints, and source components for inline styles, embedded style tags, and direct style assignments. The check also runs with `npm test`, `npm run build`, `npm run build:staging`, and `npm run build:cloudflare`.

Email HTML in `workers/email-template.js` and `supabase/templates/email-otp.html` retains inline literal styles for email-client compatibility; those templates do not load the app's CSS variables. Generated builds, dependency CSS, and SVG artwork are outside the site-style policy.

## Local setup

1. Install dependencies with `bun install --frozen-lockfile` using Bun **1.4.2**, pinned in `package.json`. The `npm run` scripts use Node.js. CI uses Node.js 24.
2. Check out the canonical schema repository at `../takeoff-tokyo-supabase` or set `SCHEMA_REPO_DIR` to its location. Run `npm run local:start` and `npm run local:prepare` with Docker running. These commands apply the local migrations and generate `.env.local-testing.local` with local Supabase credentials and a QR signing secret.
3. Run `npm run local:user -- admin@example.test admin`, then `npm run dev`. Open **http://127.0.0.1:8788/admin** and sign in with the email code from the [local inbox](http://127.0.0.1:54324). Use `dev:frontend` for frontend diagnostics and mocked browser tests.
4. For payment tests, set a sandbox `STRIPE_SECRET_KEY` in `.env` before `local:prepare`, or set it in `.env.local-testing.local`. Run `npm run local:stripe` in a separate terminal and restart `npm run dev` after the CLI saves its webhook signing secret. Keep both processes running. Never expose service, Stripe, Brevo, or signing secrets as `VITE_*` variables.
5. To test ticket purchases, open `/admin/ticket-types` as an admin. Set each public ticket’s JPY price, enable public purchase, and open sales. Setting prices creates the Stripe Product and Price as needed. Additional public types start paused. Crew remains private and free.

Price changes create immutable versions. Renaming a priced type publishes a same-amount price with a Stripe Product carrying the new name. For ticket types renamed before this release, saving the current price again publishes the current catalog name to Stripe. Old prices remain usable by existing checkout sessions and order items retain their captured amounts. Purchased ticket types cannot be deleted, including successful 100% discounts; pause public purchase instead. Unused types can be deleted and restored. A payment from a checkout opened before deletion still fulfills, permanently protecting that type. Codes are permanent identifiers and cannot be reused for another type.

Currency amounts in questionnaire APIs are integer minor units (USD 12.34 = 1234; JPY 1234 = 1234). Supported questionnaire currencies: JPY, USD, EUR, GBP.

## Staff access and Crew

For the first production admin, add this server-only setting in **website Worker → Settings → Variables and Secrets → Production**, then save and deploy:

```dotenv
ADMIN_BOOTSTRAP_EMAILS=ankhasgreens@gmail.com
```

Open `/admin` and request an email OTP for that address. A listed email can request its first code without an existing staff record or purchase. Only after Supabase verifies the signed-in user's email does the API upsert their admin role into `public.event_staff`. Requesting a code grants no permissions. Additional bootstrap addresses are comma-separated and matched exactly, ignoring case and whitespace. The production template includes the initial address; set the actual runtime binding in Cloudflare. Never use a `VITE_*` variable for this list.

Local and staging bootstrap lists are independent and empty by default. Existing database-assigned staff retain access without being listed. Bootstrap roles persist in the database. To revoke access, remove the email from the bootstrap list **and** remove its event staff row. While listed, a verified account can regain its admin role through `/api/me` or a request to `/api/admin/*`.

Alternatively, create the staff member's Supabase Auth account and provision roles using privileged SQL, never client-editable user metadata:

```sql
insert into public.event_staff(event_id,user_id,role)
select id, 'REPLACE_WITH_AUTH_USER_UUID'::uuid, 'admin' -- or 'checkin'
from public.events where slug='takeoff-tokyo-2027';
```

Staff sign in at `/admin`. Check-in staff land on **Check-in** at `/admin/check-in`, and event admins can open it from the admin navigation. Camera access requires HTTPS or a local loopback origin. The scanner needs a connection to the check-in API. A QR admits once per Tokyo calendar event day. A duplicate scan reports the earlier admission. Ticket holders can transfer a ticket or edit attendee details until its first check-in. Re-entry and offline scanning are unavailable.

From **Admin → Registrations**, choose **Issue new ticket** to issue a complimentary ticket for a catalog type. Manually issued tickets, including Crew tickets, appear as **Not Sent** until the email provider accepts a ticket email for their registered address. The dashboard then shows **Active**. Suspended and revoked tickets retain those statuses. To email tickets, check individual rows or select the current page, then choose **Resend selected emails**. Each selected ticket goes to its registered address. Open any registration to edit the attendee’s name, email, company, role, or ticket type, or choose **Resend ticket email**. Changing the email assigns that ticket to the new address. Changing the address or type clears its questionnaire, invalidates its QR code, and cancels pending transfers. Existing orders and check-ins keep their history.

The dedicated Crew issuance form and its API require an existing verified Supabase Auth account for the recipient. An admin can issue Crew from `/admin/crew` or send `{"name":"Crew member","email":"crew@example.test","requestKey":"<UUID>"}` to `POST /api/admin/crew-tickets`. Reuse the same request key when retrying an issuance. A new key issues another ticket. Crew is free and nontransferable, with the same QR credential and check-in flow as purchased tickets.

## API

All API responses are JSON with `Cache-Control: no-store`. Errors include an `error` message and may include a machine-readable `code`. The catalog, checkout creation, discount preview, guarded OTP request, and public sponsor routes are available without sign-in. All account, ticket-management, and admin routes require `Authorization: Bearer <Supabase access token>`. Browser mutations with an `Origin` header must match `SITE_URL`. Staging also accepts same-origin requests from the configured project's legacy `dev` and hexadecimal Pages preview hosts. The Stripe webhook uses signature verification. RLS is enabled and direct browser table/RPC access is revoked. Service-only transactions enforce ownership and staff roles.

| Endpoint                                        | Behavior                                                                                                                                                                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/ticket-types`                         | Public prices, sales flag, sector and currency options; never Crew.                                                                                                                                                                         |
| `POST /api/auth/request-code`                   | `{email,purpose?,transferToken?}`. Purpose defaults to `tickets` and also accepts `orders`, `transfer`, and `admin`. A transfer requires a matching valid token. Bootstrap admins use the configured email allowlist.                       |
| `GET /api/me`                                   | Verified email, event staff role, buyer's order summaries.                                                                                                                                                                                  |
| `POST /api/create-checkout`                     | Public `{name, email, qty:{<public-ticket-code>:quantity}, requestKey:<UUID>, discountCode?}`; returns `{orderId,url}`. Max 100 total tickets, price selected server-side. Reusing a request key requires identical input, including email. |
| `GET /api/orders/:id`                           | Buyer-only order/items and ticket status; transferred attendees' PII and QR codes are omitted.                                                                                                                                              |
| `GET /api/me/tickets`                           | Current holder's tickets, attendee/questionnaire data, pending transfer.                                                                                                                                                                    |
| `PATCH /api/tickets/:id/attendee`               | `{name,company?,role?,profile:{...}}`; email always comes from verified sign-in. Optional typed fields follow the SQL profile column names; investor `sectors` is an array of sector codes.                                                 |
| `GET /api/tickets/:id/qr`                       | Holder-only opaque signed `{credential}`; requires a completed basic attendee profile. Rendered locally as a QR image.                                                                                                                      |
| `POST /api/tickets/:id/transfers`               | `{email}`; queues an invitation, valid for 72 hours or until event start.                                                                                                                                                                   |
| `DELETE /api/transfers/:id`                     | Sender cancels a pending transfer.                                                                                                                                                                                                          |
| `POST /api/transfers/:token/accept`             | Recipient's verified email must match invitation. Atomically changes holder, revokes the old QR and clears old profile answers.                                                                                                             |
| `POST /api/checkins`                            | Staff-only `{credential}`; returns admission or duplicate result for today's Tokyo event day.                                                                                                                                               |
| `GET /api/admin/tickets?type=&status=&offset=0` | Admin-only listing, 100 records per page.                                                                                                                                                                                                   |
| `POST /api/admin/crew-tickets`                  | Admin-only `{name,email,requestKey}`.                                                                                                                                                                                                       |
| `POST /api/admin/tickets/:id/revoke`            | Admin-only permanent revocation, including pending transfers and credentials.                                                                                                                                                               |
| `POST /api/stripe-webhook`                      | Signed Checkout Session events. Never accepts browser proof of payment.                                                                                                                                                                     |

The buyer initially controls every purchased admission; each QR requires explicit attendee details. Bulk buyers can transfer unused admissions without completing those details. Recipients accept after email sign-in, then provide their own profile and questionnaire. Their ticket does not grant access to the original order. Forwarding an existing QR is not a transfer: accepting a transfer revokes the prior credential. The new holder may transfer onward before first admission. The buyer cannot reclaim an accepted transfer.

## Deployment and email delivery

- Apply the pending canonical migrations in `../takeoff-tokyo-supabase/supabase/migrations/` to the hosted production database in filename order. They require the Supabase `auth.users`, `anon`, `authenticated`, and `service_role` objects. Apply the website-owned [sponsor migrations](#sponsor-invoices) afterward. For hosted staging, use the [staging bundle](#hosted-staging-schema).
- Apply the canonical order payment status migration before the website sponsor payment status migration. Together they convert historical `refunded` orders, sponsor invoices, and checkout attempts to `needs_review` while preserving payment references, timestamps, and admission state.
- Deploy the website as a **Cloudflare Worker**. Root `wrangler.toml` defines `workers/site.js` as the entry point and `dist` as the static asset directory. Build first, then run `npx wrangler deploy` for production; Workers Builds settings are below. The Worker reuses the API in `functions/api/[[path]].js`. `/api` and `/api/*` always invoke it, including browser navigation; other paths use static assets with SPA fallback for account/admin deep links. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as build variables. Use a restricted Stripe API key with access to create and retrieve Checkout Sessions, manage Products and Prices, and create Coupons for discounts. Set `SITE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `QR_SIGNING_SECRET` as website Worker runtime secrets. Keep the QR signing secret stable; changing it invalidates issued QR codes.
- **Build settings are separate from runtime settings.** `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` belong under Settings → Builds → Variables and Secrets. Backend credentials and `ADMIN_BOOTSTRAP_EMAILS` belong under Settings → Variables and Secrets for the selected runtime environment. A key added only under Builds is unavailable to API requests. Both Worker configs use `keep_vars = true` so subsequent deployments preserve dashboard-managed runtime variables; secrets are also preserved. If `/api/ticket-types` reports "Ticketing service is not configured", check that `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` exist in the deployed runtime, not just in Builds.
- Set `BREVO_API_KEY` and `BREVO_SENDER_EMAIL` as runtime secrets on the **website Worker**, alongside its existing site/Supabase settings. Successful payment fulfillment, transfer actions, and registration resends trigger outbox delivery through `ctx.waitUntil`; the API response does not wait for Brevo. The website Worker's committed cron runs every minute to recover already-pending messages and retry failures. Deploying the website includes this email processing; a separate production email Worker is optional. If one already exists, shared database leases prevent simultaneous workers from claiming the same job. Supabase Auth SMTP remains separate and uses a Brevo SMTP key; application ticket messages use the Brevo API key. Local messages continue to use the local inbox.
- Subscribe exclusively to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired` at the production webhook URL. Payment methods are selected dynamically from your Stripe dashboard configuration, including delayed methods when enabled. Stripe webhook fulfillment verifies server-retrieved payment totals, is transactional, and is safe to retry concurrently. Configure live prices separately from test prices before enabling sales.
- Configure the Supabase production Site URL, production SMTP, and Brevo verified sender before launch. Enable email OTP sign-in with six-digit codes and a ten-minute expiry. Use the [HTML email template](#html-email-templates). Test both a new account and an existing account. Requesting a code alone must not authenticate, and incorrect, expired, or reused codes must fail. Successful verification must preserve the current ticket selection or pending transfer invitation.
- Outbox jobs have a five-minute lease, exponential retry delay, and eight attempts. Check `email_outbox where status='failed'` and Cloudflare Worker logs. After fixing configuration, requeue failed messages by resetting `status='pending', attempts=0, available_at=now()`. Delivery is at least once: a crash after Brevo accepts an email but before marking it sent can produce a duplicate email, never duplicate tickets. Transfer secrets are removed from successful jobs.
- Verify Stripe price tax behavior and pricing before enabling live sales. The app leaves Stripe Tax unconfigured.

## Verification

- `npm test` covers input validation, signed QR verification, API authentication and origin checks, and email-link behavior. The ticket database suite runs guest checkout, signed-in ticket ownership, and payment reconciliation against the ticket migrations mirrored from `takeoff-tokyo-supabase` commit `54bac4a6cec65afe605cfa4b125f0b33b1d780e4`. Set `SCHEMA_REPO_DIR` to exercise a separate canonical checkout directly. When adopting upstream schema changes, preserve the website’s Checkout Session event allowlist. The ticket database suite requires `TEST_DATABASE_URL`. The sponsor database suite requires `TEST_SPONSOR_DATABASE_URL`. Use a separate disposable empty database for each suite.
- `TEST_DATABASE_URL=<disposable-empty-postgres-url> npm test`: also applies the migration to a fresh test database with a minimal Supabase Auth stub, and verifies concurrent fulfillment, transfer acceptance, scan races, both event days, profile rollback, Crew authorization, RLS, and email leases. **Use an empty disposable database, never production**. Requires `psql`; the test's stub `auth.users` is not intended for deployment.
- `npm run build` runs TypeScript and Vite and requires `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. If an existing production deployment shows “Ticketing unavailable.” on `/admin`, set both variables in the website Worker's **Settings → Builds → Variables and Secrets**, then rebuild and deploy `main`. Use the Supabase project URL and its public publishable or legacy anon key.
- After building, `npm run check:worker` checks Wrangler's deployment bundle for the website Worker and its assets. `npm run email:check` checks the optional standalone email Worker's bundle. Both are dry runs. `check:functions` is an alias for `check:worker`.
- After building, `npm run test:worker` runs the real Worker/assets router locally with dummy credentials, checking SPA deep links, API navigation, authentication, and environment/origin guards. It does not use a hosted database.
- With local Supabase running and `.env.local-testing.local` prepared, `npm run test:admin-bootstrap` verifies a real local OTP and concurrent admin-role initialization, then removes its temporary account/role. It refuses hosted Supabase URLs.
- Before launch, use a Stripe sandbox and two distinct verified emails to purchase multiple ticket types, transfer one admission, confirm the old QR is rejected, and test the staff scanner against test-event days in an isolated Supabase project. Also verify canceled checkout, delayed webhook/confirmation, failed email delivery, staff revocation, and mobile camera permissions.

## Discount codes

The canonical schema migrations include `20261112052130_ticket_discounts.sql`. Admins manage codes in **Discounts** at `/admin/discounts`. Choose specific ticket types, use the 10/20/30/50% presets or enter a custom percentage (0.01–100, up to two decimal places), and enable or disable the code. Codes are case-insensitive and normalized to uppercase. Crew is never eligible. Only one code can be applied per checkout.

New codes require a positive whole-number **Maximum uses** at creation. Each completed order uses the code once, regardless of ticket quantity. Admins see the paid count and limit, and the code shows **Expired** when it reaches the limit. Existing codes retain their original unlimited use. Pending checkouts reserve a use until payment succeeds or Stripe reports expiration or failure. An order that never obtains a payment link releases its reservation after 30 minutes.

Apply the website migration bundle described under [Sponsor invoices](#sponsor-invoices) after the canonical schema and before deploying this feature.

Checkout previews and revalidates the discount on the server. A positive ticket order total must be at least ¥50. Fully discounted orders can total ¥0. Savings are computed on the combined eligible ticket subtotal and rounded once to the nearest whole yen (half up). Ineligible tickets remain at full price. Each ticket type must have a distinct Stripe Product. The API creates an order-specific, product-restricted Stripe coupon for the exact calculated saving. The restricted Stripe API key therefore also needs **Coupons write** and **Prices read** permissions. Keep additional dashboard discounts disabled for these sessions. A 100% discount can fulfill through the signed `checkout.session.completed` event when the retrieved session reports `payment_status: no_payment_required`.

Edits affect future orders; existing checkouts preserve their code, percentage, ticket eligibility, and saving snapshots. Invalid, inactive, deleted, or ineligible codes fail checkout rather than silently charging full price. A discount counts as used only after successful payment (including successfully completed free orders). Used codes cannot be deleted; disable them to stop future use. Deleting an unused code hides it and disables new uses, while retaining a tombstone so an already-open Stripe checkout can complete at its captured price. Deleted unused code names can be reused; historical orders remain linked to the original discount record. If a previously opened checkout pays later, that deleted code reappears in the admin usage history and is protected from further deletion.

**View usage emails** shows the original buyer's submitted purchasing email, name, order, payment date, captured percentage, saving, and current payment status. The email is verified when accessing the account after checkout. Ticket transfers do not change this attribution. Failed/pending checkouts do not appear, and webhook retries do not duplicate usage. Email history is admin-only and paginated in batches of 100.

Additional discount API endpoints (only the preview is public):

| Endpoint                                     | Purpose                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `POST /api/discounts/quote`                  | `{discountCode, qty:{<public-ticket-code>:quantity}}`; returns validated subtotal, savings, and total. |
| `GET /api/admin/discounts`                   | Admin list with selected ticket types and successful usage counts.                                     |
| `POST /api/admin/discounts`                  | Admin create: `{code, percentage, tickets:["startup"], active:true}`.                                  |
| `PATCH /api/admin/discounts/:id`             | Admin edit with the same fields.                                                                       |
| `DELETE /api/admin/discounts/:id`            | Admin delete; returns conflict if already used.                                                        |
| `GET /api/admin/discounts/:id/uses?offset=0` | Admin-only successful purchasing-email history.                                                        |

`POST /api/create-checkout` additionally accepts optional `discountCode`. Include it when deciding whether to reuse an idempotency key. No additional environment credentials are required.

## Account and admin pages

The home page presents Startup and Investor ticket cards below About. Register scrolls to Tickets; each card opens the shared purchase modal. Prices and purchase availability come from the public catalog, including any additional public ticket types. Closed sales, paused types, and catalog failures disable card purchase actions. `/account/tickets` and `/account/orders` provide dedicated management pages, with refreshable detail routes and OTP sign-in. `/account/transfer` accepts incoming invitations; existing `?tickets=1`, `?order=...`, and transfer-fragment email links remain supported. The dashboard has no Buy tickets button; registration is available from the home page.

The purchase modal first collects ticket quantities with a live total, then the buyer's name, email and optional discount code before secure payment. Edit tickets returns to selection without losing buyer details. Purchasing requires no OTP or existing account. Successful Checkout returns to `/account/tickets?order=...`, where email OTP is required to access tickets. Verified account reads associate unclaimed purchases with the Auth email; they never trust a submitted email for account access. Webhooks still confirm payment and issue tickets, including before the buyer signs in. Delayed confirmation refreshes account capabilities as well as tickets after sign-in, including an existing holder or staff member’s first purchase. Order data remains restricted to its original buyer. Canceled payment returns to the purchase modal with the saved selection and buyer details, without OTP. Failed, expired, or aged unlinked attempts return HTTP 409 with `code: checkout_restart_required`, exposing **Restart payment**. Completed purchases return `checkout_already_completed`, exposing **View purchases** and an explicit **Buy again** action. Recovery uses a fresh request key only after the user chooses it and keeps the form values. Pending attempts and transient errors retain their original key across retries and reloads. Checkout responses save their order ID with the request; payment confirmation clears storage only when the confirmed request key or order identity matches, preserving unrelated pending purchases.

A valid sign-in request receives the same acknowledgement for every address. Only eligible addresses receive a code, subject to provider throttling. My tickets requests an OTP only when the database confirms a current, nonrevoked ticket for that email, including unclaimed admissions from completed purchases. Unknown emails and pending purchases receive no code. The server rechecks account access for existing sessions. Valid transfer invitations have a separate token-bound sign-in check, and staff use `/admin`. Original buyers retain access to Orders for completed purchases, including receipts after a ticket transfer. Recipients cannot see the Orders tab or open another buyer's order; recipients who make separate purchases see only their own order history.

Administrators enter `/admin` and land on Registrations. Navigation includes Registrations, Crew, Tickets & prices, Discounts, Sponsor Invoice, and Check-in. Tickets & prices supports public-type creation, renaming, purchase availability, Stripe-backed JPY price changes, global sales controls, deletion of unused types, restoration, and price history.

`GET /api/admin/tickets/:id` returns a registration's details. The registration list supports `q`, `type`, `status`, `payment`, `day`, `checkin=yes|no`, and `offset`. Its response includes `tickets` and `hasMore`. Both routes require event admin authorization.

Browser verification: install Chromium with `bunx playwright install chromium`, then run `npm run test:browser`. Playwright builds the site with public test settings into `.local-testing/browser-dist` and serves that build on port 4173; keep that port available. Tests use mocked APIs and a synthetic local session, never live Supabase/Stripe credentials. They cover direct page refreshes, second-day QR access, admin search/detail navigation, ordinary-user denial, mobile layouts, enlarged text, and motion preferences. CI runs the full browser suite, backend and database suites, and the Worker runtime check alongside lint, formatting, and the build. Database authorization and cross-page search are tested separately in the schema repository.

## Three environments: local, dev Preview, main Production

| Environment    | Website                                                | Database                                                | Auth / email                                                                            |
| -------------- | ------------------------------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Local          | `http://127.0.0.1:8788`                                | Local Docker Supabase, `public`                         | Separate local Auth users; OTP and ticket messages captured at `http://127.0.0.1:54324` |
| Hosted staging | `dev` branch, Cloudflare Worker Preview                | Existing hosted project, `staging` / `staging_private`  | Shared hosted Auth; separate staging staff roles and allowlisted ticket emails          |
| Production     | `main` branch, Cloudflare Worker production deployment | Existing hosted project, `public` / `ticketing_private` | Production Auth and email settings                                                      |

The Free-plan workaround separates staging **tables, RPC implementations, orders, roles, discounts, QR signing and payment events**. Hosted Auth users, Auth email configuration, database extensions, service-role credentials, and project quotas are shared. Staging is logical isolation within one project, not a separate security boundary against someone holding that project's service key. Production data is not copied into staging. Only local testing is a completely independent Supabase stack.

### Local testing

The schema repo's committed `supabase/config.toml` defines a dedicated project/container name, six-digit OTP emails, ten-minute expiry, and a local email inbox. From this website repository:

To start everything in tmux:

```sh
npm run local:tmux
```

This starts local Supabase (including Studio and the inbox), applies local migrations, refreshes local configuration, and configures the Stripe webhook secret before the website starts. It then opens the `takeoff-tokyo` session with four titled panes: website/API, Stripe webhook forwarding, ticket email worker, and a shell showing the website, Studio, and inbox links. The website pane uses `local:web` and sends queued messages after successful mutations; the separate email pane periodically retries pending messages. Docker, tmux, Stripe CLI, and installed project dependencies are required; the workspace or local configuration must contain a sandbox Stripe key.

Running the same command again reattaches to the existing session without restarting services. From inside tmux it switches sessions. Use `npm run local:tmux -- --detach` to start without attaching, or `--session NAME` to choose a session name. Detach with `Ctrl+b`, then `d`; the services keep running. `tmux kill-session -t takeoff-tokyo` stops the pane processes; run `npm run local:stop` separately to stop the Supabase containers. Failed processes remain visible in their panes so their errors can be inspected.

For manual startup, follow [Local setup](#local-setup). The Supabase CLI is pinned in `package.json`.

`local:prepare` gets keys from **local** CLI status and writes ignored `.env.local-testing.local`. `dev:local` builds into a separate `.local-testing` directory and runs the same website Worker entry point under `wrangler dev --local`, using a generated config and validated local `.dev.vars`. It disables Wrangler's automatic `.env` fallback. It polls the local email outbox every five seconds. Workspace sandbox `.env` is never overwritten. Studio is at `http://127.0.0.1:54323`; sign in using an OTP from the local inbox. `npm run local:user -- staff@example.test checkin` creates a local scanner account. No passwords or real emails are needed.

`dev:local` and `dev:functions` are aliases for `dev`. Stop the website with Ctrl+C and the Supabase stack with `npm run local:stop`. Local volumes persist.

### Hosted staging schema

In the schema repository run:

```sh
node scripts/render-staging.mjs /tmp/takeoff-staging.sql
```

Review and apply that bundle to the existing project using the Supabase SQL editor. It applies the canonical migrations to `staging` and `staging_private`, with a separate migration ledger; rerunning it applies only new versions. It does not update production tables or copy their data. **Do not apply the original public-schema migrations as your staging setup.**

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

Set a comma-separated `STAGING_EMAIL_ALLOWLIST` on the dev Preview, alongside its Supabase/Brevo runtime secrets. The website attempts email delivery after successful payment, transfer, and ticket email resend requests. The worker drains consecutive batches of due messages. For reliable bulk delivery on Preview, deploy `wrangler deploy --config workers/wrangler.toml --env staging` with matching staging secrets and allowlist. Its minute schedule resumes delivery after provider backoff or an interrupted Preview request. It reads only staging outbox jobs. Emails to other recipients fail without sending. Auth OTP messages use the shared Supabase Auth configuration and are not governed by that ticket-email allowlist. Production Worker secrets are not inherited by staging.

Payment sessions carry their environment in Stripe metadata. The webhook acknowledges and ignores sessions from other environments and live-mode events sent to non-production. The frontend sends its environment on API calls. Mismatched builds and runtime settings fail before database access. Separate browser session storage prevents automatic account-panel session reuse across environments.

### Stripe sandbox baseline

Use the workspace `.env` as a **sandbox baseline**. Local testing and hosted staging can share a Stripe sandbox key. Their Supabase tables remain separate, and payment metadata lets each environment filter the events it handles. `local:prepare` takes only the Stripe sandbox key from `.env` and obtains Supabase credentials from the local stack.

The generated `.env.staging.local` uses that same sandbox key. Configure it as the website Worker's **Previews Base** Stripe secret for `dev`. Use `.env.production.example` and independently supplied live keys for Cloudflare **Production** on `main`. Live keys are rejected by local/staging, and explicit production rejects sandbox keys.

A webhook signing secret belongs to its receiving endpoint or Stripe CLI listener. Keep the local listener's secret in `.env.local-testing.local` and the sandbox Preview endpoint's secret in `.env.staging.local`/Preview secrets. An existing workspace webhook secret should be assigned only after confirming which endpoint it belongs to. These scripts do not guess or duplicate it between endpoints.

### Admin ticket catalog API

All routes below require a verified event admin. Check-in staff and ordinary holders cannot mutate the catalog.

| Endpoint                                   | Body / behavior                                                                                                                        |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/admin/ticket-types`              | Includes deleted types, paid-order counts and price history.                                                                           |
| `POST /api/admin/ticket-types`             | `{code,label,requestKey:<UUID>}`; creates a paused public type.                                                                        |
| `PATCH /api/admin/ticket-types/:id`        | `{label,publicPurchase:<boolean>}`; enabling requires a current price.                                                                 |
| `POST /api/admin/ticket-types/:id/prices`  | `{amount:<whole yen>,requestKey:<UUID>}`; creates a new Stripe price and makes it current. Retry identical requests with the same key. |
| `DELETE /api/admin/ticket-types/:id`       | Deletes only types with no successful purchase history.                                                                                |
| `POST /api/admin/ticket-types/:id/restore` | Restores a deleted type paused; set its price before enabling it.                                                                      |
| `PATCH /api/admin/ticket-sales`            | `{enabled:<boolean>}`; controls event-wide sales.                                                                                      |

New public types appear automatically in checkout, registration filters and discount associations. They collect the standard attendee information; Startup/Investor retain their specialized questionnaires. Concurrent price edits use a database comparison to prevent one admin silently overwriting another. A conflicting request must be restarted with a fresh UUID. Stripe products are separated by environment and ticket type, preserving discount eligibility even when local/staging share a sandbox. Products and historical prices remain active at Stripe so pending sessions keep working; the database controls public availability.

### Sponsor invoices

Event admins can open **Sponsor Invoice** at `/admin/sponsors` to create a sponsorship package, copy its `/thanks-<slug>` payment link, review view counts and approximate location logs, and edit or delete unpaid invoices. Packages support JPY, USD and EUR, optional internal contact email, and up to 30 perks. Enter whole yen for JPY and major units for USD/EUR (for example, `125.50`). Invoice minimums are ¥50 JPY, $0.50 USD, and €0.50 EUR. Stripe can require a higher equivalent amount for currency conversion. APIs store integer minor units. Contact emails and view logs are admin-only. Payment-link slugs become immutable on creation and remain reserved after deletion. The migration preserves current slugs. Earlier slug changes have no historical mapping in the database. The public page and Stripe Checkout use Takeoff Tokyo 2027 branding. Sponsorship payments do not issue attendee tickets.

The section uses the existing Supabase JWT/event-admin authorization, `SITE_URL`, `APP_ENV`, `SUPABASE_DB_SCHEMA`, Stripe keys/webhook, and Brevo/outbox configuration. No sponsor-specific passwords or secrets are needed. Local and staging require sandbox keys. Checkout metadata separates events and environments. Anyone with the public link can view it without signing in. Share it only with its intended recipients. The admin detail view lists up to 500 recent visits, and the total count includes older visits. Location uses Cloudflare's city and country when available. The sponsor view table stores no IP addresses.

The website-owned migration `supabase/migrations/20261128090000_sponsor_invoices.sql` must be applied **after** the canonical schema migrations. `local:start` and `dev`/`local:web` apply it automatically to the local Docker database after the canonical migrations, using a separate idempotent website migration ledger. `SCHEMA_REPO_DIR` continues to select the canonical schema checkout; no files are written there.

The follow-ups `20261128090001_sponsor_payment_state_fixes.sql` and `20261128090002_sponsor_invoice_reconciliation.sql` replace the sponsor RPC to handle delayed Checkout events and preserve unresolved review after later payments. The generated bundles and local startup apply all sponsor migrations in order, including on databases where earlier sponsor migrations are already recorded. Rerunning a bundle is safe. The patches take effect for subsequent webhook processing. Invoice states already affected by the old behavior require separate reconciliation against Stripe.

The website bundle also installs immutable sponsor slugs, idempotent Crew issuance, ticket catalog updates, and checkout-only payment processing. Sites that have already applied the checkout-only migration must also apply the latest bundle for attempt-specific payment status and verified checkout replacement. Apply the bundle before deploying the Worker.

For hosted staging, first apply the canonical staging bundle as documented above, then generate and review the website addition:

```sh
npm run db:sponsors:sql -- --staging /tmp/takeoff-sponsor-staging.sql
```

Apply that generated bundle in the hosted Supabase SQL editor. It changes `staging` and `staging_private`. Expose `staging` alongside production's `public` schema in the Data API and keep `staging_private` unexposed. For production, generate with `npm run db:sponsors:sql -- /tmp/takeoff-sponsor-production.sql` and review and apply the bundle after the canonical production migrations. Both generated bundles can be reapplied safely.

Stripe’s definitive amount-too-small rejection releases the reservation immediately. An open Checkout locks invoice edits and deletion for up to 31 minutes. Retries from the same payer email resume that attempt. Checkout prices and package details are captured server-side. Before replacing a linked checkout after its local timer ends, the server checks that Stripe reports it expired and unpaid. An asynchronous payment keeps the invoice locked against new checkouts, edits, and deletion until its outcome is known. A Stripe return URL never marks an invoice paid. Signed webhooks check session identity, amount, currency, and environment before updating status and queuing one email per successful attempt. An invoice marked paid gets a sponsorship confirmation. A payment that needs review gets a receipt.

Admin cards count down to the stored checkout expiry. When the timer ends, refresh the list to check whether the invoice can be edited or deleted. Payments still awaiting confirmation show a checkout lock without a timer.

Delayed payments against an edited or deleted invoice and additional payments require admin review.

For local verification, use the existing `local:stripe` listener and local inbox; for staging, use the stable dev Preview origin and an allowlisted receipt email. Complete a sandbox payment, check that the invoice becomes paid, and verify the branded email. Register the same four Checkout Session events as ticket purchases. Checkout explicitly overrides its header business name to Takeoff Tokyo 2027 using [Stripe's session branding settings](https://docs.stripe.com/api/checkout/sessions/create#create_checkout_session-branding_settings). Stripe still uses account-level business details in receipts and terms; review those and the account logo in the Stripe Dashboard before release if the account previously served Super Office Hours.

`npm test` covers the sponsor API, Stripe payloads/webhooks, branding and environment selection. `npm run test:browser -- --grep sponsor` covers admin creation, public payment flow and role visibility. To run the transactional database suite, supply `TEST_SPONSOR_DATABASE_URL` pointing to a **disposable empty database** with `psql` available. For an unexposed local Docker database, also set `TEST_SPONSOR_DATABASE_CONTAINER` and use the disposable database name as the URL value. The suite bootstraps only that database and verifies permissions, concurrency, fulfillment, outbox deduplication and staging isolation.

### Verify local sandbox payments

Keep `npm run local:stripe` running alongside `npm run dev`. Complete a checkout created by the local website in Stripe sandbox mode. The verified webhook marks its local `orders` row paid, saves the Checkout Session ID and payment timestamp, and records the PaymentIntent ID when present. It issues `tickets`, records a deduplicated `stripe_events` entry, and queues the purchase email. Discount usage and purchasing emails derive from fulfilled orders, including 100% discounts. Check-in usage is tracked separately in `ticket_checkins`. The website stores no card numbers or CVCs.

Inspect local data at http://127.0.0.1:54323, or use the admin registration, price and discount pages. Redirecting back from checkout alone does not mark an order paid. If the listener was off during payment, its pending local order needs the genuine Stripe event delivered again; do not manually mark it paid. Local sessions carry environment metadata so the shared sandbox’s staging events are ignored.

### HTML email templates

Ticket purchase, transfer, accepted-transfer, Crew, and sponsor confirmation messages include both HTML and plain-text bodies. `workers/email-template.js` contains the shared email layout and inline styles for email-client compatibility. Local Mailpit receives the same HTML as Brevo. The OTP template at `supabase/templates/email-otp.html` matches this design. The canonical copy is in the schema repository. Update both Supabase **Magic Link** and **Confirm Signup** email templates with that HTML before hosted release. Retain `{{ .Token }}` and the six-digit, ten-minute OTP settings. Hosted Auth configuration is shared between staging and production in the existing Supabase project.

HTML emails use the full Takeoff Tokyo wordmark from `/images/takeoff-tokyo-logo.png` in the header, displayed at 242×80 with responsive scaling. The existing PNG wordmark is used for email-client compatibility. Ticket messages load it from the email Worker's `SITE_URL`; the OTP template uses Supabase's `{{ .SiteURL }}`. Deploy the website's public assets at that origin so email clients can retrieve the image. The image has `Takeoff Tokyo` alt text for clients that block external images.

### Account links

Accepted-transfer emails link to `/account`. Signed-out visitors can choose **My tickets** or **Orders** before requesting a code; signed-in visitors go to a page their account can access. The same sign-in options are available on both account entry pages, so original buyers can access receipts after transferring their last ticket. Eligibility checks and original-buyer order authorization still apply.

### Stored invitations and checkout selections

A newly opened transfer link routes to its invitation once. A stored invitation alone does not redirect visits to the home page. **Dismiss invitation** works before authentication and after eligibility errors, removes the stored token, and returns to registration.

Order details are cleared whenever the route changes and displayed only for the current order and signed-in user. Loading or failing to open another order never displays the previous receipt.

When a saved selection includes ticket types that are now paused or deleted, those selections appear under **Unavailable tickets** with removal controls. An unchanged pending selection can still use **Resume payment** with its original key and captured checkout prices. Removing unavailable types updates only the form until the user submits the fresh selection, which receives a new key.

Antti sends his regards...

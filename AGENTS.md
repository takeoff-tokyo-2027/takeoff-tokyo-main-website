# Project rules

## Local formatting

After the final edit, run `bun run format` from this repository’s root. Run
`bun run format:check` and `bun run lint` before committing or handing off changes.

## Test data

Use clearly fictional company names for all test data. Never use actual company,
sponsor, customer, startup, investor, or organization names as test identities.
This applies to automated and manual testing, fixtures, mocks, seed data, demos,
screenshots, and test records created in any environment, including production.
Use dummy names such as `Example Company`, `Demo Sponsor`, or `Test Investor`,
with matching dummy slugs and reserved example domains for contact details.

## Stripe scope

The website manages ticket and sponsor Checkout Sessions, fulfillment, and the
private `TicketPricing` entry point used by the staff Worker. Subscribe only to Checkout
Session completion, asynchronous success or failure, and expiration. Post-payment
financial adjustments belong entirely outside this project.

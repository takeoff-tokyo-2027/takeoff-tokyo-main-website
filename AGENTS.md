# Project rules

## Test data

Use clearly fictional company names for all test data. Never use actual company,
sponsor, customer, startup, investor, or organization names as test identities.
This applies to automated and manual testing, fixtures, mocks, seed data, demos,
screenshots, and test records created in any environment, including production.
Use dummy names such as `Example Company`, `Demo Sponsor`, or `Test Investor`,
with matching dummy slugs and reserved example domains for contact details.

## Refunds

The website must never initiate or offer refunds, through either customer or
admin interfaces or API endpoints. Do not add refund creation calls to Stripe.
Keep signed webhook reconciliation for refunds initiated outside the website so
payment records and admission permissions remain accurate.

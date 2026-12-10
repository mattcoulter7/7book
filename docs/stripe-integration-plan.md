# 7book Stripe integration

10 December 2026 · Australia/Sydney

The crash checkpoint records that the plugin was installed, the Stripe MCP server was configured, and an automatic approval review blocked its OAuth browser flow. The earlier run used the official Stripe skills as a fallback. This run found the connected **7book sandbox** and completed the planner workflow for the owner's updated credit-only pricing.

- Accepted planner shape `hosted_web_0001` and blueprint `one-time-payment-with-checkout` v1.
- Top-ups use hosted Stripe Checkout in payment mode. One credit costs A$0.15. The server verifies the configured AUD amount and pack size, creates one order, and grants credits after confirmed payment. Postgres remains authoritative for reservations, settlement and durable per-photo history.
- The sandbox catalog contains an active one-time 100-credit price, A$15 total, `price_1Ul5dTDSWo9DnLtTv9XDXlgU`. The pack size is for sandbox evaluation. Set `STRIPE_PACK_CREDITS=100` with this sandbox price and test credentials. Checkout uses fixed AUD pricing.
- Account access through Stripe MCP and creation of a sandbox price are verified. A real Checkout payment and webhook delivery through the running application still require sandbox runtime credentials and a test webhook listener. Legal identity, GST treatment, territories, receipts and live activation remain owner and adviser decisions.

## Accepted Stripe planner blueprint

## Production requirements

These apply to every step below, in addition to the Stripe calls each step describes. Assume requests can be retried after a crash or timeout, and that Stripe webhooks can arrive duplicated, out of order, or before your own save completes.

- Access control: authenticate callers and check that they may act on the specific record before reading or changing it. Use the app's existing sign-in; if it has none, use a signed session cookie, because Stripe returns users to your app through browser redirects that carry the browser's cookies but no API credentials. Pages that users return to check that the signed-in user owns the record; an identifier in the URL identifies the record but does not authorize access. Pages for people who do not sign in show only the one record they were issued for, found by an unguessable token.
- Hosted pages: send the user's browser to any Stripe-hosted page with an HTTP redirect or a link on a page you render. An API that only returns the URL as JSON does not reach the user.
- Durable state: record each operation before calling Stripe, and store every Stripe ID as soon as you receive it.
- Retries: give each business operation a stable identity and pass it as the Stripe idempotency key. Store the request parameters with the operation and resend exactly the same parameters on every retry (including timestamps and expiry times), because Stripe rejects a reused idempotency key with different parameters. Keep a client's request key with its result for the operation's whole life, so repeating a completed request returns the original result instead of starting a new one. Do not depend on searching or listing Stripe objects to find lost work.
- Unknown outcomes: if a Stripe call times out or your save fails, retry with the same idempotency key or retrieve the object by its stored ID; never report success you have not confirmed.
- Webhooks: verify every event with the Stripe SDK's signature helper on the raw request body. Find the affected record by your own reference stored on the Stripe object (a reference field or metadata), confirm the Stripe object matches the one you stored (attach it if none is stored yet) and that amounts match, and reject mismatches. When handling an event, retrieve the current object from Stripe by its ID and store that rather than the event's payload, so late or duplicate events cannot leave stale state. Subscribe to the events that change what you show, including `.updated` events. Mark an event processed in the same transaction that applies it; if the record is not ready, return an error so Stripe retries.
- Status: take each record's state from the Stripe object that owns that state, retrieved fresh, not from whichever related object an event is about; an event about a child object (for example one of several attempts or documents) can be old, while the owning object reflects the latest state. Treat as final only the states Stripe documents as terminal for that object. Record a confirmed outcome from Stripe even when it follows an earlier failure. Use a compare-and-set on the current status so an older, non-final event cannot overwrite newer state. Do not order events by `event.created`: it has one-second resolution, so events can tie.
- Outcomes: show the status Stripe reports, including in-progress states, states that need the user's action, and failures. Starting a flow (creating a hosted session, saving details for later, or sending a request) is not completing it; report completion only when Stripe confirms it.
- Secrets: read API and webhook secrets from server configuration; never log them, return them, or expose them to the browser.
- Tests: test the production routes and handlers with Stripe mocked, including a retried request, a retry after the operation completed, a duplicate webhook, an older webhook after a newer one, and a webhook that arrives before your save completes. Run the complete test suite and fix failures before finishing.

# Accept a one-time payment with Checkout

Create a product with pricing, generate a Checkout Session for a one-time payment, and handle webhook events to confirm payment completion.

## Configuration

### Settings
Settings are integration choices that often become constants in the integrator's code. Changing one can change what product is being sold or how the integration behaves.

_No settings defined._

### Parameters
Parameters are variables gathered from the user or application for each run—for example, including the customer's email address when creating each payment.

- Currency (`payment-settings:currency`, string): Three-letter ISO currency code for the payment.
- Unit Amount (`payment-settings:unit_amount`, integer): Amount in smallest currency unit (e.g., cents for USD).
- Product Name (`payment-settings:product_name`, string): Name of the product being sold.
- Cancel URL (`payment-settings:cancel_url`, string): URL to redirect to if the customer cancels.
- Success URL (`payment-settings:success_url`, string): URL to redirect to after successful payment.

## Steps

API calls use curl for standardization, but your language's SDK is the preferred way of expressing all API calls.

### 1. Set up product and pricing

Create a product with pricing information for the one-time payment.

Step parameter bindings (authored; not evaluated):

```
{
  "product_name": "${blueprint_params.payment-settings:product_name}",
  "unit_amount": "${blueprint_params.payment-settings:unit_amount}",
  "currency": "${blueprint_params.payment-settings:currency}"
}
```

Step outputs (reference as `${step.one-time-payment-with-checkout--setup-chapter:name}`):

```
[
  {
    "name": "create-product_default_price",
    "source": "${node.one-time-payment-with-checkout--setup-chapter--create-product:default_price}"
  }
]
```

#### 1.1 Create product and price

Node key: `one-time-payment-with-checkout--setup-chapter--create-product`

Create a product with pricing information for the one-time payment.

Request key: `create-product-request`

```
POST /v1/products
  -d '{"name":"${params:product_name}","default_price_data":{"currency":"${params:currency}","unit_amount":"${params:unit_amount}"}}'
```

### 2. Complete checkout

Create a Checkout Session and complete the payment flow.

Step parameter bindings (authored; not evaluated):

```
{
  "success_url": "${blueprint_params.payment-settings:success_url}",
  "cancel_url": "${blueprint_params.payment-settings:cancel_url}",
  "create-product_default_price": "${step.one-time-payment-with-checkout--setup-chapter:create-product_default_price}"
}
```

Step outputs (reference as `${step.one-time-payment-with-checkout--checkout-chapter:name}`):

```
[
  {
    "name": "create-checkout-session_id",
    "source": "${node.one-time-payment-with-checkout--checkout-chapter--create-checkout-session:id}"
  }
]
```

#### 2.1 Create Checkout Session

Node key: `one-time-payment-with-checkout--checkout-chapter--create-checkout-session`

Create a Checkout Session for a one-time payment.

Request key: `create-checkout-session-request`

```
POST /v1/checkout/sessions
  -d '{"ui_mode":"hosted_page","line_items":[{"price":"${params:create-product_default_price}","quantity":1}],"mode":"payment","success_url":"${params:success_url}","cancel_url":"${params:cancel_url}"}'
```

#### 2.2 Complete checkout

Node key: `one-time-payment-with-checkout--checkout-chapter--complete-checkout`

Direct the customer to the Checkout Session URL to complete the payment.

Open the Checkout Session URL returned from the create-checkout-session request. The customer will enter their payment details and complete the purchase. Upon success, they will be redirected to the success_url.

Complete checkout

Redirect your user to the following URL: `${node.one-time-payment-with-checkout--checkout-chapter--create-checkout-session:url}`. It is short-lived. Long-lived links, like those included in emails, should go to an endpoint you control; create a fresh redirect link there on demand.

### 3. Handle webhook events

Listen for webhook events to confirm the payment was successful.

Step parameter bindings (authored; not evaluated):

```
{
  "create-checkout-session_id": "${step.one-time-payment-with-checkout--checkout-chapter:create-checkout-session_id}"
}
```

#### 3.1 Wait for checkout.session.completed event

Node key: `one-time-payment-with-checkout--webhook-chapter--handle-checkout-completed`

Listen for the checkout.session.completed webhook event to confirm that the payment was successful and fulfill the order.

- Event: `checkout.session.completed`

Event matching requirements:

```
{
  "objectId": "${params:create-checkout-session_id}",
  "eventPayloadType": "snapshot"
}
```

Make sure to verify events came from Stripe; our SDKs can do it easily with a webhook signing key.

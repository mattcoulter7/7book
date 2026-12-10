import Stripe from "stripe";
import { BookError } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { hosted, grantCredit, lockBilling, creditPriceCents, reverseAllowance, termsVersion } from "./credits";
import { notify } from "./notifications";
import { readyToPublishPolicies } from "./hosted-policy";

type Kind = "pack";
type Price = { price_id: string; kind: Kind; amount: number; credits: number; currency: "aud"; livemode: boolean };
type Inbox = { account: string; livemode: boolean; event_id: string; event_type: string; object_id: string; lease: string; attempts: number };
type Order = { id: string; owner: string; kind: Kind; price_id: string; checkout_session: string | null; state: string; created_at: Date };
export class StripeMismatch extends Error {}

const supported = new Set([
  "checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "charge.refunded", "charge.dispute.created", "charge.dispute.closed", "refund.created", "refund.updated",
]);
const stripeOrigin = () => process.env.APP_ORIGIN ?? "http://7book.localhost:8080";
const live = process.env.STRIPE_MODE === "live";
const accountId = () => process.env.STRIPE_ACCOUNT_ID ?? "";
const stripeKey = () => process.env.STRIPE_SECRET_KEY ?? "";
const webhookSecret = () => process.env.STRIPE_WEBHOOK_SECRET ?? "";

function stripeConfigured() {
  const mode = live ? "live" : "test";
  return hosted && /^acct_[a-zA-Z0-9]+$/u.test(accountId()) && new RegExp(`^(sk|rk)_${mode}_`, "u").test(stripeKey())
    && webhookSecret().startsWith("whsec_")
    && (!live || (process.env.HOSTED_LIVE_APPROVED === "1" && Boolean(termsVersion) && stripeOrigin().startsWith("https://")
      && Boolean(process.env.HOSTED_OPERATOR_NAME && process.env.HOSTED_SUPPORT_EMAIL && process.env.HOSTED_LEGAL_EMAIL
        && process.env.HOSTED_OPERATOR_ABN && process.env.HOSTED_UNIT_ECONOMICS_APPROVED === "1") && readyToPublishPolicies()));
}

export function checkoutOptions() {
  const pack = process.env.STRIPE_PACK_PRICE_ID;
  const credits = Number(process.env.STRIPE_PACK_CREDITS);
  if (!stripeConfigured() || !pack?.startsWith("price_") || process.env.STRIPE_PACK_APPROVED !== "1" ||
      !Number.isSafeInteger(credits) || credits < 4 || credits * creditPriceCents > 99_999_999) return null;
  return { price_id: pack, kind: "pack" as const, amount: credits * creditPriceCents, credits, currency: "aud" as const, livemode: live };
}
let client: Stripe | undefined;
let verifiedStripeAccount: Promise<void> | undefined;
function stripe() {
  if (!stripeConfigured()) throw new BookError("BILLING_UNAVAILABLE", "Payments are currently unavailable.", 503);
  return client ??= new Stripe(stripeKey(), {
    apiVersion: Stripe.API_VERSION, timeout: 15_000, maxNetworkRetries: 1, appInfo: { name: "7book" },
  });
}

function verifyStripeAccount(api: Stripe) {
  return verifiedStripeAccount ??= api.accounts.retrieveCurrent().then((result) => {
    if (result.id !== accountId() || (live && result.country !== "AU")) throw new StripeMismatch("stripe account");
  }).catch((error: unknown) => {
    verifiedStripeAccount = undefined;
    throw error;
  });
}

function reference(object: { id: string } | string | null | undefined) {
  return typeof object === "string" ? object : object?.id ?? null;
}

function date(seconds: number) { return new Date(seconds * 1000); }

async function catalog(tx: Tx, price: Price) {
  await tx.query(`INSERT INTO plan_catalog_version(price_id,livemode,kind,currency,amount,credits)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
  [price.price_id, price.livemode, price.kind, price.currency, price.amount, price.credits]);
  const { rows: [saved] } = await tx.query<Price>("SELECT * FROM plan_catalog_version WHERE price_id=$1", [price.price_id]);
  if (!saved || saved.livemode !== price.livemode || saved.kind !== price.kind || saved.amount !== price.amount || saved.credits !== price.credits)
    throw new StripeMismatch("catalog");
}

async function knownPrice(tx: Tx, id: string | null, kind: Kind) {
  const { rows: [price] } = await tx.query<Price>("SELECT * FROM plan_catalog_version WHERE price_id=$1 AND kind=$2 AND livemode=$3",
    [id, kind, live]);
  if (!price) throw new StripeMismatch("price");
  return price;
}

export async function verifiedCheckout(owner: string, accepted: string) {
  const api = stripe();
  const price = checkoutOptions();
  if (!price || !termsVersion || accepted !== termsVersion) throw new BookError("CHECKOUT_UNAVAILABLE", "Review the current terms before continuing.", 409);
  await verifyStripeAccount(api);
  const remote = await api.prices.retrieve(price.price_id);
  if (!remote.active || remote.livemode !== live || remote.currency !== price.currency || remote.unit_amount !== price.amount ||
      remote.type !== "one_time")
    throw new StripeMismatch("catalog configuration");
  const prepared = await transaction(async (tx) => {
    const account = await lockBilling(tx, owner);
    if (account.frozen || account.inactive_at || (await tx.query(`SELECT 1 FROM account_data_request
      WHERE owner=$1 AND kind='close' AND state='requested'`, [owner])).rowCount)
      throw new BookError("BILLING_RESTRICTED", "Contact support to review this account.", 409);
    const { rows: [profile] } = await tx.query<{ verified_email: string }>(
      "SELECT verified_email FROM app_profile WHERE id=$1 AND enabled AND verified_email IS NOT NULL", [owner]);
    if (!profile) throw new BookError("VERIFY_ACCOUNT", "Verify your email to continue.", 403);
    await catalog(tx, price);
    await tx.query("INSERT INTO policy_acceptance(owner,version) VALUES ($1,$2) ON CONFLICT DO NOTHING", [owner, accepted]);
    const { rows: [order] } = await tx.query<Order>(`INSERT INTO purchase_order(owner,price_id,kind) VALUES ($1,$2,$3)
      ON CONFLICT(owner,kind) WHERE state='pending' DO UPDATE SET owner=excluded.owner RETURNING *`, [owner, price.price_id, price.kind]);
    if (order.price_id !== price.price_id) throw new BookError("CHECKOUT_PENDING", "An earlier checkout is still open. Try again later.", 409);
    return { customer: account.stripe_customer, email: profile.verified_email, order };
  });
  let customer = prepared.customer;
  if (!customer) {
    customer = (await api.customers.create({ email: prepared.email, metadata: { owner } },
      { idempotencyKey: `7book:${live}:customer:${owner}` })).id;
    await transaction(async (tx) => {
      const account = await lockBilling(tx, owner);
      if (account.stripe_customer && account.stripe_customer !== customer) throw new StripeMismatch("customer");
      await tx.query("UPDATE billing_account SET stripe_customer=$2 WHERE owner=$1", [owner, customer]);
    });
  }
  const existing = prepared.order.checkout_session;
  if (existing) {
    const session = await api.checkout.sessions.retrieve(existing);
    if (session.status === "open" && session.url) return session.url;
    if (session.status === "expired") {
      await transaction((tx) => applyCheckout(tx, session));
      throw new BookError("CHECKOUT_EXPIRED", "The earlier checkout expired. You can start a new one.", 409);
    }
    throw new BookError("CHECKOUT_PENDING", "We are checking your payment. Refresh Billing & credits in a moment.", 409);
  }
  if (Date.now() - prepared.order.created_at.getTime() > 23 * 3600 * 1000)
    throw new BookError("CHECKOUT_PENDING", "Contact support to review the previous checkout.", 409);
  const order = prepared.order.id;
  const session = await api.checkout.sessions.create({
    mode: "payment", adaptive_pricing: { enabled: false }, customer, line_items: [{ price: price.price_id, quantity: 1 }],
    client_reference_id: order, metadata: { order },
    payment_intent_data: { metadata: { order } },
    success_url: stripeOrigin() + "/billing?checkout=received&order=" + order,
    cancel_url: stripeOrigin() + "/billing?checkout=canceled",
    billing_address_collection: "required",
  }, { idempotencyKey: "7book:checkout:" + order });
  await pool.query("UPDATE purchase_order SET checkout_session=$2 WHERE id=$1 AND (checkout_session IS NULL OR checkout_session=$2)", [order, session.id]);
  if (!session.url) throw new StripeMismatch("checkout URL");
  return session.url;
}

export async function checkoutProgress(owner: string, id: string) {
  const { rows: [order] } = await pool.query<{ state: string }>(
    "SELECT state FROM purchase_order WHERE owner=$1 AND id=$2", [owner, id]);
  return order?.state ?? null;
}

export async function acceptStripeWebhook(body: Buffer, signature: string) {
  const api = stripe();
  const event = api.webhooks.constructEvent(body, signature, webhookSecret(), 300);
  if (event.livemode !== live || (event.account && event.account !== accountId()) || event.context ||
    (event.api_version && event.api_version !== Stripe.API_VERSION)) throw new StripeMismatch("webhook environment");
  if (!supported.has(event.type)) return;
  const object = event.data.object as { id?: string; livemode?: boolean };
  if (!object.id || (typeof object.livemode === "boolean" && object.livemode !== live)) throw new StripeMismatch("webhook object");
  await pool.query(`INSERT INTO stripe_event_inbox(account,livemode,event_id,event_type,object_id)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [accountId(), live, event.id, event.type, object.id]);
}

async function ownerForCustomer(tx: Tx, customer: string | null) {
  const { rows: [account] } = await tx.query<{ owner: string }>("SELECT owner FROM billing_account WHERE stripe_customer=$1", [customer]);
  if (!account) throw new StripeMismatch("unknown customer");
  await lockBilling(tx, account.owner);
  return account.owner;
}

async function applyCheckout(tx: Tx, session: Stripe.Checkout.Session, item?: Stripe.LineItem) {
  const owner = await ownerForCustomer(tx, reference(session.customer));
  const orderId = session.metadata?.order;
  if (!orderId || !/^[0-9a-f-]{36}$/iu.test(orderId)) throw new StripeMismatch("order metadata");
  const { rows: [order] } = await tx.query<Order>("SELECT * FROM purchase_order WHERE id=$1 AND owner=$2 FOR UPDATE", [orderId, owner]);
  if (!order || order.kind !== "pack" || session.livemode !== live || session.client_reference_id !== order.id ||
    (order.checkout_session && order.checkout_session !== session.id)) throw new StripeMismatch("checkout owner");
  const price = await knownPrice(tx, order.price_id, order.kind);
  if (session.mode !== "payment" || (session.currency && session.currency !== price.currency))
    throw new StripeMismatch("checkout mode");
  if (session.status === "expired") {
    if (order.state === "pending") await tx.query("UPDATE purchase_order SET state='closed',checkout_session=$2 WHERE id=$1", [order.id, session.id]);
    return;
  }
  if (!item || item.price?.id !== price.price_id || item.quantity !== 1 || item.amount_subtotal !== price.amount ||
    item.price.currency !== "aud" || session.currency !== "aud" || session.amount_total !== price.amount) throw new StripeMismatch("checkout item");
  if (order.state === "refunded") return;
  if (session.payment_status !== "paid") {
    await tx.query("UPDATE purchase_order SET checkout_session=$2 WHERE id=$1 AND checkout_session IS NULL", [order.id, session.id]);
    return;
  }
  const payment = reference(session.payment_intent);
  if (!payment) throw new StripeMismatch("pack payment");
  const granted = await grantCredit(tx, owner, "pack", "pack:" + payment, price.credits, date(session.created), null);
  if (granted) await notify(tx, owner, "payment", "payment:" + payment, { amount: price.amount, currency: price.currency, reference: payment });
  await tx.query(`UPDATE purchase_order SET
    state='paid',payment_intent=$2,checkout_session=$3 WHERE id=$1`, [order.id, payment, session.id]);
}

async function applyRefund(tx: Tx, charge: Stripe.Charge, dispute: Stripe.Dispute | null, observed: Date) {
  const owner = await ownerForCustomer(tx, reference(charge.customer));
  const payment = reference(charge.payment_intent);
  const { rows: [order] } = await tx.query<Order>("SELECT * FROM purchase_order WHERE payment_intent=$1 AND owner=$2 AND kind='pack' FOR UPDATE", [payment, owner]);
  if (charge.livemode !== live || charge.currency !== "aud" || charge.amount_refunded > charge.amount) throw new StripeMismatch("refund");
  if (order) {
    const price = await knownPrice(tx, order.price_id, "pack");
    if (charge.amount !== price.amount) throw new StripeMismatch("refund amount");
    await reverseAllowance(tx, owner, "pack:" + payment, charge.id + ":" + charge.amount_refunded,
      Math.ceil(price.credits * charge.amount_refunded / price.amount));
    if (charge.refunded) await tx.query("UPDATE purchase_order SET state='refunded' WHERE id=$1", [order.id]);
  } else if (charge.amount_refunded > 0 && payment) {
    // A refund can arrive before its pack order settles. Revisit it after the payment event.
    const { rows: [invoice] } = await tx.query<{ lot_source: string; amount: number; credits: number }>(
      "SELECT lot_source,amount,credits FROM billing_payment WHERE owner=$1 AND payment_intent=$2", [owner, payment]);
    if (invoice) {
      if (charge.amount !== invoice.amount) throw new StripeMismatch("invoice refund amount");
      await reverseAllowance(tx, owner, invoice.lot_source, charge.id + ":" + charge.amount_refunded,
        Math.ceil(invoice.credits * charge.amount_refunded / invoice.amount));
    } else {
      throw new Error("refund awaiting verified payment");
    }
  }
  if (dispute) {
    if (dispute.livemode !== live || reference(dispute.charge) !== charge.id) throw new StripeMismatch("dispute");
    await tx.query(`INSERT INTO billing_dispute(dispute,owner,status,observed_at) VALUES ($1,$2,$3,$4)
      ON CONFLICT(dispute) DO UPDATE SET status=excluded.status,observed_at=excluded.observed_at
      WHERE billing_dispute.owner=excluded.owner AND billing_dispute.observed_at<=excluded.observed_at`,
    [dispute.id, owner, dispute.status, observed]);
    await notify(tx, owner, "dispute", `dispute:${dispute.id}:${dispute.status}`);
  }
  if (charge.amount_refunded > 0) await notify(tx, owner, "refund", `refund:${charge.id}:${charge.amount_refunded}`,
    { amount: charge.amount_refunded, currency: "aud", reference: charge.id });
}

async function checkoutEffect(api: Stripe, session: Stripe.Checkout.Session, paymentFailed = false) {
  const items = session.status === "expired" ? [] : (await api.checkout.sessions.listLineItems(session.id, { limit: 2 })).data;
  if (items.length > 1) throw new StripeMismatch("checkout lines");
  const observed = new Date();
  let charge: Stripe.Charge | null = null;
  let dispute: Stripe.Dispute | null = null;
  if (session.mode === "payment" && session.payment_status === "paid") {
    const intent = reference(session.payment_intent);
    if (!intent) throw new StripeMismatch("pack payment");
    const payment = await api.paymentIntents.retrieve(intent, { expand: ["latest_charge"] });
    const current = payment.latest_charge;
    if (payment.status !== "succeeded" || !current || typeof current === "string") throw new Error("payment awaiting charge confirmation");
    if (!current.paid || current.livemode !== live || current.currency !== "aud" || current.amount !== session.amount_total ||
      reference(current.payment_intent) !== intent || reference(current.customer) !== reference(session.customer)) {
      throw new StripeMismatch("payment charge");
    }
    charge = current;
    if (charge.disputed) {
      dispute = (await api.disputes.list({ charge: charge.id, limit: 1 })).data[0] ?? null;
      if (!dispute) throw new Error("payment awaiting dispute confirmation");
    }
  }
  return async (tx: Tx) => {
    await applyCheckout(tx, session, items[0]);
    if (charge && (charge.amount_refunded || dispute)) await applyRefund(tx, charge, dispute, observed);
    if (paymentFailed && session.payment_status !== "paid") {
      const owner = await ownerForCustomer(tx, reference(session.customer));
      await tx.query("UPDATE purchase_order SET state='closed' WHERE owner=$1 AND checkout_session=$2 AND state='pending'", [owner, session.id]);
      await notify(tx, owner, "payment_issue", "checkout-failed:" + session.id);
    }
  };
}

async function readStripeEvent(api: Stripe, entry: Inbox) {
  const type = entry.event_type;
  if (type.startsWith("checkout.session.")) {
    const session = await api.checkout.sessions.retrieve(entry.object_id);
    return checkoutEffect(api, session, type === "checkout.session.async_payment_failed");
  }
  let chargeId: string | null = entry.object_id;
  const started = new Date();
  const dispute = type.startsWith("charge.dispute.") ? await api.disputes.retrieve(entry.object_id) : null;
  if (type.startsWith("refund.")) chargeId = reference((await api.refunds.retrieve(entry.object_id)).charge);
  if (dispute) chargeId = reference(dispute.charge);
  if (!chargeId) throw new StripeMismatch("charge reference");
  const charge = await api.charges.retrieve(chargeId);
  return (tx: Tx) => applyRefund(tx, charge, dispute, started);
}

export async function processStripeInbox(apiOverride?: Stripe) {
  if (!stripeConfigured()) return;
  const api = apiOverride ?? stripe();
  const { rows: [entry] } = await pool.query<Inbox>(`UPDATE stripe_event_inbox SET attempts=attempts+1,
    lease=gen_random_uuid(),lease_until=now()+interval '2 minutes' WHERE (account,livemode,event_id)=(
      SELECT account,livemode,event_id FROM stripe_event_inbox WHERE account=$1 AND livemode=$2 AND state='pending'
      AND available_at<=now() AND (lease_until IS NULL OR lease_until<now()) ORDER BY received_at LIMIT 1 FOR UPDATE SKIP LOCKED
    ) RETURNING *`, [accountId(), live]);
  if (!entry) return;
  try {
    if (!apiOverride) await verifyStripeAccount(api);
    const apply = await readStripeEvent(api, entry);
    await transaction(async (tx) => {
      if (!(await tx.query("SELECT 1 FROM stripe_event_inbox WHERE account=$1 AND livemode=$2 AND event_id=$3 AND lease=$4 FOR UPDATE",
        [entry.account, entry.livemode, entry.event_id, entry.lease])).rowCount) return;
      await apply(tx);
      await tx.query("UPDATE stripe_event_inbox SET state='done',lease=NULL,lease_until=NULL WHERE account=$1 AND livemode=$2 AND event_id=$3",
        [entry.account, entry.livemode, entry.event_id]);
    });
  } catch (error) {
    const permanent = error instanceof StripeMismatch || entry.attempts >= 12;
    await pool.query(`UPDATE stripe_event_inbox SET state=$5,lease=NULL,lease_until=NULL,error_code=$6,
      available_at=now()+($7::int*interval '1 second') WHERE account=$1 AND livemode=$2 AND event_id=$3 AND lease=$4`,
    [entry.account, entry.livemode, entry.event_id, entry.lease, permanent ? "dead" : "pending",
      error instanceof StripeMismatch ? error.message : "temporary", Math.min(3600, 15 * 2 ** entry.attempts) + Math.floor(Math.random() * 15)]);
    if (permanent) console.warn("Stripe event needs review", entry.event_type, entry.event_id);
  }
}

export async function reconcileStripeBilling() {
  if (!stripeConfigured()) return;
  const api = stripe();
  const { rows: [account] } = await pool.query<{ owner: string; stripe_customer: string; reconcile_lease: string }>(`
    UPDATE billing_account SET reconcile_at=now()+interval '12 minutes',reconcile_lease=gen_random_uuid()
    WHERE owner=(SELECT owner FROM billing_account WHERE stripe_customer IS NOT NULL AND reconcile_at<=now()
      ORDER BY reconcile_at,owner LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING owner,stripe_customer,reconcile_lease`);
  if (!account) return;
  try {
    await verifyStripeAccount(api);
    const apply = (effect: (tx: Tx) => Promise<unknown>) => transaction(async (tx) => {
      await lockBilling(tx, account.owner);
      if ((await tx.query("SELECT 1 FROM billing_account WHERE owner=$1 AND reconcile_lease=$2",
        [account.owner, account.reconcile_lease])).rowCount) await effect(tx);
    });
    const { rows: orders } = await pool.query<{ checkout_session: string }>(`SELECT checkout_session FROM purchase_order o
      JOIN plan_catalog_version p ON p.price_id=o.price_id WHERE o.owner=$1 AND o.state='pending'
        AND o.checkout_session IS NOT NULL AND p.livemode=$2 ORDER BY o.created_at LIMIT 10`, [account.owner, live]);
    for (const order of orders) {
      const session = await api.checkout.sessions.retrieve(order.checkout_session);
      if (reference(session.customer) !== account.stripe_customer || session.livemode !== live) throw new StripeMismatch("reconciliation checkout");
      if (session.status === "open") continue;
      await apply(await checkoutEffect(api, session));
    }
    await pool.query("UPDATE billing_account SET reconcile_at=now()+interval '1 day',reconcile_lease=NULL WHERE owner=$1 AND reconcile_lease=$2",
      [account.owner, account.reconcile_lease]);
  } catch (error) {
    await pool.query("UPDATE billing_account SET reconcile_at=now()+interval '1 hour',reconcile_lease=NULL WHERE owner=$1 AND reconcile_lease=$2",
      [account.owner, account.reconcile_lease]);
    console.warn("Stripe reconciliation needs attention", error instanceof StripeMismatch ? error.message : "temporary");
  }
}

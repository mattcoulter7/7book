import Stripe from "stripe";
import { BookError } from "@7book/contracts";
import { acceptStripeWebhook, StripeMismatch } from "@7book/domain/stripe-billing";

export const runtime = "nodejs";
const maxWebhookBytes = 512 * 1024;

export async function POST(request: Request) {
  const signature = request.headers.get("stripe-signature");
  if (!signature || !request.body) return new Response(null, { status: 400 });
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      received += chunk.value.byteLength;
      if (received > maxWebhookBytes) {
        await reader.cancel();
        return new Response(null, { status: 413 });
      }
      chunks.push(chunk.value);
    }
    await acceptStripeWebhook(Buffer.concat(chunks, received), signature);
    return new Response(null, { status: 204 });
  } catch (error) {
    if (error instanceof Stripe.errors.StripeSignatureVerificationError || error instanceof SyntaxError)
      return new Response(null, { status: 400 });
    if (error instanceof BookError) return new Response(null, { status: error.status });
    return new Response(null, { status: error instanceof StripeMismatch ? 400 : 503 });
  }
}

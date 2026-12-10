"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { BookError } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { verifiedCheckout } from "@7book/domain/stripe-billing";

export async function beginCheckout(form: FormData) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const terms = form.get("accept");
  if (typeof terms !== "string") redirect("/billing?checkout=terms");
  let url: string;
  try { url = await verifiedCheckout(user.id, terms); }
  catch (error) {
    if (!(error instanceof BookError)) console.warn("Checkout could not start", error instanceof Error ? error.name : "Error");
    redirect("/billing?checkout=" + (error instanceof BookError && error.code === "CHECKOUT_PENDING" ? "pending" : "unavailable"));
  }
  redirect(url);
}


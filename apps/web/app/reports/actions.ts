"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { requireAccount } from "@7book/domain/auth";
import { assessmentModel, assessmentPrice, backfillAssessmentCosts, saveAssessmentPrice } from "@7book/domain/assessment-cost";
import { approveUploadReview, discardAwaitingUpload, finishPartialUpload } from "@7book/domain/upload-review";
import { v2Owner } from "@7book/domain/photo-placement";
import { pool } from "@7book/db";

export async function savePrice(form: FormData) {
  const user = await requireAccount(await headers());
  if (!user.is_owner && await v2Owner(pool, user.id)) throw new BookError("ACCOUNT_REQUIRED", "Assessment prices are managed by the service owner.", 403);
  const batch = id.safeParse(form.get("batch")).data;
  const path = "/reports" + (batch ? "?batch=" + batch : "");
  const input = form.get("input");
  const output = form.get("output");
  const price = assessmentPrice.safeParse({ currency: form.get("currency"),
    inputRate: input === "" || input === null ? NaN : Number(input),
    outputRate: output === "" || output === null ? NaN : Number(output) });
  if (!price.success || form.get("model") !== assessmentModel) redirect(path + (batch ? "&" : "?") + "notice=price");
  await saveAssessmentPrice(user.id, price.data);
  revalidatePath("/reports");
  redirect(path);
}

export async function approveBatch(form: FormData) {
  const user = await requireAccount(await headers());
  const batch = id.parse(form.get("batch"));
  const quote = z.string().regex(/^[0-9a-f]{64}$/u).parse(form.get("quote"));
  try {
    await approveUploadReview(user.id, batch, quote);
  } catch (error) {
    if (error instanceof BookError && error.code === "UPLOAD_QUOTE_CHANGED") redirect("/reports?batch=" + batch + "&notice=changed");
    throw error;
  }
  revalidatePath("/photos");
  revalidatePath("/reports");
  redirect("/reports?batch=" + batch + "&notice=approved");
}

export async function discardBatch(form: FormData) {
  const user = await requireAccount(await headers());
  const batch = id.parse(form.get("batch"));
  const quote = z.string().regex(/^[0-9a-f]{64}$/u).parse(form.get("quote"));
  try {
    await discardAwaitingUpload(user.id, batch, quote);
  } catch (error) {
    if (error instanceof BookError && error.code === "UPLOAD_QUOTE_CHANGED") redirect("/reports?batch=" + batch + "&notice=changed");
    throw error;
  }
  revalidatePath("/photos");
  revalidatePath("/reports");
  redirect("/reports?batch=" + batch + "&notice=discarded");
}

export async function continuePartialUpload(form: FormData) {
  const user = await requireAccount(await headers());
  const batch = id.parse(form.get("batch"));
  try { await finishPartialUpload(user.id, batch); }
  catch (error) {
    if (error instanceof BookError && error.code === "UPLOAD_CHANGED") redirect("/reports?batch=" + batch + "&notice=changed");
    throw error;
  }
  revalidatePath("/photos");
  redirect("/reports?batch=" + batch);
}

export async function recalculateCosts() {
  const user = await requireAccount(await headers());
  if (!user.is_owner && await v2Owner(pool, user.id)) throw new BookError("ACCOUNT_REQUIRED", "Assessment prices are managed by the service owner.", 403);
  await backfillAssessmentCosts(user.id);
  redirect("/reports?period=all&notice=recalculated");
}

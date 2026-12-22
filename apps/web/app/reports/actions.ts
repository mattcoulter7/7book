"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { requireAccount } from "@7book/domain/auth";
import { assessmentModel, assessmentPrice, backfillAssessmentCosts, saveAssessmentPrice } from "@7book/domain/assessment-cost";
import { approveUploadReview, discardAwaitingUpload, finishPartialUpload } from "@7book/domain/upload-review";
import { pool } from "@7book/db";
import {serviceReturn} from "../service-return";

function reportActionPath(form:FormData,batch?:string,notice?:string){
  const input=form.get("reportPath");
  const safe=serviceReturn(typeof input==="string"?input:undefined,"/reports");
  const url=new URL(safe,"https://return.7book.invalid");
  const params=new URLSearchParams();
  if(url.pathname==="/reports"){
    for(const key of ["period","from","through","uploads","downloads","imports"]){
      const value=url.searchParams.get(key);if(value!==null)params.set(key,value);
    }
    const parent=serviceReturn(url.searchParams.get("return")??undefined,"");
    if(parent==="/help"||parent.startsWith("/help?")||parent.startsWith("/help#"))params.set("return",parent);
  }
  if(batch)params.set("batch",batch);
  if(notice)params.set("notice",notice);
  return "/reports"+(params.size?"?"+params:"");
}

export async function savePrice(form: FormData) {
  const user = await requireAccount(await headers());
  if (!user.is_owner) throw new BookError("ACCOUNT_REQUIRED", "Assessment prices are managed by the service owner.", 403);
  const batch = id.safeParse(form.get("batch")).data;
  const path=reportActionPath(form,batch);
  const input = form.get("input");
  const output = form.get("output");
  const price = assessmentPrice.safeParse({ currency: form.get("currency"),
    inputRate: input === "" || input === null ? NaN : Number(input),
    outputRate: output === "" || output === null ? NaN : Number(output) });
  if (!price.success || form.get("model") !== assessmentModel) redirect(reportActionPath(form,batch,"price"));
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
    if (error instanceof BookError && error.code === "UPLOAD_QUOTE_CHANGED") redirect(reportActionPath(form,batch,"changed"));
    throw error;
  }
  revalidatePath("/photos");
  revalidatePath("/reports");
  redirect(reportActionPath(form,batch,"approved"));
}

export async function discardBatch(form: FormData) {
  const user = await requireAccount(await headers());
  const batch = id.parse(form.get("batch"));
  const quote = z.string().regex(/^[0-9a-f]{64}$/u).parse(form.get("quote"));
  try {
    await discardAwaitingUpload(user.id, batch, quote);
  } catch (error) {
    if (error instanceof BookError && error.code === "UPLOAD_QUOTE_CHANGED") redirect(reportActionPath(form,batch,"changed"));
    throw error;
  }
  revalidatePath("/photos");
  revalidatePath("/reports");
  redirect(reportActionPath(form,batch,"discarded"));
}

export async function continuePartialUpload(form: FormData) {
  const user = await requireAccount(await headers());
  const batch = id.parse(form.get("batch"));
  try { await finishPartialUpload(user.id, batch); }
  catch (error) {
    if (error instanceof BookError && error.code === "UPLOAD_CHANGED") redirect(reportActionPath(form,batch,"changed"));
    throw error;
  }
  revalidatePath("/photos");
  redirect(reportActionPath(form,batch));
}

export async function recalculateCosts(form:FormData) {
  const user = await requireAccount(await headers());
  if (!user.is_owner) throw new BookError("ACCOUNT_REQUIRED", "Assessment prices are managed by the service owner.", 403);
  await backfillAssessmentCosts(user.id);
  redirect(reportActionPath(form,undefined,"recalculated"));
}

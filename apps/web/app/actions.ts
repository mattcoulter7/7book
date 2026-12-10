"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { BookError } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { createProject, saveProfile } from "@7book/domain/projects";

export async function completeProfile(form: FormData) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  try {
    await saveProfile(user.id, { displayName: form.get("displayName"), timezone: form.get("timezone") });
  } catch (error) {
    if (error instanceof ZodError) redirect("/?profile=invalid");
    throw error;
  }
  redirect("/");
}

export async function makeBook(form: FormData) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  if (!user.onboarded) redirect("/");
  let id: string;
  try {
    id = await createProject(user.id, { title: form.get("title"), requestKey: form.get("requestKey") });
  } catch (error) {
    if (error instanceof ZodError || error instanceof BookError) redirect("/?project=invalid");
    throw error;
  }
  redirect("/projects/" + id);
}

"use server";

import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ZodError } from "zod";
import { BookError, id, timezone } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { archiveProject, createProject, saveProfile, saveProjectTimezone } from "@7book/domain/projects";

export async function completeProfile(form: FormData) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  const settings = form.get("settings") === "profile";
  try {
    await saveProfile(user.id, { displayName: form.get("displayName"), timezone: form.get("timezone") });
  } catch (error) {
    if (error instanceof ZodError) redirect(settings ? "/profile?profile=invalid" : "/?profile=invalid");
    throw error;
  }
  redirect(settings ? "/profile?profile=saved" : "/");
}

export async function changeProjectTimezone(projectId: string, form: FormData) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  const project = id.safeParse(projectId);
  if (!project.success) notFound();
  const path = "/projects/" + project.data;
  const selected = timezone.safeParse(form.get("timezone"));
  if (!selected.success) redirect(path + "?timezone=invalid");
  if (!await saveProjectTimezone(user.id, project.data, selected.data)) notFound();
  redirect(path + "?timezone=saved");
}

export async function makeBook(form: FormData) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  if (!user.onboarded) redirect("/");
  let id: string;
  try {
    id = await createProject(user.id, { title: form.get("title"), requestKey: form.get("requestKey"), timezone: form.get("timezone") ?? undefined });
  } catch (error) {
    if (error instanceof ZodError || error instanceof BookError) redirect("/?project=invalid");
    throw error;
  }
  redirect("/projects/" + id);
}

export async function changeBookArchive(projectId: string, archive: boolean) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  const project = id.safeParse(projectId);
  if (!project.success || !await archiveProject(user.id, project.data, archive)) notFound();
  redirect(archive ? "/?project=archived" : "/projects/" + project.data);
}

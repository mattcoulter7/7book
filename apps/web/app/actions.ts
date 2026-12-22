"use server";

import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { z, ZodError } from "zod";
import { BookError, id, ids, revision } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { archiveProject, archiveProjects, createProject, saveProfile } from "@7book/domain/projects";
import { serviceReturn } from "./service-return";

export async function completeProfile(form: FormData) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  const settings = form.get("settings") === "profile";
  const suppliedReturn = form.get("return");
  const returnPath = serviceReturn(typeof suppliedReturn === "string" ? suppliedReturn : undefined);
  const profilePath = (status: "invalid" | "saved") => `/profile?${new URLSearchParams({ profile: status, return: returnPath })}`;
  try {
    await saveProfile(user.id, { displayName: form.get("displayName") });
  } catch (error) {
    if (error instanceof ZodError) redirect(settings ? profilePath("invalid") : "/?profile=invalid");
    throw error;
  }
  redirect(settings ? profilePath("saved") : "/");
}

export async function makeBook(form: FormData) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  if (!user.onboarded) redirect("/");
  let id: string;
  try {
    id = await createProject(user.id, { title: form.get("title"), requestKey: form.get("requestKey") });
  } catch (error) {
    if (error instanceof ZodError) redirect("/?project=invalid");
    if (error instanceof BookError) redirect("/?project=" + encodeURIComponent(error.code));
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

const selectedBooks = z.union([
  z.object({ archive: ids }),
  z.object({ restore: z.array(z.object({ id, revision })).min(1).max(500) }),
]);

export async function changeSelectedBooks(input: unknown) {
  const user = await account(await headers());
  if (!user?.onboarded) return { error: "Sign in again to change your books." };
  const result = selectedBooks.safeParse(input);
  if (!result.success) return { error: "Choose up to 500 books at a time." };
  try {
    return { books: "archive" in result.data
      ? await archiveProjects(user.id, [...new Set(result.data.archive)])
      : await archiveProjects(user.id, result.data.restore.map((book) => book.id), result.data.restore) };
  } catch (error) {
    return { error: error instanceof BookError ? error.message : "Could not change your books. Try again." };
  }
}

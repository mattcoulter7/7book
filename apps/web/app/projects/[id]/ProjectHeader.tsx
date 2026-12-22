"use client";

import { BookOpen, Download, Grid2X2, Heart, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {safeProofReturn} from "./book-navigation";
import { useEffect, useId, useRef, useState } from "react";
import type { Recipient } from "@7book/domain/sharing";
import { useProjectPhotoCount } from "../../ProjectPhotoCount";
import { InlineBookTitle } from "./InlineMemory";
import { ShareProject } from "./ShareProject";
import styles from "./ProjectHeader.module.css";

type Destination = "photos" | "memories" | "book";
type Role = "owner" | "editor" | "viewer";

const tabs = [
  { destination: "photos", label: "Photos", Icon: Grid2X2 },
  { destination: "memories", label: "Memories", Icon: Heart },
  { destination: "book", label: "Book", Icon: BookOpen },
] as const;

function visibleDestination(view: Destination, search: URLSearchParams | ReturnType<typeof useSearchParams>, role: Role): Destination {
  // The inspection and place layers are in the proof URL so Back retains the
  // selected occurrence. Highlight the visible layer, within the caller's scope.
  if (view === "book" && search.get("place")) return role === "viewer" ? "book" : "memories";
  if (view === "book" && search.get("inspect") === "1" && role === "owner") return "photos";
  return view;
}

export function ProjectHeader({ project, title, revision, view, role, memories, pages, recipients, migrationReviewRequired, primary }: {
  project: string;
  title: string;
  revision: number;
  view: Destination;
  role: Role;
  memories?: number;
  pages?: number;
  recipients?: Recipient[];
  migrationReviewRequired?: boolean;
  primary?: string;
}) {
  const search = useSearchParams();
  const current = visibleDestination(view, search, role);
  const path = `/projects/${project}`;
  const [lastProof, setLastProof] = useState(`${path}?view=book`);
  const count = useProjectPhotoCount()?.snapshot.total;
  const details = useRef<HTMLDetailsElement>(null);
  const menu = useId();

  // Tab changes preserve the previous proof's exact occurrence. Store only
  // links for this project, never a previous site's URL or a permission token.
  const proofParams = new URLSearchParams({ view: "book" });
  for (const key of ["page", "photo", "side", "role", "frame", "revision", "zoom"] as const) {
    const value = search.get(key);
    if (value !== null) proofParams.set(key, value);
  }
  const accountReturn=role==="owner"?safeProofReturn(search.get("return")):undefined;
  if(accountReturn)proofParams.set("return",accountReturn);
  const proofLink = view === "book" ? `${path}?${proofParams}` : lastProof;
  const storageKey = `7book-proof-tab:${project}`;
  useEffect(() => {
    try {
      if (view === "book") {
        sessionStorage.setItem(storageKey, proofLink);
        setLastProof(proofLink);
      } else {
        const stored = sessionStorage.getItem(storageKey);
        if (stored?.startsWith(`${path}?view=book`)) setLastProof(stored);
      }
    } catch {}
  }, [view, path, proofLink, storageKey]);

  useEffect(() => {
    if (details.current) details.current.open = false;
  }, [current, search]);

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (details.current?.open && event.target instanceof Node && !details.current.contains(event.target)) details.current.open = false;
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || !details.current?.open) return;
      details.current.open = false;
      details.current.querySelector("summary")?.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", escape);
    };
  }, []);

  const returnParams = new URLSearchParams(search.toString());
  returnParams.set("view", view === "book" ? "book" : current);
  const placeDetails = `/place-details?${new URLSearchParams({ book: project, return: `${path}?${returnParams}` })}`;
  const downloadParams = new URLSearchParams(proofLink.split("?")[1]);
  downloadParams.set("download", "1");

  return <section className={`project-head ${styles.header}`} data-project-role={role} data-project-destination={current}>
    <div className={styles.identity}>
      <div className={styles.titleRow}>
        {role === "owner" ? <InlineBookTitle project={project} title={title} revision={revision} /> : <h1>{title}</h1>}
        {role === "owner" && <details className={`book-action-menu ${styles.actions}`} ref={details}
          onKeyDown={event => {
            if (event.key === "Escape" && !event.defaultPrevented && details.current?.open) {
              event.stopPropagation();
              details.current.open = false;
              details.current.querySelector("summary")?.focus();
            }
          }}>
          <summary aria-label="Book actions" aria-controls={menu} title="Book actions"><MoreHorizontal size={20} aria-hidden="true" /></summary>
          <div id={menu} className={styles.menu}>
            <ShareProject project={project} initial={recipients ?? []} />
            <Link className="quiet button" href={`${path}?view=photos#add-photos`} onClick={() => { if (details.current) details.current.open = false; }}>Add photos</Link>
            <Link className="quiet button" href={placeDetails}>Place details</Link>
          </div>
        </details>}
      </div>
      {role !== "owner" ? <p className={`summary ${styles.role}`}>
        {migrationReviewRequired ? "Shared with you. The owner is reviewing an update." : `Shared with you · Can ${role === "editor" ? "edit" : "view"}`}
      </p> : current === "book" && memories !== undefined && pages !== undefined && <p className={`summary ${styles.bookSummary}`}>
        {memories} {memories === 1 ? "memory" : "memories"} · {pages} {pages === 1 ? "page" : "pages"}
      </p>}
    </div>
    {role !== "viewer" && <nav className={`project-tabs ${styles.tabs}`} aria-label="Book workspace">
      {tabs.filter(({ destination }) => role === "owner" || destination !== "photos").map(({ destination, label, Icon }) =>
        <Link key={destination} href={destination === "book" ? proofLink : `${path}?view=${destination}`}
          aria-current={current === destination ? "page" : undefined}
          data-project-photo-count={destination === "photos" ? count : undefined}>
          <Icon size={18} aria-hidden="true" />{label}
        </Link>)}
    </nav>}
    {primary && role === "owner" && <div className={`proof-primary ${styles.primary}`}>
      <Link className="button coral" href={`${path}?${downloadParams}`}><Download size={18} aria-hidden="true" />{primary}</Link>
    </div>}
  </section>;
}

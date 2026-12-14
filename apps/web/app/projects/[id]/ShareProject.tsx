"use client";

import { Share2, X } from "lucide-react";
import { useRef, useState } from "react";
import type { Recipient, ShareRole } from "@7book/domain/sharing";
import { workspaceRequest } from "./workspace-client";

export function ShareProject({ project, initial }: { project: string; initial: Recipient[] }) {
  const [open, setOpen] = useState(false);
  const [recipients, setRecipients] = useState(initial);
  const [candidate, setCandidate] = useState<{ person: Omit<Recipient, "role">; email: string } | null>(null);
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  function close() { sequence.current++; setBusy(false); setOpen(false); setCandidate(null); setMessage(""); trigger.current?.focus(); }

  async function send(input: { op: "find"; email: string } | { op: "grant"; email: string; viewer: string; role: ShareRole }
    | { op: "role"; viewer: string; role: ShareRole } | { op: "revoke"; viewer: string }) {
    const request = ++sequence.current;
    setBusy(true);
    setMessage("");
    try {
      const result = await workspaceRequest(project, { type: "sharing", input });
      if (result.recipients) setRecipients(result.recipients);
      if (request !== sequence.current) return;
      if (input.op === "find") {
        setCandidate(result.candidate && { person: result.candidate, email: input.email });
        if (!result.candidate) setMessage("No matching account. Check the email address they used to sign in.");
      } else {
        setCandidate(null);
        setMessage(input.op === "revoke" ? "Access removed." : input.op === "role" ? "Access updated." : result.candidate
          ? `This person can now ${input.role} the book.` : "Search for the person again.");
      }
    } catch (error) { if (request === sequence.current) setMessage(error instanceof Error ? error.message : "Could not update sharing."); }
    finally { if (request === sequence.current) setBusy(false); }
  }

  return <div className="project-share" onKeyDown={(event) => { if (event.key === "Escape" && open) { event.stopPropagation(); close(); } }}>
    <button ref={trigger} type="button" className="quiet" aria-expanded={open} aria-controls={open ? "project-sharing" : undefined}
      onClick={() => open ? close() : setOpen(true)}><Share2 size={17} aria-hidden="true" /> Share</button>
    {open && <section id="project-sharing" className="panel project-share-panel" aria-label="Share this book">
      <p>Viewers can see this book and its photos. Editors can also change memories, picks and the book layout.</p>
      <form onSubmit={(event) => { event.preventDefault(); setCandidate(null); void send({ op: "find", email }); }}>
        <label>Find by sign-in email<input type="email" maxLength={254} value={email} required disabled={busy}
          onChange={(event) => { setEmail(event.target.value); setCandidate(null); setMessage(""); }} /></label>
        <button type="submit" disabled={busy}>Find person</button>
      </form>
      {candidate && <div className="photo-actions"><span>{candidate.person.name}</span>
        {recipients.some(({ id }) => id === candidate.person.id) ? <span>Already has access</span>
          : (["view", "edit"] as const).map((role) => <button key={role} type="button" className="quiet" disabled={busy}
            onClick={() => void send({ op: "grant", email: candidate.email, viewer: candidate.person.id, role })}>Give {role} access</button>)}</div>}
      {!!recipients.length && <ul className="activity-list">{recipients.map((person) => <li key={person.id}><span>{person.name}</span>
        <select value={person.role} aria-label={`Access for ${person.name}`} disabled={busy}
          onChange={(event) => void send({ op: "role", viewer: person.id, role: event.target.value === "edit" ? "edit" : "view" })}>
          <option value="view">Can view</option><option value="edit">Can edit</option>
        </select>
        <button type="button" className="icon-button" disabled={busy} aria-label={`Remove access for ${person.name}`} title="Remove access"
          onClick={() => { trigger.current?.focus({ preventScroll: true }); void send({ op: "revoke", viewer: person.id }); }}><X size={18} /></button></li>)}</ul>}
      {message && <p role="status">{message}</p>}
    </section>}
  </div>;
}

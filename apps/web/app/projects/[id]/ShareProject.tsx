"use client";

import { Share2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { Recipient, ShareRole } from "@7book/domain/sharing";
import { workspaceRequest } from "./workspace-client";

type Person = Omit<Recipient, "role">;

export function ShareProject({ project, initial }: { project: string; initial: Recipient[] }) {
  const [open, setOpen] = useState(false);
  const [recipients, setRecipients] = useState(initial);
  const [person, setPerson] = useState<Person | null>(null);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Person[]>([]);
  const [highlight, setHighlight] = useState(-1);
  const [role, setRole] = useState<ShareRole>("view");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const panel = useId();
  const results = useId();

  function close() {
    sequence.current++;
    setOpen(false); setPerson(null); setMatches([]); setMessage(""); setQuery("");
    trigger.current?.focus();
  }

  async function find() {
    const value = query.trim();
    if (value.length < 3 || person) return;
    const request = ++sequence.current;
    setMessage("");
    try {
      const data = await workspaceRequest(project, { type: "sharing", input: { op: "search", query: value } });
      if (request !== sequence.current) return;
      setMatches(data.matches);
      setHighlight(-1);
      if (!data.matches.length) setMessage("No unique match. Try their sign-in email.");
    } catch (error) {
      if (request === sequence.current) setMessage(error instanceof Error ? error.message : "Could not search for accounts.");
    }
  }

  useEffect(() => {
    if (!open || person || query.trim().length < 3) return;
    const timer = window.setTimeout(() => void find(), 500);
    return () => window.clearTimeout(timer);
  }, [open, person, query]);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  function choose(match: Person) {
    setPerson(match); setMatches([]); setHighlight(-1); setRole("view"); setMessage("");
  }

  async function send(action: { op: "grantMatch"; query: string; viewer: string; role: ShareRole }
    | { op: "role"; viewer: string; role: ShareRole } | { op: "revoke"; viewer: string }) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await workspaceRequest(project, { type: "sharing", input: action });
      setRecipients(result.recipients);
      if (action.op === "grantMatch") {
        setQuery(""); setPerson(null); input.current?.focus();
      }
      setMessage(action.op === "revoke" ? "Access removed." : "Access updated.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update sharing.");
    } finally { setBusy(false); }
  }

  return <div className="project-share" onKeyDown={(event) => {
    if (event.key === "Escape" && open) { event.stopPropagation(); close(); }
  }}>
    <button ref={trigger} type="button" className="quiet" aria-expanded={open} aria-controls={open ? panel : undefined}
      onClick={() => open ? close() : setOpen(true)}><Share2 size={17} aria-hidden="true" /> Manage access</button>
    {open && <section id={panel} className="panel project-share-panel" aria-label="Manage book access">
      <p>Inviting someone gives them access to this book, including photos left out of its pages and photos added later. To send the finished pages, download the PDF in Book.</p>
      <form className="place-combobox share-search" onSubmit={(event) => {
        event.preventDefault();
        if (matches.length) choose(matches[Math.max(highlight, 0)]);
        else void find();
      }}>
        <label>Find someone<input ref={input} role="combobox" aria-autocomplete="list" aria-expanded={!!matches.length}
          aria-controls={matches.length ? results : undefined} aria-activedescendant={highlight >= 0 && matches.length ? results + "-" + highlight : undefined}
          type="search" placeholder="Name or sign-in email" maxLength={254} value={person?.name ?? query}
          onChange={(event) => {
            sequence.current++; setPerson(null); setQuery(event.target.value); setMatches([]); setHighlight(-1); setMessage("");
          }} onKeyDown={(event) => {
            if (!matches.length || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
            event.preventDefault();
            setHighlight((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
          }} /></label>
        {matches.length > 0 && <div className="place-options"><ul id={results} role="listbox" aria-label="Matching profiles">
          {matches.map((match, index) => <li key={match.id} id={results + "-" + index} role="option" aria-selected={index === highlight}
            onPointerDown={(event) => event.preventDefault()} onClick={() => choose(match)}>{match.name}</li>)}
        </ul></div>}
      </form>
      {person && (recipients.some(({ id }) => id === person.id) ? <p>{person.name} already has access.</p> :
        <div className="photo-actions">
          <select aria-label={`Access for ${person.name}`} value={role} disabled={busy}
            onChange={(event) => setRole(event.target.value === "edit" ? "edit" : "view")}>
            <option value="view">Can view</option><option value="edit">Can edit</option>
          </select>
          <p>{person.name} can {role === "edit" ? "view attached photos and edit the book" : "view the book and its attached photos"}.</p>
          <button type="button" disabled={busy} onClick={() => void send({ op: "grantMatch", query, viewer: person.id, role })}>Invite to book</button>
        </div>)}
      {!!recipients.length && <ul className="activity-list share-recipients">{recipients.map((recipient) => <li key={recipient.id}>
        <span>{recipient.name}</span>
        <select value={recipient.role} aria-label={`Access for ${recipient.name}`} disabled={busy} onChange={(event) => {
          const value = event.target.value;
          void send(value === "remove" ? { op: "revoke", viewer: recipient.id }
            : { op: "role", viewer: recipient.id, role: value === "edit" ? "edit" : "view" });
        }}>
          <option value="view">Can view</option><option value="edit">Can edit</option><option value="remove">Remove access</option>
        </select>
      </li>)}</ul>}
      {message && <p role="status">{message}</p>}
    </section>}
  </div>;
}

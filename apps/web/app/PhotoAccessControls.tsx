"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { photoAccessSettings } from "@7book/domain/photo-access";

type Person = { id: string; name: string };
type ChosenPerson = Person & { query: string };
type Settings = Awaited<ReturnType<typeof photoAccessSettings>>;

async function executePhotoAccess(input: Record<string, unknown>) {
  const response = await fetch("/api/photo-access", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  });
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) throw new Error(value?.message ?? "Could not update photo sharing.");
  return value;
}

function FindRecipient({ me, onChange }: { me?: Person; onChange: (value: ChosenPerson | null) => void }) {
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<ChosenPerson | null>(null);
  const [matches, setMatches] = useState<Person[]>([]);
  const [index, setIndex] = useState(-1);
  const [focused, setFocused] = useState(false);
  const [status, setStatus] = useState("");
  const sequence = useRef(0);
  const options = useId();

  async function find() {
    if (chosen || query.trim().length < 3) return;
    const value = ++sequence.current;
    try {
      const { matches } = await executePhotoAccess({ op: "search", query });
      if (sequence.current !== value) return;
      setMatches(matches);
      setStatus(matches.length ? "" : "No unique match. Try their sign-in email.");
    } catch (error) {
      if (sequence.current === value) setStatus(error instanceof Error ? error.message : "Could not find a profile.");
    }
  }

  useEffect(() => {
    if (query.trim().length < 3 || chosen) return;
    const timer = window.setTimeout(() => void find(), 500);
    return () => window.clearTimeout(timer);
  }, [query, chosen]);

  const candidates = chosen || !focused ? [] : me && (!query.trim() || /^me$/iu.test(query.trim())
    || me.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())) ? [me, ...matches] : matches;

  function choose(person: Person) {
    sequence.current++;
    const selection = { ...person, query };
    setChosen(selection);
    setMatches([]);
    setIndex(-1);
    setStatus("");
    onChange(selection);
  }

  return <div className="place-combobox">
    <label>Find someone<input type="search" role="combobox" aria-label="Find someone" placeholder="Name or sign-in email"
      aria-autocomplete="list" aria-expanded={candidates.length > 0} aria-controls={candidates.length ? options : undefined}
      aria-activedescendant={index >= 0 && candidates.length ? options + "-" + index : undefined}
      maxLength={254} value={chosen?.name ?? query} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onChange={(event) => {
        sequence.current++;
        setQuery(event.currentTarget.value); setChosen(null); onChange(null); setIndex(-1); setMatches([]); setStatus("");
      }} onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          if (candidates.length) choose(candidates[Math.max(index, 0)]);
          else void find();
        }
        if (event.key === "Escape" && candidates.length) {
          event.stopPropagation(); setFocused(false); setMatches([]); setIndex(-1);
        }
        if (candidates.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault();
          setIndex((current) => current < 0 ? (event.key === "ArrowDown" ? 0 : candidates.length - 1)
            : (current + (event.key === "ArrowDown" ? 1 : -1) + candidates.length) % candidates.length);
        }
      }} /></label>
    {candidates.length > 0 && <div className="place-options"><ul id={options} role="listbox" aria-label="Matching profiles">
      {candidates.map((person, position) => <li id={options + "-" + position} role="option" aria-selected={index === position} key={person.id}
        onPointerDown={(event) => event.preventDefault()} onClick={() => choose(person)}>{person.id === me?.id ? "My profile" : person.name}</li>)}
    </ul></div>}
    {status && <p role="status">{status}</p>}
  </div>;
}

export function PhotoAccessControls({ profile, selection, initial }: { profile?: Person; selection?: string[]; initial?: Settings }) {
  const [data, setData] = useState(initial);
  const [mode, setMode] = useState<"library" | "person">(initial?.people.length ? "person" : "library");
  const [person, setPerson] = useState("");
  const [recipient, setRecipient] = useState<ChosenPerson | null>(null);
  const [generation, setGeneration] = useState(0);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [notice, setNotice] = useState("");
  const selected = (selection ?? []).join(",");

  async function refresh() {
    const query = new URLSearchParams();
    if (selection?.length) for (const asset of selection) query.append("asset", asset);
    // Large selections still share in one request. Their current grants can be managed in the profile.
    if (query.toString().length > 6500) return;
    const response = await fetch("/api/photo-access?" + query, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not refresh sharing details.");
    setData(await response.json());
  }

  useEffect(() => {
    if (selection) void refresh().catch(() => {});
  }, [selected]);

  async function update(input: Record<string, unknown>, message: string) {
    setBusy(true); setIssue(""); setNotice("");
    try {
      await executePhotoAccess(input);
      setRecipient(null); setGeneration((value) => value + 1); setNotice(message);
      await refresh();
    } catch (error) { setIssue(error instanceof Error ? error.message : "Could not update sharing."); }
    finally { setBusy(false); }
  }

  function share() {
    if (!recipient) return;
    const { id: viewer, query } = recipient;
    if (selection) void update({ op: "sharePhotos", query, viewer, assets: selection }, "Photos shared.");
    else if (mode === "library") void update({ op: "shareLibrary", query, viewer }, "Library shared.");
    else if (recipient.id === profile?.id) void update({ op: "linkMe", person }, "Profile linked.");
    else void update({ op: "linkPerson", query, viewer, person }, "Profile linked and photos shared.");
  }

  const linked = data?.links.find((link) => link.person === person);
  return <div className="photo-access-controls">
    {!selection && data?.people.length ? <label>Share <select aria-label="Sharing scope" value={mode}
      onChange={(event) => { setMode(event.currentTarget.value === "library" ? "library" : "person"); setRecipient(null); setGeneration((value) => value + 1); }}>
      <option value="person">Photos of a person</option><option value="library">Entire library</option>
    </select></label> : null}
    {!selection && mode === "person" && !!data?.people.length && <label>Google Photos person
      <select aria-label="Google Photos person" value={person} onChange={(event) => setPerson(event.currentTarget.value)}>
        <option value="">Choose a person</option>{data.people.map((name) => <option key={name}>{name}</option>)}
      </select>
    </label>}
    <FindRecipient key={generation} onChange={setRecipient} me={mode === "person" && !selection ? profile : undefined} />
    {recipient && <>
      <p>{selection ? "They can view the selected photos." : mode === "library" ? "They can view your current and future library photos."
        : recipient.id === profile?.id ? "You can use Me to find photos with this label."
          : "They can view current and future photos with this label and find them with Me."}
        {mode === "person" && linked && linked.viewer !== recipient.id ? " This replaces the existing link to " + linked.name + "." : ""}</p>
      <button type="button" disabled={busy || !selection && mode === "person" && !person} onClick={share}>
        {selection ? "Share selected photos" : mode === "library" ? "Share library" : recipient.id === profile?.id ? "Link my profile" : "Link and share photos"}
      </button>
    </>}
    {notice && <p role="status">{notice}</p>}
    {issue && <p role="alert">{issue}</p>}
    {!!data?.links.length && !selection && <ul className="photo-access-list">
      {data.links.map((entry) => <li key={entry.person}><span>{entry.person} · {entry.viewer === profile?.id ? "Me" : entry.name}</span>
        <button className="quiet" type="button" disabled={busy} aria-label={"Unlink " + entry.person}
          onClick={() => void update({ op: "revokePerson", person: entry.person, viewer: entry.viewer }, "Profile unlinked.")}>Unlink</button>
      </li>)}
    </ul>}
    {!!data?.grants.length && <ul className="photo-access-list">
      {data.grants.filter((grant) => !selection || grant.scope === "photos").map((grant) => <li key={grant.viewer + grant.scope}>
        <span>{grant.name} · {grant.scope === "library" ? "Entire library" : grant.count + (grant.count === 1 ? " photo" : " photos")}</span>
        <button className="quiet" type="button" disabled={busy} aria-label={"Remove " + grant.scope + " access for " + grant.name}
          onClick={() => void update(grant.scope === "library" ? { op: "revokeLibrary", viewer: grant.viewer }
            : { op: "revokePhotos", viewer: grant.viewer, assets: selection }, "Sharing updated.")}>Remove access</button>
      </li>)}
    </ul>}
  </div>;
}

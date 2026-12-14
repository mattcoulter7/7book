"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { listMemories } from "@7book/domain/memories";
import { useWorkspace } from "./workspace-client";

type Collection = Awaited<ReturnType<typeof listMemories>>;

export function MemoryList({ project, revision, memories, exceptions, moreExceptions }: Collection & { project: string; revision: number }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const { busy, error, mutate } = useWorkspace(project);
  const router = useRouter();
  const path = `/projects/${project}`;
  const selection = selected.filter((id) => exceptions.some((photo) => photo.id === id));
  const suggested = exceptions.find((photo) => photo.id === selection[0])?.suggestion;
  function assign(to: string | null) {
    void mutate({ type: "assign", input: { assets: selection, memory: to, revision } }, (result) => {
      setSelected([]);
      router.push(path + "?view=memories&memory=" + result.memory);
    });
  }
  return <div className="workspace-content">
    <section className="workspace-section">
      <div className="section-heading"><h2>Memories</h2>{exceptions.length > 0 && <a className="quiet" href="#exceptions">Needs a memory · {exceptions.length}{moreExceptions ? "+" : ""}</a>}</div>
      {memories.length ? <ul className="memory-grid">{memories.map((memory) => <li key={memory.id} className={`accent-${memory.accent % 4}`} id={`memory-${memory.id}`}>
        <Link href={path + "?view=memories&memory=" + memory.id}>
          {memory.photo && <Image src={`/api/photos/${memory.photo}/thumbnail`} alt="" width={320} height={240} unoptimized loading="lazy" />}
          <div className="memory-card-copy"><h3>{memory.title}</h3>
            <p>{[memory.start_date, memory.location].filter(Boolean).join(" · ")}</p>
            <span className="pill">{!memory.included ? "Excluded" : memory.selection_accepted ? `${memory.picked}/${memory.pick_count} picks` : "Review picks"} · {memory.total} photos</span>
          </div>
        </Link>
      </li>)}</ul> : <div className="empty-block"><p>Photos with capture time and location can form suggested memories. You can group the rest yourself.</p>
        <Link className="button coral" href={path + "#add-photos"}>Add photos</Link></div>}
    </section>
    <section id="exceptions" className="workspace-section">
      <h2>Needs a memory</h2>
      {exceptions.length === 0 ? <p>Photos that need your help with time, place, or grouping will appear here.</p> : <>
        <p>Choose where these photos belong. You can leave the date and location unknown.</p>
        <div className="photo-actions">
          <button disabled={busy || !selection.length} onClick={() => assign(null)}>Create a memory from selected</button>
          <label>Assign to <select value={target} onChange={(event) => setTarget(event.target.value)}>
            <option value="">Choose a memory</option>{memories.map((memory) => <option value={memory.id} key={memory.id}>{memory.title}</option>)}
          </select></label>
          <button className="quiet" disabled={busy || !target || !selection.length} onClick={() => assign(target)}>Assign selected</button>
          {selection.length === 1 && suggested && <button className="quiet" disabled={busy} onClick={() => assign(suggested)}>Use suggested memory</button>}
        </div>
        {error && <p role="alert">{error}</p>}
        <ul className="photo-grid">{exceptions.map((photo) => <li key={photo.id}>
          <Image src={`/api/photos/${photo.id}/thumbnail`} width={320} height={240} alt="" unoptimized loading="lazy" />
          <div className="photo-caption">
            <label><input type="checkbox" checked={selection.includes(photo.id)} onChange={() => setSelected(selection.includes(photo.id)
              ? selected.filter((id) => id !== photo.id) : [...selected, photo.id])} /> {photo.name}</label>
            <span>{photo.reasons.join(" · ")}</span>
            <details>
              <summary>Correct known metadata</summary>
              <form className="form-stack" onSubmit={(event) => {
                event.preventDefault();
                const fields = new FormData(event.currentTarget);
                const capture = String(fields.get("capture") ?? "").trim();
                const latitude = fields.get("latitude");
                const longitude = fields.get("longitude");
                const coords = latitude && longitude ? { latitude: Number(latitude), longitude: Number(longitude) } : {};
                const invalid = (!capture && !latitude && !longitude) || Boolean(latitude) !== Boolean(longitude);
                event.currentTarget.querySelector<HTMLElement>("[data-metadata-help]")!.hidden = !invalid;
                if (invalid) return;
                void mutate({ type: "library", input: { op: "correctMetadata", asset: photo.id, revision,
                  fields: { ...(capture ? { capture } : {}), ...coords },
                } });
              }}>
                <label>Capture time with offset<input name="capture" autoComplete="off" placeholder="2025-01-16T17:20:00+11:00" /></label>
                <label>Latitude<input name="latitude" type="number" min="-90" max="90" step="any" /></label>
                <label>Longitude<input name="longitude" type="number" min="-180" max="180" step="any" /></label>
                <p role="alert" data-metadata-help hidden>Enter a timestamp or both coordinates.</p>
                <button className="quiet" disabled={busy}>Check grouping</button>
              </form>
            </details>
          </div>
        </li>)}</ul>
        {moreExceptions && <p>Resolve these photos to display the next group.</p>}
      </>}
    </section>
  </div>;
}

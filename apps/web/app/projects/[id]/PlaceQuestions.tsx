"use client";

import { Check, MapPin } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { PlaceQuestion } from "@7book/domain/place-questions";
import { PhotoLightbox } from "../../PhotoLightbox";
import { PlacePicker } from "../../PlacePicker";
import { workspaceRequest } from "./workspace-client";

export function PlaceQuestions({ project, groups, proofKey }: { project: string; groups: PlaceQuestion[]; proofKey?: string }) {
  const router = useRouter();
  const [active, setActive] = useState<string>();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [choose, setChoose] = useState(false);
  const [allPhotos, setAllPhotos] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ change?: string; message: string }>();
  const [viewer, setViewer] = useState<string>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const summary = useRef<HTMLButtonElement>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const question = groups.find(({ id }) => id === active) ?? (active ? groups[0] : undefined);
  useEffect(() => { setExcluded([]); setChoose(false); setAllPhotos(false); }, [question?.id]);
  useEffect(() => {
    if (notice && !groups.length) noticeRef.current?.focus({ preventScroll: true });
  }, [notice, groups.length]);
  const total = groups.reduce((count, group) => count + group.assets.length, 0);

  async function decide(decision: "use" | "skip" | "choose" | "reject", candidate?: string, place?: unknown, canonicalPlaceId?: string) {
    if (!question || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await workspaceRequest(project, { type: "placeGroup", input: {
        group: question.id, decision, candidate, place, canonicalPlaceId, excluded, request: crypto.randomUUID(), proofKey,
      } });
      setNotice({ message: decision === "use" || decision === "choose" ? "Photo places updated."
        : decision === "skip" ? "Question skipped." : "Place suggestion dismissed.", change: result.change });
      setActive(undefined);
      setChoose(false);
      router.refresh();
      requestAnimationFrame(() => summary.current?.focus());
    } catch (error) { setError(error instanceof Error ? error.message : "Could not update these places."); }
    finally { setBusy(false); }
  }

  if (!groups.length && !notice) return null;
  return <section className="workspace-section board-tray" aria-label="Place questions">
    {groups.length > 0 && <div className="section-heading"><button ref={summary} type="button" className="quiet"
      aria-expanded={Boolean(question)} onClick={() => setActive(question ? undefined : groups[0].id)}>
      <MapPin size={18} aria-hidden="true" /> {proofKey ? "Add this visit?" : `${groups.length} ${groups.length === 1 ? "group needs" : "groups need"} a place`} · {total} {total === 1 ? "photo" : "photos"}
    </button></div>}
    {question && <div className="chip-panel">
      <p>{question.day || "Capture date unknown"} · {question.assets.length - excluded.length} selected</p>
      {proofKey ? <details><summary>Why this place?</summary><p>{question.reason}</p></details> : <p>{question.reason}</p>}
      <div className="photo-actions" aria-label="Photos in the group">
        {question.assets.slice(0, allPhotos ? question.assets.length : 6).map((asset) => <div key={asset} className="board-tile">
          <button type="button" className="board-picture" aria-label="View reference photo" onClick={(event) => {
            opener.current = event.currentTarget; setViewer(asset);
          }}><img alt="" src={`/api/photos/${asset}/thumbnail`} loading="lazy" /></button>
          <button className="check-circle tile-select" type="button" aria-label={excluded.includes(asset) ? "Select photo" : "Deselect photo"}
            aria-pressed={!excluded.includes(asset)} onClick={() => setExcluded((current) => current.includes(asset) ? current.filter((value) => value !== asset) : [...current, asset])}><Check size={16} /></button>
        </div>)}
      </div>
      {question.assets.length > 6 && <button type="button" className="quiet" aria-expanded={allPhotos} onClick={() => setAllPhotos(!allPhotos)}>
        {allPhotos ? "Show fewer photos" : `Show all ${question.assets.length} photos`}
      </button>}
      <div className="photo-actions">
        {question.options.map((option) => <button type="button" key={option.id} className="quiet" disabled={busy || excluded.length === question.assets.length}
          onClick={() => void decide("use", option.id)}>Use {option.label}</button>)}
        <button type="button" className="quiet" disabled={busy || excluded.length === question.assets.length} aria-expanded={choose} onClick={() => setChoose(!choose)}>Choose another</button>
        <button type="button" className="quiet" disabled={busy || excluded.length === question.assets.length} onClick={() => void decide("skip")}>Skip</button>
      </div>
      {choose && <PlacePicker canonical focusSearch save={(value) => void decide("choose", undefined, { label: value.placeLabel || null,
        googlePlaceId: value.googlePlaceId ?? undefined, point: value.latitude != null && value.longitude != null
          ? { latitude: value.latitude, longitude: value.longitude } : null }, value.canonicalPlaceId)} />}
      {choose && question.options.map((option) => <button key={option.id} type="button" className="quiet" disabled={busy}
        onClick={() => void decide("reject", option.id)}>Dismiss {option.label}</button>)}
    </div>}
    {notice && <p ref={noticeRef} tabIndex={-1} role="status">{notice.message} {notice.change && <button type="button" className="quiet" disabled={busy} onClick={async () => {
      if (busy) return;
      setBusy(true);
      try {
        await workspaceRequest(project, { type: "placement", input: { op: "undoPlacement", change: notice.change, request: crypto.randomUUID() } });
        setNotice({ message: "Change undone." }); router.refresh();
      } catch (error) { setError(error instanceof Error ? error.message : "Could not undo this change."); }
      finally { setBusy(false); }
    }}>Undo</button>}</p>}
    {error && <p role="alert">{error}</p>}
    {viewer && <PhotoLightbox project={project} asset={viewer} label="Reference photo" close={() => setViewer(undefined)} returnFocus={opener.current} reviewing />}
  </section>;
}

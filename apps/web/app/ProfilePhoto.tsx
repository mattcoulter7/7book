"use client";

import { Camera } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { ProfilePhotoCrop } from "./ProfilePhotoCrop";
import { profileInitials } from "./profile-initials";
import styles from "./ProfilePhoto.module.css";

export function ProfilePhoto({ version, name }: { version?: number; name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [library, setLibrary] = useState(false);
  const [query, setQuery] = useState("");
  const [photos, setPhotos] = useState<{ id: string; name: string }[]>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [source, setSource] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const controls = useId();
  useEffect(() => { if (!busy && !open && status === "Profile photo updated.") trigger.current?.focus(); }, [busy, open, status]);
  useEffect(() => () => { if (source?.startsWith("blob:")) URL.revokeObjectURL(source); }, [source]);

  useEffect(() => {
    if (!open || !library) return;
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      setPhotos(undefined);
      void fetch("/api/profile/avatar?" + new URLSearchParams({ library: query }), { signal: abort.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error();
          const result = await response.json();
          if (!abort.signal.aborted) setPhotos(result);
        }).catch(() => { if (!abort.signal.aborted) setStatus("Could not load your photos."); });
    }, 300);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [open, library, query]);

  async function prepare(file: File) {
    setBusy(true);
    setStatus("");
    try {
      const response = await fetch("/api/profile/avatar?preview=1", { method: "POST", body: file });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? "Could not open this photo.");
      setSource(URL.createObjectURL(await response.blob()));
    } catch (error) { setStatus(error instanceof Error ? error.message : "Could not open this photo."); }
    finally { setBusy(false); }
  }

  async function save(asset?: string, file?: Blob) {
    setBusy(true);
    setStatus("");
    try {
      const url = "/api/profile/avatar" + (asset === undefined ? "" : "?asset=" + asset);
      const response = await fetch(url, { method: "POST", body: file });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? "Could not update your profile photo.");
      setSource(undefined);
      setOpen(false);
      setStatus("Profile photo updated.");
      router.refresh();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Could not update your profile photo."); }
    finally { setBusy(false); }
  }

  return <div className="profile-photo">
    <button ref={trigger} type="button" className={styles.changePhoto} title="Change profile photo" aria-label="Change profile photo"
      aria-expanded={open} aria-controls={open ? controls : undefined} disabled={busy} onClick={() => { if (open) setSource(undefined); setOpen(!open); }}>
      <span className={`avatar profile-avatar ${styles.avatar}`} aria-hidden="true">
        {version ? <img src={`/api/profile/avatar?v=${version}`} alt="" /> : <span>{profileInitials(name)}</span>}
      </span>
      <span className={styles.label}><Camera size={17} aria-hidden="true" />Change photo</span>
    </button>
    {open && <div id={controls} className="profile-photo-menu">
      {source ? <ProfilePhotoCrop key={source} source={source} busy={busy} cancel={() => { setSource(undefined); trigger.current?.focus(); }}
        save={(photo) => void save(undefined, photo)} /> : <>
      <label>Upload photo<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" disabled={busy}
        onChange={(event) => { const file = event.target.files?.[0]; if (file) void prepare(file); }} /></label>
      <details onToggle={(event) => setLibrary(event.currentTarget.open)}><summary>Choose from library</summary>
        <label>Find a library photo<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        {photos ? photos.length ? <div className="avatar-library" aria-label="Library photos">
          {photos.map((photo) => <button key={photo.id} type="button" className="suggestion-photo" disabled={busy}
            aria-label={"Use " + photo.name} onClick={() => setSource(`/api/photos/${photo.id}/preview`)}><img src={`/api/photos/${photo.id}/thumbnail`} alt="" loading="lazy" /></button>)}
        </div> : <p>No photos found.</p> : <p role="status">Loading photos…</p>}
      </details>
      {version && <button type="button" className="quiet" disabled={busy} onClick={() => void save("")}>Remove profile photo</button>}
      </>}
    </div>}
    {status && <p role="status">{status}</p>}
  </div>;
}

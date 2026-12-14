"use client";

import { Camera } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";

export function ProfilePhoto({ version, name }: { version?: number; name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [library, setLibrary] = useState(false);
  const [query, setQuery] = useState("");
  const [photos, setPhotos] = useState<{ id: string; name: string }[]>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const controls = useId();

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

  async function save(asset?: string, file?: File) {
    setBusy(true);
    setStatus("");
    try {
      const url = "/api/profile/avatar" + (asset === undefined ? "" : "?asset=" + asset);
      const response = await fetch(url, { method: "POST", body: file });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? "Could not update your profile photo.");
      setOpen(false);
      setStatus("Profile photo updated.");
      router.refresh();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Could not update your profile photo."); }
    finally { setBusy(false); }
  }

  return <div className="profile-photo">
    <button type="button" className="avatar profile-avatar" title="Change profile photo" aria-label="Change profile photo"
      aria-expanded={open} aria-controls={open ? controls : undefined} onClick={() => setOpen(!open)}>
      {version ? <img src={`/api/profile/avatar?v=${version}`} alt="" /> : <span>{name.trim().slice(0, 1).toUpperCase()}</span>}
      <span className="profile-camera"><Camera size={16} /></span>
    </button>
    {open && <div id={controls} className="profile-photo-menu">
      <label>Upload photo<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" disabled={busy}
        onChange={(event) => { const file = event.target.files?.[0]; if (file) void save(undefined, file); }} /></label>
      <details onToggle={(event) => setLibrary(event.currentTarget.open)}><summary>Choose from library</summary>
        <label>Find a library photo<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        {photos ? photos.length ? <div className="avatar-library" aria-label="Library photos">
          {photos.map((photo) => <button key={photo.id} type="button" className="suggestion-photo" disabled={busy}
            aria-label={"Use " + photo.name} onClick={() => void save(photo.id)}><img src={`/api/photos/${photo.id}/thumbnail`} alt="" loading="lazy" /></button>)}
        </div> : <p>No photos found.</p> : <p role="status">Loading photos…</p>}
      </details>
      {version && <button type="button" className="quiet" disabled={busy} onClick={() => void save("")}>Remove profile photo</button>}
    </div>}
    {status && <p role="status">{status}</p>}
  </div>;
}

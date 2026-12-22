"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { libraryMutation } from "../PhotoGallery";

export function RestoreArchivePhotos({ groups }: { groups: { id: string; count: number; removed: string; expires: string }[] }) {
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const router = useRouter();
  return <>{groups.length ? <ul className="service-list">{groups.map((group) => <li key={group.id}>
    <span><strong>{group.count} {group.count === 1 ? "photo" : "photos"}</strong>
      <small>Removed {group.removed} · Restore by {group.expires}</small></span>
    <button type="button" className="quiet" disabled={Boolean(busy)} onClick={async () => {
      setBusy(group.id);
      try {
        await libraryMutation({ op: "undoTrash", change: group.id });
        setNotice("Photos restored.");
        router.refresh();
      } catch (error) {
        const message=error instanceof Error&&!(error instanceof TypeError)&&!(error instanceof SyntaxError)&&error.message;
        setNotice(message||"Couldn’t check the restore. Check your connection and try again.");
        router.refresh();
      }
      finally { setBusy(""); }
    }}>{busy === group.id ? "Restoring…" : "Restore"}</button>
  </li>)}</ul> : <p>No recently removed photos.</p>}
  {notice && <p role="status">{notice}</p>}</>;
}

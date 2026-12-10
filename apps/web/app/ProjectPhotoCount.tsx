"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

type Snapshot = { total: number; revision: number | null };
const PhotoCount = createContext<{ snapshot: Snapshot; update: (snapshot: Snapshot) => void } | null>(null);

export function ProjectPhotoCounts({ initial, children }: { initial: Snapshot; children: ReactNode }) {
  const [latest, setLatest] = useState(initial);
  const update = useCallback((snapshot: Snapshot) => {
    setLatest((current) => (snapshot.revision ?? 0) >= (current.revision ?? 0) ? snapshot : current);
  }, []);
  const snapshot = (initial.revision ?? 0) > (latest.revision ?? 0) ? initial : latest;
  return <PhotoCount.Provider value={{ snapshot, update }}>{children}</PhotoCount.Provider>;
}

export function useProjectPhotoCount() { return useContext(PhotoCount); }

export function ProjectPhotoCount({ tab = false }: { tab?: boolean }) {
  const count = useProjectPhotoCount()?.snapshot.total ?? 0;
  return <span data-project-photo-count={count}>{tab ? `Photos · ${count}` : `${count} ${count === 1 ? "photo" : "photos"}`}</span>;
}

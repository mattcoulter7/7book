"use client";

import Link from "next/link";
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDraggable, useDroppable, useSensor, useSensors,
  pointerWithin, rectIntersection, type CollisionDetection, type DragEndEvent } from "@dnd-kit/core";
import { GripVertical, ImagePlus, Layers, Plus } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { BoardMemory, BoardPhoto, readBoard } from "@7book/domain/board";
import type { readAccountGallery } from "@7book/domain/account-gallery";
import { photoDragType, PhotoGallery } from "../../PhotoGallery";
import { useWorkspace } from "./workspace-client";
import { playMemoryNavigation, rememberMemoryNavigation } from "./memory-motion";

type Board = Awaited<ReturnType<typeof readBoard>>;
type Source = { kind: "photos"; from: string | null; ids: string[] } | { kind: "memory"; memory: string };
type Destination = { kind: "memory"; memory: string } | { kind: "new"; before: string | null } | { kind: "tray" };
type LibraryTarget = Exclude<Destination, { kind: "tray" }>;
const collision: CollisionDetection = (args) => {
  const pointed = pointerWithin(args);
  return pointed.length ? pointed : rectIntersection(args);
};

function Drop({ id, target, children, className, enabled = true, add }: {
  id: string; target: Destination; children: ReactNode; className: string; enabled?: boolean;
  add?: (assets: string[], target: LibraryTarget) => void;
}) {
  const drop = useDroppable({ id, data: target, disabled: !enabled });
  const [libraryOver, setLibraryOver] = useState(false);
  return <div ref={drop.setNodeRef} className={className + (drop.isOver || libraryOver ? " over" : "")} data-drop={id}
    onDragOver={(event) => {
      if (!add || target.kind === "tray" || !event.dataTransfer.types.includes(photoDragType)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setLibraryOver(true);
    }} onDragLeave={(event) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setLibraryOver(false);
    }} onDrop={(event) => {
      setLibraryOver(false);
      if (!add || target.kind === "tray" || !event.dataTransfer.types.includes(photoDragType)) return;
      event.preventDefault();
      const value = event.dataTransfer.getData(photoDragType);
      if (!value || value.length > 20_000) return;
      let assets: unknown;
      try { assets = JSON.parse(value); } catch { return; }
      if (Array.isArray(assets) && assets.length > 0 && assets.length <= 500 && assets.every((asset) => typeof asset === "string")) add(assets, target);
    }}>{children}</div>;
}

function Grip({ memory }: { memory: BoardMemory }) {
  const drag = useDraggable({ id: "order-" + memory.id, data: { kind: "memory", memory: memory.id } });
  return <button ref={drag.setNodeRef} className="quiet order-grip" type="button" aria-label={"Reorder " + memory.title}
    {...drag.attributes} {...drag.listeners}><GripVertical size={22} /></button>;
}

function Tile({ photo, from, selected, group, stackSize, hero, toggle }: {
  photo: BoardPhoto; from: string | null; selected: boolean; group: string[]; stackSize: number; hero: boolean; toggle: () => void;
}) {
  const drag = useDraggable({ id: "photo-" + photo.id, data: { kind: "photos", from, ids: selected ? group : [photo.id] } });
  return <span className={`board-tile${photo.position ? " keeper" : " alternate"}${selected ? " chosen" : ""}${photo.excluded ? " excluded" : ""}`}>
    <button ref={drag.setNodeRef} type="button" className="board-picture" {...drag.attributes} {...drag.listeners}
      aria-label={`${photo.name}${hero ? " · Hero" : ""}${photo.excluded ? " · Excluded" : photo.position ? " · Pick " + photo.position : ""}`}
      aria-pressed={selected} onClick={toggle}>
      <img src={`/api/photos/${photo.id}/thumbnail`} alt="" loading="lazy" draggable={false} />
      {(hero || photo.position || stackSize > 1) && <span>{hero ? "Hero" : photo.position ?? <Layers size={14} />}{stackSize > 1 && ` · ${stackSize}`}</span>}
    </button>
  </span>;
}

export function MemoryBoard({ project, initial }: { project: string; initial: Board }) {
  const [mode, setMode] = useState("compact");
  const [optimistic, setOptimistic] = useState<Board | null>(null);
  const [selection, setSelection] = useState<{ from: string | null; ids: string[] }>({ from: null, ids: [] });
  const [dragging, setDragging] = useState<Source | null>(null);
  const [moveMenu, setMoveMenu] = useState(false);
  const [notice, setNotice] = useState<{ message: string; change?: string; memory?: string } | null>(null);
  const [library, setLibrary] = useState<Awaited<ReturnType<typeof readAccountGallery>> | null>(null);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryDragging, setLibraryDragging] = useState(false);
  const [consumedLibrary, setConsumedLibrary] = useState<string[]>();
  const { busy, error, mutate } = useWorkspace(project);
  const data = optimistic && optimistic.revision > initial.revision ? optimistic : initial;
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 7 } }), useSensor(KeyboardSensor));
  const path = `/projects/${project}?view=memories&memory=`;
  useEffect(() => { setMode(localStorage.getItem("7book-board-view") === "expanded" ? "expanded" : "compact"); }, []);
  useEffect(() => playMemoryNavigation(project, "board", (memory) => document.getElementById("memory-" + memory)?.querySelector("img") ?? null), [project]);

  function setView(value: string) { setMode(value); localStorage.setItem("7book-board-view", value); }
  function select(from: string | null, id: string) {
    setSelection((previous) => ({ from, ids: previous.from !== from ? [id] : previous.ids.includes(id)
      ? previous.ids.filter((value) => value !== id) : [...previous.ids, id] }));
  }

  async function toggleLibrary() {
    if (library) { setLibrary(null); return; }
    setLibraryLoading(true);
    try {
      const response = await fetch(`/api/library?project=${project}&reuse=1`, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not open your library.");
      setLibrary(await response.json());
      setConsumedLibrary(undefined);
    } catch { setNotice({ message: "Could not open your library. Try again." }); }
    finally { setLibraryLoading(false); }
  }

  async function addFromLibrary(assets: string[], target: LibraryTarget) {
    setLibraryDragging(false);
    if (busy) return false;
    if (assets.length > 500) { setNotice({ message: "Choose up to 500 photos for one change." }); return false; }
    return mutate({ type: "board", input: { op: "add", revision: data.revision, request: crypto.randomUUID(), assets, target } }, (result) => {
      setConsumedLibrary(assets);
      setNotice({ message: result.message, change: result.change, memory: result.memory });
    });
  }

  async function commit(source: Source, target: Destination) {
    if (busy) return;
    if (source.kind === "memory" && target.kind === "tray") return;
    if (source.kind === "photos" && ((target.kind === "memory" && source.from === target.memory)
      || (target.kind === "tray" && source.from === null))) return;
    const revision = data.revision;
    const request = crypto.randomUUID();
    let next = data;
    let newPhotos: BoardPhoto[] = [];
    let input: unknown;
    if (source.kind === "memory") {
      const before = target.kind === "memory" ? target.memory : target.kind === "new" ? target.before : null;
      if (source.memory === before) return;
      const row = data.memories.find((memory) => memory.id === source.memory);
      if (!row) return;
      const memories = data.memories.filter((memory) => memory.id !== row.id);
      memories.splice(before ? Math.max(0, memories.findIndex((memory) => memory.id === before)) : memories.length, 0, row);
      next = { ...data, memories };
      input = { op: "order", revision, request, memory: row.id, before };
    } else {
      const ids = new Set(source.ids);
      const old = source.from ? data.memories.find((memory) => memory.id === source.from)?.photos ?? [] : data.tray;
      const moved = old.filter((photo) => ids.has(photo.id)).map((photo) => ({ ...photo, position: null, pinned: false, stack: null }));
      next = { ...data, tray: target.kind === "tray" ? [...data.tray, ...moved] : data.tray.filter((photo) => !ids.has(photo.id)),
        memories: data.memories.map((memory) => memory.id === source.from ? { ...memory, photos: memory.photos.filter((photo) => !ids.has(photo.id)) }
          : target.kind === "memory" && memory.id === target.memory ? { ...memory, photos: [...memory.photos, ...moved] } : memory) };
      if (target.kind === "new") newPhotos = moved;
      input = { op: "move", revision, request, from: source.from, assets: source.ids, target };
    }
    if (!newPhotos.length) setOptimistic({ ...next, revision: revision + 1 });
    const saved = await mutate({ type: "board", input }, (result) => {
      if (target.kind === "new" && result.memory && newPhotos.length) {
        const memories = [...next.memories];
        const index = target.before ? memories.findIndex((memory) => memory.id === target.before) : memories.length;
        memories.splice(Math.max(0, index), 0, { id: result.memory, title: "Untitled memory", day: null, location: "", hero: null,
          accent: Number.parseInt(result.memory.slice(0, 8), 16) % 4, included: true, revision: 1, photos: newPhotos });
        setOptimistic({ ...next, memories, revision: revision + 1 });
      }
      setNotice({ message: result.message, change: result.change, memory: result.memory });
      setSelection({ from: null, ids: [] });
      setMoveMenu(false);
    });
    if (!saved) setOptimistic(null);
  }

  const onDrop = (event: DragEndEvent) => {
    setDragging(null);
    const source = event.active.data.current as Source | undefined;
    const target = event.over?.data.current as Destination | undefined;
    if (source && target) void commit(source, target);
  };

  function strip(photos: BoardPhoto[], from: string | null, hero: string | null = null) {
    const counts = Map.groupBy(photos.filter((photo) => photo.stack), (photo) => photo.stack);
    return <div className="board-strip">{photos.map((photo) => <Tile key={photo.id} photo={photo} hero={photo.id === hero}
      from={from} group={selection.ids} selected={selection.from === from && selection.ids.includes(photo.id)}
      stackSize={counts.get(photo.stack)?.length ?? 0} toggle={() => select(from, photo.id)} />)}</div>;
  }

  return <DndContext sensors={sensors} collisionDetection={collision} onDragEnd={onDrop}
    onDragStart={({ active }) => setDragging(active.data.current as Source)} onDragCancel={() => setDragging(null)}>
    <div className={library ? "board-with-library" : undefined}>
    {library && <PhotoGallery initial={library} project={project} reuse onPhotoDrag={setLibraryDragging} consumed={consumedLibrary}
      memoryTargets={data.memories.map(({ id, title }) => ({ id, title }))}
      assign={(assets, memory) => addFromLibrary(assets, memory ? { kind: "memory", memory } : { kind: "new", before: null })} />}
    <section className="workspace-section board" aria-label="Memory board">
      <div className="section-heading"><h2>Memories</h2><div className="photo-actions" aria-label="Memory view">
        <button className="quiet" aria-pressed={mode === "compact"} onClick={() => setView("compact")}>Compact</button>
        <button className="quiet" aria-pressed={mode === "expanded"} onClick={() => setView("expanded")}>Expanded</button>
        <button className="quiet" aria-expanded={Boolean(library)} disabled={libraryLoading} onClick={() => void toggleLibrary()}>
          {library ? "Close library" : "Add from library"}</button>
      </div></div>
      {error && <p role="alert">{error}</p>}
      {notice && <div className="photo-actions" role="status">{notice.message}
        {notice.change && <button className="quiet" disabled={busy} onClick={() => void mutate({ type: "board",
          input: { op: "undo", change: notice.change } }, (result) => { setOptimistic(null); setConsumedLibrary([]); setNotice({ message: result.message }); })}>Undo</button>}
        {notice.memory && <Link href={path + notice.memory}>Open memory</Link>}
      </div>}
      <Drop id="unsorted" target={{ kind: "tray" }} className="board-tray" enabled={dragging?.kind !== "memory"}>
        <div className="section-heading"><h3>Unsorted</h3><span>{data.tray.length} {data.tray.length === 1 ? "photo" : "photos"}</span></div>
        {strip(data.tray, null)}{!data.tray.length && <p>Photos awaiting a memory will appear here.</p>}
      </Drop>
      {selection.ids.length > 0 && <div className="gallery-selection-bar" aria-label="Memory photo actions">
        <strong aria-live="polite">{selection.ids.length} selected</strong>
        <button onClick={() => setMoveMenu(!moveMenu)}>Move photos</button>
        <button className="quiet" onClick={() => void commit({ kind: "photos", ...selection }, { kind: "new", before: null })}>Make memory</button>
        <button className="quiet" onClick={() => { setSelection({ from: null, ids: [] }); setMoveMenu(false); }}>Clear</button>
      </div>}
      {moveMenu && selection.ids.length > 0 && <div className="panel photo-actions" role="dialog" aria-label="Move selected photos">
        {data.memories.filter((memory) => memory.id !== selection.from).map((memory) => <button className="quiet"
          key={memory.id} disabled={busy} onClick={() => void commit({ kind: "photos", ...selection }, { kind: "memory", memory: memory.id })}>{memory.title}</button>)}
        {selection.from && <button className="quiet" disabled={busy} onClick={() => void commit({ kind: "photos", ...selection }, { kind: "tray" })}>Unsorted</button>}
        <button className="quiet" onClick={() => setMoveMenu(false)}>Cancel</button>
      </div>}
      {!data.memories.length && !data.tray.length && <p><Link href={`/projects/${project}#add-photos`}><ImagePlus size={16} /> Add photos to make a memory</Link></p>}
      <div className={mode === "expanded" || dragging?.kind === "memory" ? "board-rows" : "memory-grid board-cards"}>
        {data.memories.map((memory, index) => {
          const photo = memory.photos.find((item) => item.id === memory.hero) ?? memory.photos[0];
          const count = memory.photos.filter((item) => item.position).length;
          return <div key={memory.id} className="board-slot" id={"memory-" + memory.id}>
            {(dragging || libraryDragging) && <Drop id={"before-" + memory.id} target={{ kind: "new", before: memory.id }} className="insertion" add={addFromLibrary}>
              {dragging?.kind === "memory" ? "Move here" : "New memory here"}
            </Drop>}
            <Drop id={"to-" + memory.id} target={{ kind: "memory", memory: memory.id }} className={`board-memory accent-${memory.accent % 4}`} add={addFromLibrary}>
              <div className="board-heading">
                <Grip memory={memory} />
                <Link className="board-title" href={path + memory.id} onNavigate={() => rememberMemoryNavigation(project, memory.id, "detail",
                  document.getElementById("memory-" + memory.id)?.querySelector("img") ?? null)}>
                  {mode === "compact" && photo && <img src={`/api/photos/${photo.id}/thumbnail`} alt="" loading="lazy" />}
                  <span><h3>{memory.title}</h3><small>{[memory.day, memory.location].filter(Boolean).join(" · ")}</small></span>
                </Link>
                <span className="pill">{memory.included ? `${count}/7 picked` : "Outside this book"}</span>
              </div>
              {mode === "expanded" && <>
                {strip(memory.photos, memory.id, memory.hero)}
                <div className="photo-actions board-order-actions">
                  <button className="quiet" disabled={busy || index === 0} onClick={() => void commit({ kind: "memory", memory: memory.id },
                    { kind: "new", before: data.memories[index - 1]?.id ?? null })}>Earlier</button>
                  <button className="quiet" disabled={busy || index === data.memories.length - 1} onClick={() => void commit({ kind: "memory", memory: memory.id },
                    { kind: "new", before: data.memories[index + 2]?.id ?? null })}>Later</button>
                </div>
              </>}
            </Drop>
          </div>;
        })}
      </div>
      <Drop id="new-memory" target={{ kind: "new", before: null }} className="board-new" add={addFromLibrary}>
        <Plus size={22} /><span>{dragging?.kind === "memory" ? "Move to end" : "Drop photos to make a memory"}</span>
      </Drop>
    </section>
    </div>
    <DragOverlay dropAnimation={null}>{dragging && <div className="drag-preview">{dragging.kind === "photos" ? `${dragging.ids.length} photos` : "Move memory"}</div>}</DragOverlay>
  </DndContext>;
}

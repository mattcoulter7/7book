"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { SceneFrame } from "@7book/book/types";
import { useWorkspace } from "./workspace-client";

type Point = { x: number; y: number };
const clamp = (value: number, size: number) => Math.max(size / 2, Math.min(1 - size / 2, value));

export function PhotoCrop({ frame, project, memory, revision }: { frame: SceneFrame; project: string; memory: string; revision: number }) {
  const width = frame.crop.w / frame.width;
  const height = frame.crop.h / frame.height;
  const horizontal = width < .999;
  const vertical = height < .999;
  const savedX = frame.crop.x / frame.width + width / 2;
  const savedY = frame.crop.y / frame.height + height / 2;
  const [point, setPoint] = useState<Point>({ x: savedX, y: savedY });
  const surface = useRef<HTMLButtonElement>(null);
  const action = useRef<{ id: number; x: number; y: number; width: number; height: number; start: Point; next: Point } | null>(null);
  const unsaved = useRef(false);
  const currentRevision = useRef(revision);
  const { busy, error, mutate } = useWorkspace(project);
  useEffect(() => { surface.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    currentRevision.current = Math.max(currentRevision.current, revision);
    if (!action.current && !unsaved.current) setPoint({ x: savedX, y: savedY });
  }, [revision, savedX, savedY]);
  const image = `/api/photos/${frame.asset}/preview`;
  const fixed = { x: (1 - width) / 2, y: (1 - height) / 2 };

  function save(next: Point) {
    unsaved.current = true;
    void mutate({ type: "memory", memory, input: { op: "focal", revision: currentRevision.current, asset: frame.asset, point: next } }, (result) => {
      unsaved.current = false;
      if (result.revision) currentRevision.current = Number(result.revision);
    });
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const drag = action.current;
    if (!drag || event.pointerId !== drag.id) return;
    drag.next = { x: clamp(drag.start.x - (event.clientX - drag.x) / drag.width, width),
      y: clamp(drag.start.y - (event.clientY - drag.y) / drag.height, height) };
    setPoint(drag.next);
  }

  function finish(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const drag = action.current;
    if (!drag || event.pointerId !== drag.id) return;
    action.current = null;
    if (!commit) setPoint(drag.start);
    else if (drag.next.x !== drag.start.x || drag.next.y !== drag.start.y) save(drag.next);
  }

  function adjust(event: KeyboardEvent<HTMLButtonElement>) {
    if (!event.key.startsWith("Arrow")) return;
    event.preventDefault();
    event.stopPropagation();
    const x = horizontal ? Number(event.key === "ArrowLeft") - Number(event.key === "ArrowRight") : 0;
    const y = vertical ? Number(event.key === "ArrowUp") - Number(event.key === "ArrowDown") : 0;
    if (!x && !y) return;
    if (busy) return;
    const next = { x: clamp(point.x + x * .035, width), y: clamp(point.y + y * .035, height) };
    setPoint(next);
    save(next);
  }

  return <div className="lightbox-info crop-controls">
    <p id="crop-help">Drag {horizontal ? "left or right" : "up or down"} to position the photo. Arrow keys also move it.</p>
    <button ref={surface} type="button" className="crop-surface" aria-label="Position photo in its frame" aria-describedby="crop-help"
      aria-busy={busy} style={{ aspectRatio: frame.width + " / " + frame.height, cursor: horizontal ? "ew-resize" : "ns-resize",
        "--crop-height": `${50 * frame.width / frame.height}dvh` } as CSSProperties}
      onKeyDown={adjust} onPointerDown={(event) => {
        if (busy || !event.isPrimary || event.button !== 0) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        event.currentTarget.setPointerCapture(event.pointerId);
        action.current = { id: event.pointerId, x: event.clientX, y: event.clientY, width: bounds.width, height: bounds.height, start: point, next: point };
      }} onPointerMove={move} onPointerUp={(event) => finish(event, true)} onPointerCancel={(event) => finish(event, false)}
      onLostPointerCapture={(event) => finish(event, false)}>
      <img className="crop-overhang" src={image} alt="" draggable={false}
        style={{ transform: `translate(${(.5 - point.x) * 100}%, ${(.5 - point.y) * 100}%)` }} />
      <span style={{ position: "absolute", inset: 0, clipPath: `inset(${fixed.y * 100}% ${fixed.x * 100}%)` }}>
        <img src={image} alt="" draggable={false} style={{ transform: `translate(${(.5 - point.x) * 100}%, ${(.5 - point.y) * 100}%)` }} />
      </span>
      <span aria-hidden="true" className="crop-outline" style={{ left: fixed.x * 100 + "%", top: fixed.y * 100 + "%", width: width * 100 + "%", height: height * 100 + "%" }} />
    </button>
    {busy && <small role="status">Saving crop…</small>}
    {error && <div role="alert">{error} <button className="quiet" type="button" onClick={() => save(point)}>Save crop again</button></div>}
  </div>;
}

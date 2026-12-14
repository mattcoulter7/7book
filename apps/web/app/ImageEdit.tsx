"use client";

import { RotateCcw, RotateCw } from "lucide-react";
import { useRef, useState, type PointerEvent } from "react";
import { fullCrop, type CropRectangle, type PhotoTransform } from "@7book/contracts/photo-edit";

type Direction = "nw" | "ne" | "sw" | "se" | "move";
const clamp = (value: number, lower: number, upper: number) => Math.max(lower, Math.min(upper, value));

function adjust(crop: CropRectangle, handle: Direction, x: number, y: number): CropRectangle {
  if (handle === "move") return { ...crop, x: clamp(crop.x + x, 0, 1 - crop.width), y: clamp(crop.y + y, 0, 1 - crop.height) };
  const east = handle.endsWith("e"), south = handle.startsWith("s");
  const right = east ? clamp(crop.x + crop.width + x, crop.x + .04, 1) : crop.x + crop.width;
  const left = east ? crop.x : clamp(crop.x + x, 0, right - .04);
  const bottom = south ? clamp(crop.y + crop.height + y, crop.y + .04, 1) : crop.y + crop.height;
  const top = south ? crop.y : clamp(crop.y + y, 0, bottom - .04);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function ImageEdit({ asset, width, height, revision, edited, suggestedTurn, close, saved }: {
  asset: string; width: number; height: number; revision: number; edited: boolean;
  suggestedTurn?: PhotoTransform["turn"]; close: () => void; saved: () => void;
}) {
  const [crop, setCrop] = useState(fullCrop);
  const [turn, setTurn] = useState<number>(suggestedTurn ?? 0);
  const [aspect, setAspect] = useState(width / height);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; crop: CropRectangle; handle: Direction }>(null);
  const changed = turn !== 0 || crop !== fullCrop;
  const cropping = crop !== fullCrop;

  function start(event: PointerEvent<HTMLButtonElement>, handle: Direction) {
    if (event.button !== 0 || busy) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, crop, handle };
  }

  async function apply(restore = false) {
    setBusy(true);
    setIssue("");
    try {
      const input = restore ? { op: "restore", revision } : { op: "edit", revision, turn, crop };
      const response = await fetch(`/api/photos/${asset}/edit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? "Could not apply the edit.");
      saved();
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "Could not apply the edit.");
    } finally { setBusy(false); }
  }

  function handle(direction: Direction, label: string) {
    return <button type="button" className={"crop-handle crop-" + direction} aria-label={label}
      disabled={busy || !!turn} onPointerDown={(event) => start(event, direction)}
      onPointerMove={(event) => {
        const origin = drag.current;
        const bounds = stage.current?.getBoundingClientRect();
        if (!origin || !bounds || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        setCrop(adjust(origin.crop, origin.handle, (event.clientX - origin.x) / bounds.width, (event.clientY - origin.y) / bounds.height));
      }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      onKeyDown={(event) => {
        const directionKeys: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
        const offset = directionKeys[event.key];
        if (!offset) return;
        event.preventDefault();
        event.stopPropagation();
        const step = event.shiftKey ? .05 : .01;
        setCrop((current) => adjust(current, direction, offset[0] * step, offset[1] * step));
      }} />;
  }

  return <section className="image-edit" aria-label="Crop and rotate photo" aria-busy={busy}>
    <div className="image-edit-stage" ref={stage} style={{ "--photo-ratio": aspect } as React.CSSProperties}>
      <img src={`/api/photos/${asset}/preview?v=${revision}`} alt="Photo being edited" draggable={false}
        onLoad={(event) => {
          const image = event.currentTarget;
          if (image.naturalWidth && image.naturalHeight) setAspect(image.naturalWidth / image.naturalHeight);
        }} style={{ transform: `rotate(${turn}deg) scale(${turn % 180 ? Math.min(aspect, 1 / aspect) : 1})` }} />
      {!turn && <div className="crop-selection" style={{ left: crop.x * 100 + "%", top: crop.y * 100 + "%",
        width: crop.width * 100 + "%", height: crop.height * 100 + "%" }}>
        {handle("move", "Move crop")}
        {handle("nw", "Resize crop from top left")}{handle("ne", "Resize crop from top right")}
        {handle("sw", "Resize crop from bottom left")}{handle("se", "Resize crop from bottom right")}
      </div>}
    </div>
    <div className="photo-actions" aria-label="Photo edit controls">
      <button className="icon-button" type="button" disabled={busy || cropping} title="Rotate left" aria-label="Rotate left"
        onClick={() => setTurn((degrees) => (degrees + 270) % 360)}><RotateCcw size={20} /></button>
      <button className="icon-button" type="button" disabled={busy || cropping} title="Rotate right" aria-label="Rotate right"
        onClick={() => setTurn((degrees) => (degrees + 90) % 360)}><RotateCw size={20} /></button>
      <button type="button" className="coral" disabled={busy || !changed} onClick={() => void apply()}>Apply edit</button>
      <button className="quiet" type="button" disabled={busy} onClick={close}>Cancel</button>
      {edited && <button className="quiet" type="button" disabled={busy} onClick={() => void apply(true)}>Restore original</button>}
    </div>
    {issue && <p role="alert">{issue}</p>}
  </section>;
}

"use client";

import { useId, useEffect, useRef, useState } from "react";

type Point = { x: number; y: number };
const bound = (value: number, max: number) => Math.min(max, Math.max(0, value));

export function ProfilePhotoCrop({ source, busy, cancel, save }: {
  source: string; busy: boolean; cancel: () => void; save: (photo: Blob) => void;
}) {
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [center, setCenter] = useState<Point>({ x: .5, y: .5 });
  const [zoom, setZoom] = useState(1);
  const [issue, setIssue] = useState("");
  const image = useRef<HTMLImageElement>(null);
  const drag = useRef<Point | undefined>(undefined);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => { frame.current?.focus(); }, []);
  const instructions = useId();
  const { width, height } = dimensions;
  const size = Math.min(width, height) / zoom;
  const left = bound(center.x * width - size / 2, width - size);
  const top = bound(center.y * height - size / 2, height - size);

  function pan(x: number, y: number) {
    if (!size) return;
    setCenter((current) => {
      const currentLeft = bound(current.x * width - size / 2, width - size);
      const currentTop = bound(current.y * height - size / 2, height - size);
      return { x: (bound(currentLeft + x * size, width - size) + size / 2) / width,
        y: (bound(currentTop + y * size, height - size) + size / 2) / height };
    });
  }

  function confirm() {
    if (!size || !image.current) return;
    const output = document.createElement("canvas");
    output.width = output.height = 256;
    const canvas = output.getContext("2d");
    if (!canvas) { setIssue("Could not prepare this crop."); return; }
    canvas.fillStyle = "#fff";
    canvas.fillRect(0, 0, 256, 256);
    canvas.drawImage(image.current, left, top, size, size, 0, 0, 256, 256);
    output.toBlob((photo) => {
      if (photo) save(photo);
      else setIssue("Could not prepare this crop.");
    }, "image/jpeg", .93);
  }

  return <div className="profile-crop">
    <h3>Crop profile photo</h3>
    <div ref={frame} className="profile-crop-frame" role="group" tabIndex={0} aria-label="Square crop with circular preview"
      aria-describedby={instructions} onKeyDown={(event) => {
        const direction = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
        if (!direction || busy) return;
        event.preventDefault();
        pan(direction[0] * .04, direction[1] * .04);
      }} onPointerDown={(event) => {
        if (!size || busy || event.button !== 0 || !event.isPrimary) return;
        drag.current = { x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      }} onPointerMove={(event) => {
        if (!drag.current || !event.isPrimary) return;
        const span = event.currentTarget.clientWidth;
        pan((drag.current.x - event.clientX) / span, (drag.current.y - event.clientY) / span);
        drag.current = { x: event.clientX, y: event.clientY };
      }} onLostPointerCapture={() => { drag.current = undefined; }}>
      <img ref={image} src={source} alt="" draggable={false}
        style={size ? { width: width / size * 100 + "%", height: height / size * 100 + "%",
          left: -left / size * 100 + "%", top: -top / size * 100 + "%" } : { visibility: "hidden" }}
        onLoad={(event) => setDimensions({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        onError={() => setIssue("Could not open this photo. Choose another one.")} />
    </div>
    <small id={instructions}>Drag the photo or use the arrow keys to frame it.</small>
    <label>Zoom <input type="range" min={1} max={4} step={.01} value={zoom} disabled={!size || busy}
      onChange={(event) => setZoom(event.currentTarget.valueAsNumber)} /></label>
    <div className="photo-actions">
      <button type="button" disabled={!size || busy} onClick={confirm}>Use profile photo</button>
      <button type="button" className="quiet" disabled={busy} onClick={cancel}>Cancel</button>
    </div>
    {issue && <p role="alert">{issue}</p>}
  </div>;
}

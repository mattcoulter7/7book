"use client";

import { useEffect, useRef, useState } from "react";
import { ImageOff } from "lucide-react";

const callbacks = new Map<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;

function observeThumbnail(image: HTMLImageElement, callback: (visible: boolean) => void) {
  if (!observer) observer = new IntersectionObserver(entries => {
    for (const entry of entries) callbacks.get(entry.target)?.(entry.isIntersecting && entry.intersectionRatio > 0);
  });
  const active = observer;
  callbacks.set(image, callback);
  active.observe(image);
  return () => {
    callbacks.delete(image);
    active.unobserve(image);
    if (callbacks.size === 0) { active.disconnect(); observer = undefined; }
  };
}

const retryDelays = [3000, 5000, 8000];

export function GalleryThumbnail({ asset, eager, descriptionId }: { asset: string; eager: boolean; descriptionId: string }) {
  const image = useRef<HTMLImageElement>(null);
  const [retry, setRetry] = useState<{ attempt: number; nonce: string }>();
  const [failed, setFailed] = useState(false);
  const attempt = retry?.attempt ?? 0;

  useEffect(() => {
    const node = image.current;
    if (!node || failed) return;
    let visible = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => clearTimeout(timer);
    const loaded = () => node.complete && node.naturalWidth > 0;
    const schedule = () => {
      clear();
      if (!visible || document.hidden || loaded()) return;
      timer = setTimeout(() => {
        if (!visible || document.hidden || loaded()) return;
        if (attempt === retryDelays.length - 1) setFailed(true);
        else setRetry({ attempt: attempt + 1, nonce: crypto.randomUUID() });
      }, retryDelays[attempt]);
    };
    const stop = observeThumbnail(node, inView => {
      visible = inView;
      if (inView) document.addEventListener("visibilitychange", schedule);
      else document.removeEventListener("visibilitychange", schedule);
      schedule();
    });
    node.addEventListener("load", clear);
    node.addEventListener("error", schedule);
    return () => {
      clear();
      stop();
      node.removeEventListener("load", clear);
      node.removeEventListener("error", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [asset, attempt, failed]);

  // The retry has the same server-authorised, private no-store thumbnail URL.
  // A fresh query avoids sharing an unfinished request with a removed tile.
  return <>
    {failed ? <span title="Photo preview unavailable"><ImageOff aria-hidden="true" /></span> :
      <img ref={image} src={`/api/photos/${asset}/thumbnail${retry ? `?previewRetry=${retry.nonce}` : ""}`}
        alt="" draggable={false} loading={eager || retry ? "eager" : "lazy"} decoding="async" />}
    <span id={descriptionId} className="sr-only">{failed ? "Photo preview unavailable" : ""}</span>
  </>;
}

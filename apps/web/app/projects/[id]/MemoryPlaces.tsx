"use client";

import { useEffect, useRef, useState } from "react";
import type { Destination } from "@7book/domain/memory-order";

export function useMemoryPlaces<T extends HTMLElement = HTMLSpanElement>(destinations: Destination[], startVisible = false) {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(startVisible);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const missing = JSON.stringify(destinations.flatMap(({ name, googlePlaceId }) => !name && googlePlaceId ? [googlePlaceId] : []));
  useEffect(() => {
    if (visible || !ref.current || missing === "[]") return;
    const watch = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); watch.disconnect(); }
    });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [visible, missing]);
  useEffect(() => {
    if (!visible || missing === "[]") return;
    let active = true;
    void (async () => {
      const { googleMapsKey, googleVenue } = await import("../../google-place-map");
      const key = await googleMapsKey();
      if (!key || !active) return;
      const ids: string[] = JSON.parse(missing);
      for (let index = 0; active && index < ids.length; index += 4) {
        const batch = await Promise.all(ids.slice(index, index + 4).map(async (id) => {
          const venue = await googleVenue(key, id).catch(() => null);
          return [id, venue?.label ?? ""] as const;
        }));
        if (active) setLabels((previous) => ({ ...previous, ...Object.fromEntries(batch) }));
      }
    })().catch(() => {});
    return () => { active = false; };
  }, [missing, visible]);
  const places = destinations.map((item) => ({
    ...item, name: item.name || (item.googlePlaceId && labels[item.googlePlaceId]) || null,
    fromGoogle: Boolean(!item.name && item.googlePlaceId && labels[item.googlePlaceId]),
  }));
  const text = [...new Map(places.flatMap(({ name }) => name ? [[name.toLowerCase(), name] as const] : [])).values()].join(", ");
  return { ref, places, text, fromGoogle: places.some(({ fromGoogle }) => fromGoogle),
    hasUnnamed: places.some(({ name }) => !name) };
}

export function MapsAttribution() {
  return <small className="google-place-attribution" translate="no">Google Maps</small>;
}

"use client";

import { useEffect, useId, useState } from "react";
import { timezone } from "@7book/contracts";

const zones = ["UTC", ...Intl.supportedValuesOf("timeZone")];
const aliases: Record<string, string> = { "São Paulo": "America/Sao_Paulo", "Zürich": "Europe/Zurich",
  "Montréal": "America/Toronto", "Ciudad de México": "America/Mexico_City", "Kolkata": "Asia/Calcutta" };
const normalize = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replaceAll("_", " ");
const names = (zone: string) => [zone, ...Object.entries(aliases).filter(([, id]) => id === zone).map(([label]) => label)];

export function TimezoneSelect({ value, description, onChange, suggestBrowser }: {
  value: string; description?: string; onChange?: (value: string) => void; suggestBrowser?: boolean;
}) {
  const selectId = useId();
  const initial = timezone.safeParse(value);
  const [selected, setSelected] = useState(initial.success ? initial.data : "");
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (suggestBrowser) {
      const browser = timezone.safeParse(Intl.DateTimeFormat().resolvedOptions().timeZone);
      if (browser.success) setSelected(browser.data);
    }
  }, [suggestBrowser]);
  const queryParts = normalize(query).trim().split(/\s+/u).filter(Boolean);
  const filtered = zones.filter((zone) => names(zone).some((name) => queryParts.every((part) => normalize(name).includes(part))));
  const options = selected && !filtered.includes(selected) ? [selected, ...filtered] : filtered;

  return <span className="zone-control">
    <input aria-label="Search timezones" type="search" placeholder="Search timezones" value={query}
      onChange={(event) => setQuery(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          document.getElementById(selectId)?.focus();
        }
        if (event.key === "Enter" && filtered.length === 1) {
          event.preventDefault(); setSelected(filtered[0]); onChange?.(filtered[0]);
        }
      }} />
    <select id={selectId} aria-label="IANA timezone" name="timezone" required value={selected} aria-describedby={description}
      onChange={(event) => { setSelected(event.currentTarget.value); onChange?.(event.currentTarget.value); }}>
      <option value="" disabled>{initial.success ? "Choose a timezone" : "Replace the saved timezone"}</option>
      {options.map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
    </select>
    {query && !filtered.length && <small>No matching timezones.</small>}
  </span>;
}

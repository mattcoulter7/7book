import ICAL from "ical.js";
import { captureInstantInZone } from "@7book/clustering/metadata";
import { contextHash, observation, textFragment, type ContextObservation, type ParsedContext } from "./context-types";

type CalendarComponent = InstanceType<typeof ICAL.Component>;
type CalendarTime = InstanceType<typeof ICAL.Time>;
type CalendarObservation = ContextObservation & { id?: string };
const eventProperties = new Set(["uid", "dtstart", "dtend", "duration", "rrule", "rdate", "exdate", "recurrence-id", "sequence", "dtstamp", "status"]);
const timezoneProperties = new Set(["tzid", "dtstart", "tzoffsetfrom", "tzoffsetto", "rrule", "rdate", "tzname"]);

function cleanTimezone(component: CalendarComponent) {
  const [name, properties, children] = component.toJSON();
  return [name, properties.filter((p: unknown[]) => timezoneProperties.has(String(p[0]))), children.filter((c: unknown[]) => ["standard", "daylight"].includes(String(c[0])))
    .map((c: any[]) => [c[0], c[1].filter((p: unknown[]) => timezoneProperties.has(String(p[0]))), []])];
}

function explicitTime(time: CalendarTime | null, zone?: string) {
  if (!time || time.isDate) return null;
  const value = time.toString();
  if (value.endsWith("Z")) return time.toJSDate().toISOString();
  const tzid = zone || time.zone.tzid;
  if (!tzid || tzid === "floating" || tzid === "local") return null;
  try { return captureInstantInZone(value.slice(0, 19), tzid)?.instant ?? null; }
  catch {
    // Embedded VTIMEZONE definitions can represent non-IANA IDs. A floating
    // unresolved zone cannot be safely localised.
    return time.zone.tzid === tzid && time.zone !== ICAL.Timezone.localTimezone ? time.toJSDate().toISOString() : null;
  }
}

function eventZone(component: CalendarComponent, property: string) {
  const zone = component.getFirstProperty(property)?.getParameter("tzid");
  return typeof zone === "string" ? zone : undefined;
}

export function parseCalendar(text: string): ParsedContext {
  const calendar = new ICAL.Component(ICAL.parse(text.replace(/^\uFEFF/u, "")));
  if (calendar.name !== "vcalendar") throw new Error("Unsupported calendar");
  const timezones = calendar.getAllSubcomponents("vtimezone").slice(0, 32).map(cleanTimezone);
  const observations: ContextObservation[] = [];
  let skipped = 0;
  for (const component of calendar.getAllSubcomponents("vevent")) {
    if (observations.length >= 20_000) throw new Error("Too many calendar events");
    const uid = component.getFirstPropertyValue("uid");
    const start = component.getFirstPropertyValue("dtstart");
    const end = component.getFirstPropertyValue("dtend");
    const location = textFragment(component.getFirstPropertyValue("location"), 250);
    const status = String(component.getFirstPropertyValue("status") ?? "").toLowerCase();
    const declined = component.getAllProperties("attendee").some((entry) => String(entry.getParameter("partstat")).toLowerCase() === "declined");
    const cancelled = status === "cancelled" || status === "tentative" || declined;
    if (typeof uid !== "string" || uid.length > 1000 || !(start instanceof ICAL.Time) && !cancelled) { skipped++; continue; }
    const recurrenceId = component.getFirstPropertyValue("recurrence-id")?.toString() ?? "master";
    const recurring = component.hasProperty("rrule") || component.hasProperty("rdate") || recurrenceId !== "master";
    const virtual = location && /https?:\/\/|\b(?:zoom|google meet|online|microsoft teams)\b/iu.test(location);
    const zone = eventZone(component, "dtstart");
    const startAt = start instanceof ICAL.Time ? explicitTime(start, zone) : null;
    const endAt = end instanceof ICAL.Time ? explicitTime(end, eventZone(component, "dtend") ?? zone) : null;
    const precision = start instanceof ICAL.Time && start.isDate ? "date" : startAt ? "interval" : "floating";
    if ((!location || virtual || precision === "date") && !cancelled) { skipped++; continue; }
    if (endAt && startAt && endAt < startAt) { skipped++; continue; }
    // Only timing and recurrence fields are persisted. Never store event titles,
    // descriptions, attendee identities, links, alarms or arbitrary properties.
    const safe = new ICAL.Component("vevent");
    for (const property of component.getAllProperties()) if (eventProperties.has(property.name)) {
      if (property.name === "uid") safe.addPropertyWithValue("uid", contextHash(uid));
      else safe.addProperty(new ICAL.Property(structuredClone(property.toJSON())));
    }
    const first = location?.split(",")[0]?.trim() ?? "";
    const name = /^\d/u.test(first) ? null : textFragment(first);
    const address = location && (/\d/u.test(first) || location.includes(",")) ? location : null;
    const sequence = Number(component.getFirstPropertyValue("sequence") ?? 0);
    const stamp = component.getFirstPropertyValue("dtstamp");
    observations.push(observation("plan", [uid, recurrenceId], { start: startAt, end: endAt, precision,
      name: virtual ? null : name, address: virtual ? null : address, status: cancelled ? "cancelled" : "active",
      details: { event: safe.toJSON(), timezones, recurring, recurrenceId, sequence: Number.isSafeInteger(sequence) ? sequence : 0,
        modified: stamp instanceof ICAL.Time ? explicitTime(stamp) : null } }, ["calendar", uid]));
  }
  return { product: "calendar", format: "iCalendar", observations, skipped };
}

/** Expand only the bounded window being resolved. Floating/ambiguous times remain
 *  clues without a verified instant, and never establish attendance. */
export function calendarOccurrences(rows: CalendarObservation[], from: number, to: number) {
  const result: CalendarObservation[] = [];
  for (const group of Map.groupBy(rows, (row) => row.origin).values()) {
    const latest = [...Map.groupBy(group, (row) => row.recordKey).values()].map((versions) => versions.sort((a, b) =>
      Number(b.details.sequence ?? 0) - Number(a.details.sequence ?? 0) || String(b.details.modified ?? "").localeCompare(String(a.details.modified ?? "")) ||
      Number(b.status === "cancelled") - Number(a.status === "cancelled"))[0]);
    const master = latest.find((row) => row.details.recurrenceId === "master");
    if (!master || master.status === "cancelled" || master.precision === "date") continue;
    try {
      const calendar = new ICAL.Component("vcalendar");
      const zones = new Set<string>();
      for (const row of latest) for (const zone of (row.details.timezones ?? []) as any[][]) {
        const component = new ICAL.Component(structuredClone(zone));
        const id = String(component.getFirstPropertyValue("tzid"));
        if (!zones.has(id)) { calendar.addSubcomponent(component); zones.add(id); }
      }
      const components = new Map<CalendarComponent, CalendarObservation>();
      for (const row of latest) {
        const component = new ICAL.Component(structuredClone(row.details.event) as any[]);
        if (!component.hasProperty("dtstart") && row.status === "cancelled" && component.hasProperty("recurrence-id")) {
          component.addPropertyWithValue("dtstart", component.getFirstPropertyValue("recurrence-id"));
        }
        calendar.addSubcomponent(component); components.set(component, row);
      }
      const masterComponent = [...components].find(([, row]) => row === master)![0];
      const event = new ICAL.Event(masterComponent, { exceptions: [...components.keys()].filter((component) => component !== masterComponent) });
      const seen = new Set<string>();
      function append(item: InstanceType<typeof ICAL.Event>, start: CalendarTime, end: CalendarTime) {
        const row = components.get(item.component) ?? master!;
        if (row.status === "cancelled" || start.isDate) return;
        const first = explicitTime(start, eventZone(item.component, "dtstart"));
        const last = explicitTime(end, eventZone(item.component, "dtend") ?? eventZone(item.component, "dtstart"));
        const wall = start.toString().slice(0, 19);
        if (first && last && (Date.parse(last) < from || Date.parse(first) > to || Date.parse(last) < Date.parse(first))) return;
        if (!first && (Date.parse(wall + "Z") < from - 86_400_000 || Date.parse(wall + "Z") > to + 86_400_000)) return;
        const key = row.origin + ":" + (first ?? wall);
        if (seen.has(key)) return;
        seen.add(key);
        result.push({ ...row, start: first, end: last, precision: first && last ? "interval" : "floating", details: { wall, wallEnd: end.toString().slice(0, 19) } });
      }
      if (event.isRecurring()) {
        const iterator = event.iterator();
        let earlierShift=0;
        for(const component of components.keys()){
          const recurrence=component.getFirstProperty("recurrence-id");
          if(String(recurrence?.getParameter("range")??"").toUpperCase()!=="THISANDFUTURE")continue;
          const original=recurrence?.getFirstValue(),moved=component.getFirstPropertyValue("dtstart");
          if(original instanceof ICAL.Time&&moved instanceof ICAL.Time){
            const shift=Date.parse(original.toString().slice(0,19)+"Z")-Date.parse(moved.toString().slice(0,19)+"Z");
            if(Number.isFinite(shift))earlierShift=Math.max(earlierShift,shift);
          }
        }
        for (let count = 0; count < 20_000; count++) {
          const occurrence = iterator.next();
          if (!occurrence || Date.parse(occurrence.toString().slice(0, 19) + "Z") > to + 2 * 86_400_000 + earlierShift) break;
          const detail = event.getOccurrenceDetails(occurrence);
          append(detail.item, detail.startDate, detail.endDate);
        }
        // A moved instance can land in this window even when its original slot is outside it.
        for (const [component, row] of components) if (row !== master && component.hasProperty("dtstart")) {
          const moved = new ICAL.Event(component);
          append(moved, moved.startDate, moved.endDate);
        }
      } else append(event, event.startDate, event.endDate);
    } catch { /* Unsupported recurrence is not evidence. */ }
  }
  return result;
}

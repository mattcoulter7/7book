"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type Item = { id: string; title: string; action: string; url: string; text: string | null; createdAt: string; readAt: string | null };
type Snapshot = { latest: Item[]; unread: number; hasOlder: boolean };

export function NotificationFeed({ initial, timezone }: { initial: Snapshot; timezone: string }) {
  const [latest, setLatest] = useState(initial);
  const [older, setOlder] = useState<Item[]>([]);
  const [olderAtEnd, setOlderAtEnd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const stream = new EventSource("/api/notifications?stream=1");
    const receive = (event: MessageEvent<string>) => setLatest(JSON.parse(event.data) as Snapshot);
    stream.addEventListener("notifications", receive);
    return () => stream.close();
  }, []);
  const items = [...new Map([...older, ...latest.latest].map((entry) => [entry.id, entry])).values()]
    .sort((a, b) => a.id.length === b.id.length ? b.id.localeCompare(a.id) : b.id.length - a.id.length);
  const format = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  async function mark(id?: string) {
    setBusy(true);
    setError("");
    try {
      const reply = await fetch("/api/notifications", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { id } : { all: true }) });
      if (!reply.ok) throw new Error();
      const readAt = new Date().toISOString();
      const update = (rows: Item[]) => rows.map((row) => !id || row.id === id ? { ...row, readAt: row.readAt ?? readAt } : row);
      setLatest(await reply.json() as Snapshot);
      setOlder(update);
      setNotice(id ? "Notification marked as read." : "Notifications marked as read.");
    } catch { setError("Couldn’t update notifications. Try again."); }
    finally { setBusy(false); }
  }
  async function loadOlder() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/notifications?before=" + items.at(-1)!.id);
      if (!response.ok) throw new Error();
      const rows: Item[] = await response.json();
      setOlder((current) => [...current, ...rows]);
      setOlderAtEnd(rows.length < 30);
    } catch { setError("Couldn’t load older notifications. Try again."); }
    finally { setBusy(false); }
  }
  const unread = latest.unread;
  return <><div className="section-heading">
    <p>{unread ? `${unread} unread` : "You’re all caught up."}</p>
    {unread > 0 && <button type="button" className="quiet" disabled={busy} onClick={() => void mark()}>Mark all as read</button>}
  </div>
  {items.length > 0 && <ul className="service-list notification-list">{items.map((item) => <li key={item.id}>
    <div><strong>{item.title}</strong>{!item.readAt && <span className="notification-dot" aria-label="Unread" />}
      {item.text && <p>{item.text}</p>}<small>{format.format(new Date(item.createdAt))}</small>
      <p><Link href={item.url}>{item.action}</Link></p>
    </div>
    {!item.readAt && <button type="button" className="quiet" disabled={busy} onClick={() => void mark(item.id)}>Mark read</button>}
  </li>)}</ul>}
  {latest.hasOlder && !olderAtEnd && items.length > 0 && <button type="button" className="quiet" disabled={busy} onClick={() => void loadOlder()}>Load older notifications</button>}
  {error && <p role="alert">{error}</p>}
  <p className="sr-only" role="status">{notice}</p></>;
}

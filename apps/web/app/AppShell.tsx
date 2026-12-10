"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, BookOpen, Images, PanelTop, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useUploadStatus } from "./UploadManager";
import { SignOut } from "./SignOut";
import type { readActivity } from "@7book/domain/activity";

type Item = Awaited<ReturnType<typeof readActivity>>[number];
export function AppShell({ name, external, children }: { name: string; external: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const project = /^\/projects\/([a-f0-9-]{36})$/iu.exec(pathname)?.[1];
  const [activity, setActivity] = useState<Item[]>([]);
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const toggle = useRef<HTMLButtonElement>(null);
  const profileToggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const uploads = useUploadStatus();
  const dismissKey = "7book-activity-dismissed";
  useEffect(() => {
    try { setDismissed(JSON.parse(sessionStorage.getItem(dismissKey) ?? "[]")); } catch {}
  }, []);

  useEffect(() => {
    const stream = new EventSource("/api/activity?stream=1");
    const abort = new AbortController();
    let pending = false;
    let streamVersion = 0;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      const version = streamVersion;
      try {
        const response = await fetch("/api/activity?snapshot=1", { signal: abort.signal });
        const items = response.ok ? await response.json() : null;
        if (items && !abort.signal.aborted && version === streamVersion) setActivity(items);
      } catch {} finally { pending = false; }
    };
    stream.addEventListener("activity", (event: MessageEvent<string>) => {
      if (abort.signal.aborted) return;
      streamVersion++;
      setActivity(JSON.parse(event.data));
      window.dispatchEvent(new Event("7book-photo-activity"));
    });
    stream.onerror = () => { void refresh(); };
    void refresh();
    const timer = window.setInterval(refresh, 8000);
    return () => { abort.abort(); stream.close(); window.clearInterval(timer); };
  }, []);

  useEffect(() => { if (open) panel.current?.focus({ preventScroll: true }); }, [open]);
  const shown = activity.filter((item) => item.status !== "Ready" || !dismissed.includes(item.id));
  const active = (activity[0]?.currentTotal ?? 0) + uploads.count;
  const fresh = shown.some((item) => item.status === "Ready" && item.finished && Date.now() - new Date(item.finished).getTime() < 90_000);
  const groups = [...Map.groupBy(shown, (item) => item.asset ?? item.id)];
  const bytes = (count: number) => count < 1024 ** 2 ? Math.round(count / 1024) + " KB" : (count / 1024 ** 2).toFixed(1) + " MB";
  function closeActivity() {
    (active || fresh ? toggle.current : profileToggle.current)?.focus({ preventScroll: true });
    setOpen(false);
  }
  function dismiss() {
    const next = [...new Set([...dismissed, ...shown.filter((item) => item.status === "Ready").map((item) => item.id)])].slice(-160);
    setDismissed(next);
    sessionStorage.setItem(dismissKey, JSON.stringify(next));
    requestAnimationFrame(() => panel.current?.focus({ preventScroll: true }));
  }
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]?.toUpperCase()).join("") || "7";
  return <>
    <header className="site-header rail wave-rail">
      <div className="identity"><Link className="wordmark" href="/">7book</Link><span className="pill">Free beta</span></div>
      <nav aria-label="Workspace">
        <Link href="/" aria-current={pathname === "/" ? "page" : undefined}><BookOpen size={18} /> My books</Link>
        <Link href="/photos" aria-current={pathname === "/photos" ? "page" : undefined}><Images size={18} /> All photos</Link>
        {project && <div className="rail-book">
          <small>Current book</small>
          <Link href={pathname + "?view=memories"}><PanelTop size={17} /> Memories</Link>
          <Link href={pathname + "?view=book"}><BookOpen size={17} /> Book preview</Link>
        </div>}
      </nav>
      <div className="rail-profile" onKeyDown={(event) => { if (event.key === "Escape") setProfile(false); }}>
        {profile && <div className="profile-menu" id="profile-menu">
          <Link onClick={() => setProfile(false)} href="/profile">Profile</Link>
          <Link onClick={() => setProfile(false)} href="/billing">Billing · Free beta</Link>
          <button className="quiet" type="button" onClick={() => { setProfile(false); setOpen(true); }}>Recent activity</button>
          <SignOut />
        </div>}
        <button ref={profileToggle} type="button" className="quiet profile-toggle" aria-expanded={profile} aria-controls="profile-menu" onClick={() => setProfile(!profile)}>
          <span className="avatar" aria-hidden="true">{initials}</span><span>{name}</span> ▾
        </button>
      </div>
    </header>
    {(open || active > 0 || fresh) && <button ref={toggle} className="activity-trigger" type="button" aria-expanded={open}
      aria-controls="activity-overlay" onClick={() => open ? closeActivity() : setOpen(true)}>
      <Activity size={18} /> Activity {active > 0 && <span className="pill" aria-label={active + " current tasks"}>{active}</span>}
    </button>}
    {open && <aside ref={panel} tabIndex={-1} className="activity-overlay panel" id="activity-overlay" aria-label="Activity"
      onKeyDown={(event) => { if (event.key === "Escape") closeActivity(); }}>
      <div className="section-heading"><h2>Activity</h2><button className="icon-button" aria-label="Close activity" title="Close activity" onClick={closeActivity}><X size={19} /></button></div>
      {external && <p>Photo processing may send photos to an external service.</p>}
      {uploads.count > 0 && <div>
        <p>Uploading {uploads.count} {uploads.count === 1 ? "photo" : "photos"} · {bytes(uploads.bytes)} of {bytes(uploads.total)}</p>
        <progress aria-label="Photo transfer" max={uploads.total || 1} value={uploads.bytes} />
        {uploads.failed > 0 && <p>Some uploads need attention. Open the book?s photo uploads to resume them.</p>}
      </div>}
      {!shown.length && !uploads.count && <p>No recent activity.</p>}
      <ul className="activity-list">
        {groups.map(([key, items]) => {
          const item = items[0];
          const ready = items.filter((step) => step.status === "Ready").length;
          return <li key={key}>{item.asset && <img src={`/api/photos/${item.asset}/thumbnail`} width={38} height={38} loading="lazy" alt="" />}
            {items.length === 1 ? <span>{item.label}<small>{item.status}</small>
              {item.export && item.project && <Link href={"/projects/" + item.project + "?view=book"}>Open book</Link>}</span>
              : <details><summary>{item.label} · {ready}/{items.length} ready</summary>
                <ul>{items.map((step) => <li key={step.id}>{step.label} · {step.status}</li>)}</ul>
              </details>}
          </li>;
        })}
      </ul>
      {shown.some((item) => item.status === "Ready") && <button className="quiet" onClick={dismiss}>Clear completed</button>}
    </aside>}
    <div className="wave-content">{children}</div>
  </>;
}

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, BookOpen, Images, PanelTop, UserRound } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { SignOut } from "./SignOut";
import type { readActivity } from "@7book/domain/activity";

type Item = Awaited<ReturnType<typeof readActivity>>[number];
export function AppShell({ name, external, children }: { name: string; external: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const project = /^\/projects\/([a-f0-9-]{36})$/iu.exec(pathname)?.[1];
  const [activity, setActivity] = useState<Item[]>([]);
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState(false);
  const [scope, setScope] = useState("account");

  useEffect(() => {
    const query = scope === "project" && project ? "&project=" + project : "";
    const stream = new EventSource("/api/activity?stream=1" + query);
    let live = false;
    let pending = false;
    const abort = new AbortController();
    const refresh = async () => {
      if (live || pending) return;
      pending = true;
      try {
        const response = await fetch("/api/activity?snapshot=1" + query, { signal: abort.signal });
        if (response.ok && !abort.signal.aborted) setActivity(await response.json());
      } catch {} finally { pending = false; }
    };
    stream.addEventListener("activity", (event: MessageEvent<string>) => {
      if (abort.signal.aborted) return;
      live = true;
      setActivity(JSON.parse(event.data));
    });
    stream.onerror = () => { live = false; void refresh(); };
    void refresh();
    const timer = window.setInterval(refresh, 8000);
    return () => { abort.abort(); stream.close(); window.clearInterval(timer); };
  }, [project, scope]);

  useEffect(() => { if (!project) setScope("account"); }, [project]);
  const active = activity.filter((item) => item.status === "In progress" || item.status === "Waiting" || item.status === "Will try again").length;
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
      <button type="button" className="quiet rail-activity" aria-expanded={open} aria-controls="activity-drawer" onClick={() => setOpen(!open)}>
        <Activity size={18} /> Activity {active > 0 && <span className="pill">{active}</span>}
      </button>
      <div className="rail-profile" onKeyDown={(event) => { if (event.key === "Escape") setProfile(false); }}>
        {profile && <div className="profile-menu" id="profile-menu">
          <Link onClick={() => setProfile(false)} href="/profile">Profile</Link>
          <Link onClick={() => setProfile(false)} href="/billing">Billing · Free beta</Link>
          <SignOut />
        </div>}
        <button type="button" className="quiet profile-toggle" aria-expanded={profile} aria-controls="profile-menu" onClick={() => setProfile(!profile)}>
          <span className="avatar" aria-hidden="true">{initials}</span><span>{name}</span> ▾
        </button>
      </div>
    </header>
    {open && <aside className="activity-drawer panel" id="activity-drawer" aria-label="Photo activity"
      onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}>
      <div className="section-heading"><h2>Activity</h2><button className="quiet" onClick={() => setOpen(false)}>Close</button></div>
      {project && <div className="photo-actions" aria-label="Show activity for">
        <button className="quiet" aria-pressed={scope === "account"} onClick={() => setScope("account")}>All books</button>
        <button className="quiet" aria-pressed={scope === "project"} onClick={() => setScope("project")}>This book</button>
      </div>}
      <p>{external ? "Photo processing may send photos to an external service." : "Photo processing stays with this 7book installation."}</p>
      {!activity.length ? <p>No recent activity.</p> : <ul className="activity-list">
        {activity.map((item) => <li key={item.id}>{item.asset && <img src={`/api/photos/${item.asset}/thumbnail`} width={38} height={38} loading="lazy" alt="" />}
          <span>{item.label}<small>{item.status}</small></span>
        </li>)}
      </ul>}
    </aside>}
    <div className="wave-content">{children}</div>
  </>;
}

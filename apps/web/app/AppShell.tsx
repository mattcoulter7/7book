"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, Archive, Bell, BookOpen, CircleHelp, Images, PanelTop, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { stopActivity, useUploadStatus } from "./UploadManager";
import { SignOut } from "./SignOut";
import type { readActivity } from "@7book/domain/activity";

type Item = Awaited<ReturnType<typeof readActivity>>[number];
export function AppShell({ name, external, hosted, children }: { name: string; external: boolean; hosted: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const project = /^\/projects\/([a-f0-9-]{36})$/iu.exec(pathname)?.[1];
  const [activity, setActivity] = useState<Item[]>([]);
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [actionStatus, setActionStatus] = useState("");
  const [canceling, setCanceling] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const profileToggle = useRef<HTMLButtonElement>(null);
  const profileMenu = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const activityOpener = useRef<HTMLButtonElement | null>(null);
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
  useEffect(() => {
    if (!profile) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !profileMenu.current?.contains(event.target)) setProfile(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [profile]);
  const localIds = new Set(uploads.files.map((file) => file.transfer));
  const shown = activity.filter((item) => (!item.upload || !localIds.has(item.upload)) &&
    (!isComplete(item) || !dismissed.includes(item.id)));
  const transferring = uploads.count - uploads.failed;
  const active = (activity[0]?.currentTotal ?? 0) + uploads.files.filter((file) =>
    !file.failed && !activity.some((item) => item.cancelable && item.upload === file.transfer)).length;
  const fresh = shown.some((item) => item.status === "Ready" && item.finished && Date.now() - new Date(item.finished).getTime() < 90_000);
  const attention = shown.some((item) => needsAttention(item) && item.finished && Date.now() - new Date(item.finished).getTime() < 86_400_000);
  const showActivity = active > 0 || fresh || attention || uploads.failed > 0;
  const groups = [...Map.groupBy(shown, (item) => item.asset ?? item.upload ?? item.id)];
  const batches = [...Map.groupBy(uploads.files, (file) => file.project + "/" + (file.batch ?? file.id))];
  const bytes = (count: number) => count < 1024 ** 2 ? Math.round(count / 1024) + " KB" : (count / 1024 ** 2).toFixed(1) + " MB";
  function openActivity(from: HTMLButtonElement | null) {
    activityOpener.current = from;
    setActionStatus("");
    setOpen(true);
  }
  function closeActivity() {
    const opener = activityOpener.current;
    setOpen(false);
    (opener === toggle.current && !showActivity ? profileToggle.current : opener)?.focus({ preventScroll: true });
  }
  function dismiss() {
    const next = [...new Set([...dismissed, ...shown.filter(isComplete).map((item) => item.id)])].slice(-160);
    setDismissed(next);
    try { sessionStorage.setItem(dismissKey, JSON.stringify(next)); } catch {}
    requestAnimationFrame(() => panel.current?.focus({ preventScroll: true }));
  }
  async function cancel(action: () => Promise<unknown>) {
    setCanceling(true);
    setActionStatus("");
    try {
      const result = await action();
      setActionStatus(result && typeof result === "object" && "canceled" in result && !result.canceled
        ? "This item is no longer in progress." : "Cancellation requested.");
      void fetch("/api/activity?snapshot=1", { cache: "no-store" }).then(async (response) => {
        if (response.ok) setActivity(await response.json());
      }).catch(() => {});
      window.dispatchEvent(new Event("7book-photo-activity"));
    } catch { setActionStatus("Could not cancel. Check Activity and try again."); }
    finally { setCanceling(false); }
  }
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]?.toUpperCase()).join("") || "7";
  return <>
    <header className="site-header rail wave-rail">
      <div className="identity"><Link className="wordmark" href="/">7book</Link>{!hosted && <span className="pill">Free beta</span>}</div>
      <nav aria-label="Workspace">
        <Link href="/" aria-current={pathname === "/" ? "page" : undefined}><BookOpen size={18} /> My books</Link>
        <Link href="/photos" aria-current={pathname === "/photos" ? "page" : undefined}><Images size={18} /> All photos</Link>
        {hosted && <>
          <Link href="/archive" aria-current={pathname === "/archive" ? "page" : undefined}><Archive size={18} /> Archive</Link>
          <Link href="/notifications" aria-current={pathname === "/notifications" ? "page" : undefined}><Bell size={18} /> Notifications</Link>
          <Link href="/help" aria-current={pathname === "/help" ? "page" : undefined}><CircleHelp size={18} /> Help</Link>
        </>}
        {project && <div className="rail-book">
          <small>Current book</small>
          <Link href={pathname + "?view=memories"}><PanelTop size={17} /> Memories</Link>
          <Link href={pathname + "?view=book"}><BookOpen size={17} /> Book preview</Link>
        </div>}
      </nav>
      <div ref={profileMenu} className="rail-profile" onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setProfile(false);
      }} onKeyDown={(event) => {
        if (event.key === "Escape" && profile) {
          event.stopPropagation();
          setProfile(false);
          profileToggle.current?.focus({ preventScroll: true });
        }
      }}>
        <button ref={profileToggle} type="button" className="quiet profile-toggle" aria-expanded={profile}
          aria-controls={profile ? "profile-menu" : undefined} onClick={() => setProfile(!profile)}>
          <span className="avatar" aria-hidden="true">{initials}</span><span>{name}</span> ▾
        </button>
        {profile && <div className="profile-menu" id="profile-menu">
          <Link onClick={() => setProfile(false)} href="/profile">{hosted ? "Account" : "Profile"}</Link>
          {hosted && <Link onClick={() => setProfile(false)} href="/billing">Billing &amp; credits</Link>}
          {hosted && <>
            <Link onClick={() => setProfile(false)} href="/connected-accounts">Connected accounts</Link>
            <Link onClick={() => setProfile(false)} href="/privacy">Privacy &amp; data</Link>
          </>}
          <button className="quiet" type="button" onClick={() => {
            setProfile(false);
            if (open) { activityOpener.current = profileToggle.current; panel.current?.focus({ preventScroll: true }); }
            else openActivity(profileToggle.current);
          }}>Recent activity</button>
          <SignOut />
        </div>}
      </div>
    </header>
    {(open || showActivity) && <div ref={dock} className="activity-dock"><button ref={toggle} className="activity-trigger" type="button" aria-expanded={open}
      aria-controls={open ? "activity-overlay" : undefined} onClick={(event) => open ? closeActivity() : openActivity(event.currentTarget)}>
      <Activity size={18} /> Activity {active > 0 && <span className="pill" aria-label={active + " in progress or waiting"}>{active}</span>}
    </button></div>}
    {open && <aside ref={panel} tabIndex={-1} className="activity-overlay panel" id="activity-overlay" aria-label="Activity"
      onKeyDown={(event) => { if (event.key === "Escape") closeActivity(); }}>
      <div className="section-heading"><h2>Activity</h2><button className="icon-button" aria-label="Close activity" title="Close activity" onClick={closeActivity}><X size={19} /></button></div>
      {external && <p>Photo processing may send photos to an external service.</p>}
      {uploads.count > 0 && <div>
        {transferring > 0 && <>
          <p>Uploading {transferring} {transferring === 1 ? "file" : "files"} · {bytes(uploads.bytes)} of {bytes(uploads.total)}</p>
          <progress aria-label="Photo transfer" max={uploads.total || 1} value={uploads.bytes} />
        </>}
        {uploads.failed > 0 && <p>Some uploads need attention. Open the book’s photo uploads to resume them.</p>}
        {batches.map(([key, files]) => <div key={key}>
          {files.length > 1 && <button type="button" className="quiet" disabled={canceling} onClick={() => void cancel(async () => {
            const { project, batch } = files[0];
            await Promise.all(files.map((file) => file.cancel()));
            if (batch) await stopActivity({ project, batch });
          })}>Cancel this upload ({files.length} files)</button>}
          <ul className="activity-list">{files.map((file) => <li key={file.id}>
            <span>{file.name}{file.failed && <small>Transfer interrupted</small>}</span><button type="button" className="quiet" disabled={canceling}
              aria-label={"Cancel upload of " + file.name} onClick={() => void cancel(file.cancel)}>Cancel upload</button>
          </li>)}</ul>
        </div>)}
      </div>}
      {actionStatus && <p role="status">{actionStatus}</p>}
      {!shown.length && !uploads.count && <p>No recent activity.</p>}
      <ul className="activity-list">
        {groups.map(([key, items]) => {
          const item = items.find((step) => step.cancelable) ?? items[0];
          const issue = items.find(needsAttention);
          const estimate = items.find((step) => step.estimate)?.estimate;
          return <li key={key}>
            <div className="activity-item">
              {item.asset && <img src={`/api/photos/${item.asset}/thumbnail`} width={38} height={38} loading="lazy" alt="" />}
              {items.length === 1 ? <span>{item.name ?? item.label}<small>{item.status === item.label ? item.status : `${item.label} · ${item.status}`}</small>
                {item.export && item.project && <Link href={"/projects/" + item.project + "?view=book#export"}
                  onClick={closeActivity}>Open export</Link>}</span>
                : <details><summary>{item.name ?? item.label} · {(issue ?? item).status}</summary>
                  <ul>{items.map((step) => <li key={step.id}>{step.label} · {step.status}</li>)}</ul>
                </details>}
            </div>
            {estimate && <small>About {estimate.minutes} {estimate.minutes === 1 ? "minute" : "minutes"} · {estimate.perMinute} photos/min across 7book</small>}
            {item.status === "Waiting for credits" && <Link href="/billing">Top up credits</Link>}
            {item.cancelable && (item.asset || item.upload && item.project) && <div className="photo-actions">
              <button className="quiet" type="button" disabled={canceling} aria-label={`Cancel ${item.asset ? "processing" : "upload"} for ${item.name ?? "this photo"}`}
                onClick={() => void cancel(() => stopActivity(item.asset ? { asset: item.asset } : { project: item.project!, upload: item.upload! }))}>
                {item.asset ? "Cancel processing" : "Cancel upload"}
              </button>
              {item.batch && item.project && <button type="button" className="quiet" disabled={canceling}
                onClick={() => void cancel(() => stopActivity({ project: item.project!, batch: item.batch! }))}>Cancel entire upload</button>}
            </div>}
          </li>;
        })}
      </ul>
      {shown.some(isComplete) && <button className="quiet" onClick={dismiss}>Clear completed</button>}
    </aside>}
    <div className="wave-content" onFocusCapture={(event) => {
      const band = dock.current?.getBoundingClientRect();
      if (!band?.height || !event.target.matches(":focus-visible")) return;
      const clipped = event.target.getBoundingClientRect().bottom - band.top;
      if (clipped > 0) window.scrollBy(0, clipped + 8);
    }}>{children}</div>
  </>;
}

function needsAttention(item: Item) {
  return item.status === "Could not finish" || item.status === "Could not open this photo";
}

function isComplete(item: Item) {
  return item.status === "Ready" || item.status === "Canceled";
}

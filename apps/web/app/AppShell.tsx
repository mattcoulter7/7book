"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Activity, Archive, Bell, BookOpen, ChartNoAxesColumn, CircleHelp, Images, MapPin, PanelTop, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useUploadStatus } from "./UploadManager";
import { ActivityList, needsAttention } from "./ActivityList";
import { SignOut } from "./SignOut";
import type { readActivity } from "@7book/domain/activity";
import type { listContextReceipts } from "@7book/domain/account-context-import";

type Item = Awaited<ReturnType<typeof readActivity>>[number];
export function AppShell({ name, avatar, external, hosted, version, modern, prototype, placeDetails, children }: {
  name: string; avatar?: number; external: boolean; hosted: boolean; version: string; modern?: boolean; prototype?: boolean; placeDetails?: boolean; children: ReactNode;
}) {
  const pathname = usePathname();
  const query = useSearchParams();
  const project = /^\/projects\/([a-f0-9-]{36})$/iu.exec(pathname)?.[1];
  const [activity, setActivity] = useState<Item[]>([]);
  const [details,setDetails]=useState<Awaited<ReturnType<typeof listContextReceipts>>>([]);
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
    let last = 0;
    const renew = () => {
      if (document.hidden || Date.now() - last < 12 * 60 * 60_000) return;
      last = Date.now();
      void fetch("/api/auth/get-session", { cache: "no-store" }).then((response) => {
        if (!response.ok) last = 0;
      }).catch(() => { last = 0; });
    };
    renew();
    document.addEventListener("visibilitychange", renew);
    window.addEventListener("online", renew);
    const timer = window.setInterval(renew, 60 * 60_000);
    return () => {
      document.removeEventListener("visibilitychange", renew);
      window.removeEventListener("online", renew);
      window.clearInterval(timer);
    };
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
    const resume = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("7book-transfer-finished", resume);
    stream.onerror = resume;
    void refresh();
    const timer = window.setInterval(refresh, 8000);
    return () => {
      abort.abort(); stream.close(); window.clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("7book-transfer-finished", resume);
    };
  }, []);

  useEffect(() => { if (open) panel.current?.focus({ preventScroll: true }); }, [open]);
  useEffect(()=>{
    if(!placeDetails)return;
    const stop=new AbortController();
    const read=async()=>{try{const response=await fetch("/api/place-details",{cache:"no-store",signal:stop.signal});if(response.ok&&!stop.signal.aborted)setDetails(await response.json())}catch{}};
    void read();const timer=window.setInterval(read,8000);window.addEventListener("7book-transfer-finished",read);
    return()=>{stop.abort();window.clearInterval(timer);window.removeEventListener("7book-transfer-finished",read)};
  },[placeDetails]);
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
  const contextActive=details.filter(receipt=>receipt.state==="confirmed"||receipt.checking||receipt.state==="inspecting"&&!uploads.files.some(file=>file.project==="context"&&file.batch===receipt.id)).length;
  const returnPath=pathname==="/"?"/photos":pathname+(query.size?`?${query}`:"");
  const active = (activity[0]?.currentTotal ?? 0) + contextActive + uploads.files.filter((file) =>
    !file.failed && !activity.some((item) => item.cancelable && item.upload === file.transfer)).length;
  const fresh = shown.some((item) => item.status === "Ready" && item.finished && Date.now() - new Date(item.finished).getTime() < 90_000);
  const attention = shown.some((item) => item.status === "Awaiting approval" ||
    needsAttention(item) && item.finished && Date.now() - new Date(item.finished).getTime() < 86_400_000);
  const showActivity = active > 0 || fresh || attention || uploads.failed > 0;
  const floatingActivity = !prototype && Boolean(modern || open || showActivity);
  useLayoutEffect(() => {
    const button = toggle.current;
    if (!floatingActivity || !button) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty("--activity-trigger-width", `${Math.ceil(button.getBoundingClientRect().width)}px`);
    const observer = new ResizeObserver(measure);
    measure(); observer.observe(button);
    return () => { observer.disconnect(); root.style.removeProperty("--activity-trigger-width"); };
  }, [floatingActivity]);
  function openActivity(from: HTMLButtonElement | null) {
    activityOpener.current = from;
    setActionStatus("");
    setOpen(true);
  }
  function closeActivity() {
    const opener = activityOpener.current;
    setOpen(false);
    (opener === toggle.current && !prototype && !showActivity ? profileToggle.current : opener)?.focus({ preventScroll: true });
  }
  function dismiss() {
    const next = [...new Set([...dismissed, ...shown.filter(isComplete).map((item) => item.id)])].slice(-160);
    panel.current?.focus({ preventScroll: true });
    setDismissed(next);
    try { sessionStorage.setItem(dismissKey, JSON.stringify(next)); } catch {}
  }
  async function cancel(action: () => Promise<unknown>) {
    panel.current?.focus({ preventScroll: true });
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
  const activityButton = <button ref={toggle} className="activity-trigger" type="button" aria-expanded={open}
    aria-controls={open ? "activity-overlay" : undefined} onClick={(event) => open ? closeActivity() : openActivity(event.currentTarget)}>
    <Activity size={18} /> Activity {active > 0 && <span className="pill" aria-label={active + " in progress or waiting"}>{active}</span>}
  </button>;
  return <>
    <header className={prototype ? "site-header horizontal-header" : "site-header rail wave-rail"}>
      <div className="identity"><Link className="wordmark" href="/">7book</Link>{!hosted && <span className="pill">Free beta</span>}</div>
      <nav aria-label="Workspace">
        <Link href="/" aria-current={pathname === "/" || prototype && Boolean(project) ? "page" : undefined}><BookOpen size={18} /> My books</Link>
        <Link href="/photos" aria-current={pathname === "/photos" ? "page" : undefined}><Images size={18} /> All photos</Link>
        <Link href="/places" aria-current={pathname === "/places" ? "page" : undefined}><MapPin size={18} /> Your places</Link>
        {prototype && <Link href="/reports" aria-current={pathname === "/reports" ? "page" : undefined}><ChartNoAxesColumn size={18} /> Reports</Link>}
        {!prototype && !modern && <><Link href="/reports"><ChartNoAxesColumn size={18} /> Reports</Link>
          {hosted && <><Link href="/archive"><Archive size={18} /> Archive</Link><Link href="/notifications"><Bell size={18} /> Notifications</Link><Link href="/help"><CircleHelp size={18} /> Help</Link></>}
          {project && <div className="rail-book"><small>Current book</small><Link href={pathname + "?view=memories"} scroll={false}><PanelTop size={17} /> Memories</Link>
            <Link href={pathname + "?view=book"}><BookOpen size={17} /> Book preview</Link></div>}</>}
      </nav>
      {prototype && <div className="header-activity">{activityButton}</div>}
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
          <span className="avatar" aria-hidden="true">{avatar ? <img src={`/api/profile/avatar?v=${avatar}`} alt="" /> : initials}</span><span>{name}</span> ▾
        </button>
        {profile && <div className="profile-menu" id="profile-menu">
          <Link onClick={() => setProfile(false)} href="/profile">{hosted ? "Account" : "Profile"}</Link>
          {hosted && <Link onClick={() => setProfile(false)} href="/billing">Billing &amp; credits</Link>}
          {(modern || prototype) && <>{!prototype && <Link onClick={() => setProfile(false)} href="/reports">Reports</Link>}
            <Link onClick={() => setProfile(false)} href="/archive">Archived books</Link>
            {hosted && <Link onClick={() => setProfile(false)} href="/notifications">Notifications</Link>}
            {hosted && <Link onClick={() => setProfile(false)} href="/help">Help</Link>}</>}
          <Link onClick={() => setProfile(false)} href="/connected-accounts">Connected accounts</Link>
          <Link onClick={() => setProfile(false)} href="/how-it-works">How it works</Link>
          {(hosted || placeDetails) && <Link onClick={() => setProfile(false)} href="/privacy">Privacy &amp; data</Link>}
          <button className="quiet" type="button" onClick={() => {
            setProfile(false);
            if (open) { activityOpener.current = profileToggle.current; panel.current?.focus({ preventScroll: true }); }
            else openActivity(profileToggle.current);
          }}>Recent activity</button>
          <SignOut />
          <small>7book v{version}</small>
        </div>}
      </div>
    </header>
    {!prototype && (modern || open || showActivity) && <div ref={dock} className="activity-dock">{activityButton}</div>}
    {open && <aside ref={panel} tabIndex={-1} className="activity-overlay panel" id="activity-overlay" aria-label="Activity"
      onKeyDown={(event) => { if (event.key === "Escape") closeActivity(); }}>
      <div className="section-heading"><h2>Activity</h2><button className="icon-button" aria-label="Close activity" title="Close activity" onClick={closeActivity}><X size={19} /></button></div>
      <div className="activity-content">
        {placeDetails && <Link href={`/place-details?${new URLSearchParams({return:returnPath,...(project?{fromBook:project}:{})})}`} className="quiet button" onClick={closeActivity}>Add place details</Link>}
        {details.filter(receipt=>receipt.state==="inspecting"||receipt.state==="confirmed"||receipt.checking||receipt.state==="active").slice(0,6).map(receipt=><div className="context-activity" key={receipt.id}><strong>Place details</strong><small>{receipt.checking||receipt.state==="confirmed"?"Updating places":receipt.state==="active"?"Details saved · 0 credits":receipt.files.length===receipt.expectedFiles&&receipt.files.every(file=>file.state!=="transferring")?"Ready to confirm":"Checking files"}</small><Link href={`/place-details?receipt=${receipt.id}&return=${encodeURIComponent(returnPath)}`} onClick={closeActivity}>View details</Link></div>)}
        {external && <p>Photo processing may send photos to an external service.</p>}
        {actionStatus && <p role="status">{actionStatus}</p>}
        <ActivityList items={shown} uploads={uploads} canceling={canceling} cancel={cancel} close={closeActivity} modern={modern} />
        {shown.some(isComplete) && <button className="quiet" onClick={dismiss}>Clear completed</button>}
      </div>
    </aside>}
    <div className="wave-content" onFocusCapture={(event) => {
      const band = dock.current?.getBoundingClientRect();
      if (!band?.height || !event.target.matches(":focus-visible")) return;
      const clipped = event.target.getBoundingClientRect().bottom - band.top;
      if (clipped > 0) window.scrollBy(0, clipped + 8);
    }}>{children}</div>
  </>;
}

function isComplete(item: Item) {
  return item.status === "Ready" || item.status === "Canceled";
}

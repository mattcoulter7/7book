"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Activity, BookOpen, ChartNoAxesColumn, Images, MapPin, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useUploadStatus } from "./UploadManager";
import { ActivityList } from "./ActivityList";
import { SignOut } from "./SignOut";
import { HowItWorksDialog } from "./HowItWorksDialog";
import { profileInitials } from "./profile-initials";
import { rememberServiceReturn, serviceLink, serviceReturn, serviceReturnStorage } from "./service-return";
import accountStyles from "./AccountMenu.module.css";
import type { readActivity } from "@7book/domain/activity";
import type { listContextReceipts } from "@7book/domain/account-context-import";

type Item = Awaited<ReturnType<typeof readActivity>>[number];
export function AppShell({ name, avatar, external, hosted, children }: {
  name: string; avatar?: number; external: boolean; hosted: boolean; version: string; children: ReactNode;
}) {
  const pathname = usePathname();
  const query = useSearchParams();
  const project = /^\/projects\/([a-f0-9-]{36})$/iu.exec(pathname)?.[1];
  const [activity, setActivity] = useState<Item[]>([]);
  const [details,setDetails]=useState<Awaited<ReturnType<typeof listContextReceipts>>>([]);
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState(false);
  const [guide, setGuide] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [actionStatus, setActionStatus] = useState("");
  const [canceling, setCanceling] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const profileToggle = useRef<HTMLButtonElement>(null);
  const profileMenu = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const activityOpener = useRef<HTMLButtonElement | null>(null);
  const uploads = useUploadStatus();
  const dismissKey = "7book-activity-dismissed";
  const utilityReturn = serviceReturn(pathname + (query.size ? `?${query}` : ""));

  function utilityLink(destination: string, label: string) {
    return <Link href={serviceLink(destination, utilityReturn)} onNavigate={() => {
      setProfile(false);
      rememberServiceReturn(destination, utilityReturn, "account");
    }}>{label}</Link>;
  }

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(serviceReturnStorage) ?? "null") as { target: string; path: string; scroll: number; entered: boolean; opener?: "guide" | "account" } | null;
      if (!saved) return;
      if (pathname === saved.target && !saved.entered) {
        saved.entered = true;
        sessionStorage.setItem(serviceReturnStorage, JSON.stringify(saved));
      } else if (saved.entered && (utilityReturn === saved.path || utilityReturn + window.location.hash === saved.path)) {
        sessionStorage.removeItem(serviceReturnStorage);
        requestAnimationFrame(() => requestAnimationFrame(() => {
          window.scrollTo({ top: saved.scroll, behavior: "instant" });
          const opener = saved.opener === "guide" ? document.querySelector<HTMLElement>("[data-guide-trigger]") : profileToggle.current;
          opener?.focus({ preventScroll: true });
        }));
      }
    } catch {}
  }, [pathname, utilityReturn]);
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
    const stop=new AbortController();
    const read=async()=>{try{const response=await fetch("/api/place-details",{cache:"no-store",signal:stop.signal});if(response.ok&&!stop.signal.aborted)setDetails(await response.json())}catch{}};
    void read();const timer=window.setInterval(read,8000);window.addEventListener("7book-transfer-finished",read);
    return()=>{stop.abort();window.clearInterval(timer);window.removeEventListener("7book-transfer-finished",read)};
  },[]);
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
  function openActivity(from: HTMLButtonElement | null) {
    activityOpener.current = from;
    setActionStatus("");
    setOpen(true);
  }
  function closeActivity() {
    const opener = activityOpener.current;
    setOpen(false);
    opener?.focus({ preventScroll: true });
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
  const initials = profileInitials(name);
  const activityButton = <button ref={toggle} className="activity-trigger" type="button" aria-expanded={open}
    aria-controls={open ? "activity-overlay" : undefined} onClick={(event) => open ? closeActivity() : openActivity(event.currentTarget)}>
    <Activity size={18} /> Activity {active > 0 && <span className="pill" aria-label={active + " in progress or waiting"}>{active}</span>}
  </button>;
  return <>
    <header className={"site-header horizontal-header"}>
      <div className="identity"><Link className="wordmark" href="/">7book</Link>{!hosted && <span className="pill">Free beta</span>}</div>
      <nav aria-label="Workspace">
        <Link href="/" aria-current={pathname === "/" || Boolean(project) ? "page" : undefined}><BookOpen size={18} /> My books</Link>
        <Link href="/photos" aria-current={pathname === "/photos" ? "page" : undefined}><Images size={18} /> All photos</Link>
        <Link href="/places" aria-current={pathname === "/places" ? "page" : undefined}><MapPin size={18} /> Your places</Link>
        {<Link href="/reports" aria-current={pathname === "/reports" ? "page" : undefined}><ChartNoAxesColumn size={18} /> Reports</Link>}

      </nav>
      {<div className="header-activity">{activityButton}</div>}
      <div ref={profileMenu} className={`account-profile ${accountStyles.profile}`} onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setProfile(false);
      }} onKeyDown={(event) => {
        if (event.key === "Escape" && profile) {
          event.stopPropagation();
          setProfile(false);
          profileToggle.current?.focus({ preventScroll: true });
        }
      }}>
        <button ref={profileToggle} type="button" className={`quiet profile-toggle ${accountStyles.trigger}`} aria-label={"Account menu for " + name} aria-expanded={profile}
          aria-controls={profile ? "profile-menu" : undefined} onClick={() => setProfile(!profile)}>
          <span className="avatar" aria-hidden="true">{avatar ? <img src={`/api/profile/avatar?v=${avatar}`} alt="" /> : initials}</span><span>Account</span> ▾
        </button>
        {profile && <div className={`profile-menu ${accountStyles.menu}`} id="profile-menu">
          <p>{name}</p>
          {utilityLink("/profile", "Profile")}
          {hosted && utilityLink("/billing", "Billing & credits")}
          {utilityLink("/archive", "Archive")}
          {hosted && utilityLink("/notifications", "Notifications")}
          {utilityLink("/connected-accounts", "Connected accounts")}
          <button className="quiet" type="button" onClick={() => { setProfile(false); setGuide(true); }}>How it works</button>
          {utilityLink("/help", "Help")}
          {utilityLink("/privacy", "Privacy & data")}
          <SignOut />
        </div>}
      </div>
    </header>

    {guide && <HowItWorksDialog close={() => setGuide(false)} opener={profileToggle.current} returnPath={utilityReturn} from="account" />}

    {open && <aside ref={panel} tabIndex={-1} className="activity-overlay panel" id="activity-overlay" aria-label="Activity"
      onKeyDown={(event) => { if (event.key === "Escape") closeActivity(); }}>
      <div className="section-heading"><h2>Activity</h2><button className="icon-button" aria-label="Close activity" title="Close activity" onClick={closeActivity}><X size={19} /></button></div>
      <div className="activity-content">
        <Link href={`/place-details?${new URLSearchParams({return:returnPath,...(project?{fromBook:project}:{})})}`} className="quiet button" onClick={closeActivity}>Add place details</Link>
        {details.filter(receipt=>receipt.state==="inspecting"||receipt.state==="confirmed"||receipt.checking||receipt.state==="active").slice(0,6).map(receipt=><div className="context-activity" key={receipt.id}><strong>Place details</strong><small>{receipt.checking||receipt.state==="confirmed"?"Updating places":receipt.state==="active"?"Details saved · 0 credits":receipt.files.length===receipt.expectedFiles&&receipt.files.every(file=>file.state!=="transferring")?"Ready to confirm":"Checking files"}</small><Link href={`/place-details?receipt=${receipt.id}&return=${encodeURIComponent(returnPath)}`} onClick={closeActivity}>View details</Link></div>)}
        {external && <p>Photo processing may send photos to an external service.</p>}
        {actionStatus && <p role="status">{actionStatus}</p>}
        <ActivityList items={shown} uploads={uploads} canceling={canceling} cancel={cancel} close={closeActivity}  />
        {shown.some(isComplete) && <button className="quiet" onClick={dismiss}>Clear completed</button>}
      </div>
    </aside>}
    <div className="wave-content">{children}</div>
  </>;
}

function isComplete(item: Item) {
  return item.status === "Ready" || item.status === "Canceled";
}

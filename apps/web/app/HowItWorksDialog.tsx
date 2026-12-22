"use client";

import { BookOpen, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { rememberServiceReturn, serviceLink } from "./service-return";
import styles from "./HowItWorksDialog.module.css";

export function HowItWorksDialog({ close, opener, returnPath, from }: { close: () => void; opener: HTMLElement | null; returnPath: string; from: "account" | "guide" }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const title = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      element?.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={title} onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className={styles.content}>
      <div className={styles.heading}><h2 id={title}>How it works</h2><button ref={closeButton} type="button" className="icon-button"
        aria-label="Close guide" onClick={close}><X size={21} aria-hidden="true" /></button></div>
      <ol>
        <li><strong>Add photos.</strong> Choose the photos you want in a book. Approve processing if needed.</li>
        <li><strong>Open your book.</strong> 7book finds places and dates, picks varied shots and prepares the pages.</li>
        <li><strong>Make it yours.</strong> Select a photo on the page to swap it or adjust its crop.</li>
        <li><strong>Export.</strong> Download a PDF of the finished pages to share or print.</li>
      </ol>
      <div className={styles.actions}>
        <Link href={serviceLink("/how-it-works", returnPath)} onNavigate={() => { rememberServiceReturn("/how-it-works", returnPath, from); close(); }}>Read the full guide</Link>
        <button type="button" className="coral" onClick={close}>Done</button>
      </div>
    </div>
  </dialog>;
}

export function HowItWorksButton({ className = "quiet button" }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [returnPath, setReturnPath] = useState("/");
  return <>
    <button ref={trigger} className={className} type="button" data-guide-trigger onClick={() => {
      setReturnPath(window.location.pathname + window.location.search + window.location.hash);
      setOpen(true);
    }}><BookOpen size={17} aria-hidden="true" />How it works</button>
    {open && <HowItWorksDialog close={() => setOpen(false)} opener={trigger.current} returnPath={returnPath} from="guide" />}
  </>;
}

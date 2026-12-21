"use client";

import { FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

type Config = { clientId: string; apiKey: string; appId: string; redirect: boolean };
type Picked = { action: string; docs?: { id: string; resourceKey?: string; name?: string; sizeBytes?: number }[] };
type View = { setIncludeFolders: (enabled: boolean) => View; setMode: (mode: string) => View };
type PickerBuilder = {
  addView: (view: View) => PickerBuilder; enableFeature: (value: string) => PickerBuilder;
  setMaxItems: (size: number) => PickerBuilder; setAppId: (value: string) => PickerBuilder;
  setDeveloperKey: (value: string) => PickerBuilder; setOAuthToken: (value: string) => PickerBuilder;
  setOrigin: (value: string) => PickerBuilder; setCallback: (callback: (value: Picked) => void) => PickerBuilder;
  build: () => { setVisible: (visible: boolean) => void };
};
type DriveSdk = {
  gapi: { load: (name: string, options: { callback: () => void; onerror: () => void; timeout: number; ontimeout: () => void }) => void };
  google: {
    accounts: { oauth2: { initTokenClient: (options: {
      client_id: string; scope: string; include_granted_scopes: boolean;
      callback: (token: { access_token?: string; expires_in?: number; scope?: string }) => void;
      error_callback: () => void;
    }) => { requestAccessToken: () => void } } };
    picker: { PickerBuilder: new () => PickerBuilder; DocsView: new () => View; DocsViewMode: { LIST: string };
      Feature: { MULTISELECT_ENABLED: string }; Action: { PICKED: string; CANCEL: string; ERROR: string } };
  };
};

const scope = "https://www.googleapis.com/auth/drive.file";
let sdk: Promise<DriveSdk> | undefined;
function loadScript(src: string) {
  return new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    const timeout = window.setTimeout(() => { script.remove(); reject(new Error()); }, 12_000);
    script.src = src;
    script.onload = () => { window.clearTimeout(timeout); resolve(); };
    script.onerror = () => { window.clearTimeout(timeout); script.remove(); reject(new Error()); };
    document.head.append(script);
  });
}
function loadDrive() {
  return sdk ??= Promise.all([
    loadScript("https://apis.google.com/js/api.js"),
    loadScript("https://accounts.google.com/gsi/client"),
  ]).then(() => new Promise<DriveSdk>((resolve, reject) => {
    const browser = window as unknown as DriveSdk;
    browser.gapi.load("picker", { callback: () => resolve(browser), onerror: reject, timeout: 10_000, ontimeout: reject });
  })).catch((error) => { sdk = undefined; throw error; });
}

export function GoogleDriveImport({ project, config, close, ticket, bookIntent, library }: {
  project: string; config: Config; close?: () => void; ticket?: string; bookIntent?: string; library?: boolean;
}) {
  const router = useRouter();
  const [ready, setReady] = useState<DriveSdk>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  useEffect(() => {
    if (config.redirect && !ticket) return;
    let mounted = true;
    void loadDrive().then((value) => { if (mounted) setReady(value); })
      .catch(() => { if (mounted) setIssue("Google Drive couldn’t open. Close Add photos and try again."); });
    return () => { mounted = false; };
  }, [config.redirect, ticket]);

  function open() {
    if (!ready || busy) return;
    setIssue("");
    setBusy(true);
    function fail() { setIssue("Google Drive couldn’t open. Try again."); setBusy(false); }
    const { picker, accounts } = ready.google;
    function choose(token: string, expiresIn: number) {
    const view = new picker.DocsView().setIncludeFolders(true).setMode(picker.DocsViewMode.LIST);
    const dialog = new picker.PickerBuilder().setAppId(config.appId).setDeveloperKey(config.apiKey).setOAuthToken(token)
      .setOrigin(location.origin).enableFeature(picker.Feature.MULTISELECT_ENABLED).setMaxItems(20).addView(view)
      .setCallback(({ action, docs }) => {
        if (action === picker.Action.CANCEL) { setBusy(false); return; }
        if (action === picker.Action.ERROR) {
          dialog.setVisible(false);
          return fail();
        }
        if (action !== picker.Action.PICKED || !docs?.length) return;
        void fetch("/api/imports/drive", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ project, token, expiresIn: Number(expiresIn), selection: crypto.randomUUID(), bookIntent,
            files: docs.map(({ id, resourceKey, name, sizeBytes }) => ({ id, resourceKey, name, size: sizeBytes })) }) })
          .then(async (response) => {
            const data = await response.json();
            if (!response.ok) throw new Error(data.message);
            close?.();
            router.push(bookIntent ? `/photos?make=1&intent=${bookIntent}` : library ? "/photos" : `/projects/${project}?view=photos`);
          }).catch((error) => { setIssue(error.message || "Could not start the Drive transfer."); setBusy(false); });
      }).build();
    dialog.setVisible(true);
    }
    if (ticket) {
      const query = new URLSearchParams({ ticket, project });
      void fetch("/api/drive/google/token?" + query, { cache: "no-store" }).then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.message);
        choose(data.token, data.expiresIn);
      }).catch((error) => { setIssue(error.message || "Google Drive couldn’t open."); setBusy(false); });
    } else {
      accounts.oauth2.initTokenClient({ client_id: config.clientId, scope, include_granted_scopes: false, error_callback: fail,
        callback: ({ access_token: token, expires_in: expiresIn, scope: granted }) => {
          if (!token || !expiresIn || !granted?.split(" ").includes(scope)) return fail();
          choose(token, Number(expiresIn));
        } }).requestAccessToken();
    }
  }

  return <>
    {config.redirect && !ticket ? <form action="/api/drive/google/start" method="post">
      <input type="hidden" name="project" value={project} />
      {bookIntent && <input type="hidden" name="bookIntent" value={bookIntent} />}
      <button className="quiet drive-import-button" type="submit"><FolderOpen size={17} /> Google Drive</button>
    </form> : <button type="button" className="quiet drive-import-button" disabled={!ready || busy} onClick={open}>
      <FolderOpen size={17} /> {ticket ? "Choose files from Drive" : "Google Drive"}
    </button>}
    <small className="drive-import-description">Choose photos or ZIPs. Each ZIP has its own upload progress and estimate.</small>
    {issue && <p role="alert">{issue}</p>}
  </>;
}

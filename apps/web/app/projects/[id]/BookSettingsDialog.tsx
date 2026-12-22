"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { bookFormats, inchBookSizes, paperBookSizes, type BookSize } from "@7book/book/formats";
import type { BookSettings, readBook, readBookSettingsPreview } from "@7book/domain/books";
import type { Occurrence } from "@7book/book/occurrences";
import { PrintPage } from "@7book/book/PrintPage";
import { workspaceRequest } from "./workspace-client";

type Book = NonNullable<Awaited<ReturnType<typeof readBook>>>;
type Preview = NonNullable<Awaited<ReturnType<typeof readBookSettingsPreview>>>;
const metricBookSizes = (Object.keys(bookFormats) as BookSize[]).filter(size =>
  size !== "legacy" && ![...inchBookSizes,...paperBookSizes].some(other=>other===size));
const settingsFromBook = (book: Book["book"], collaborator?: boolean): BookSettings => ({
  size: book.size, photo_fit: book.photo_fit, pick_count:book.pick_count,
  map: book.map, include_cover:book.include_cover, include_closing:book.include_closing,
  page_layout:book.page_layout, cover_color:book.cover_color, captions:book.captions, paper_style:book.paper_style,
  ...(collaborator?{}:{audience:book.audience})
});

export function BookSettingsDialog({project,data,selected,collaborator,disabled,onOpenChange,onApplied}: {
  project:string;data:Book;selected?:Occurrence;collaborator?:boolean;disabled?:boolean;
  onOpenChange:(open:boolean)=>void; onApplied:(receipt:{change:string;revision:number;selected?:Occurrence})=>void;
}) {
  const router=useRouter();
  const {book,scene}=data;
  const [draft,setDraft]=useState<BookSettings>();
  const [baseRevision,setBaseRevision]=useState(0);
  const [baseSettings,setBaseSettings]=useState<BookSettings>();
  const [rebaseNote,setRebaseNote]=useState("");
  const [preview,setPreview]=useState<Preview>();
  const [previewKey,setPreviewKey]=useState("");
  const [loading,setLoading]=useState(false);
  const [issue,setIssue]=useState("");
  const [refreshNeeded,setRefreshNeeded]=useState(false);
  const [retry,setRetry]=useState(0);
  const [saving,setSaving]=useState(false);
  const [audienceQuery,setAudienceQuery]=useState("");
  const dialog=useRef<HTMLDialogElement>(null);
  const opener=useRef<HTMLButtonElement>(null);
  const applyRequest=useRef<{hash:string;request:string}|undefined>(undefined);
  const mutation=useRef(false);
  const opening=Boolean(draft);
  const key=draft?JSON.stringify(draft):"";
  const stale=opening&&baseRevision!==book.revision;
  const exact=preview && previewKey===key && preview.revision===baseRevision && !stale;
  useLayoutEffect(()=>{
    const element=dialog.current;
    if(opening&&element?.isConnected&&!element.open)element.showModal();
  });
  useEffect(()=>{
    if(!opening)return;
    const element=dialog.current;
    return()=>{element?.close();requestAnimationFrame(()=>opener.current?.focus({preventScroll:true}));};
  },[opening]);
  useEffect(()=>()=>onOpenChange(false),[onOpenChange]);
  useEffect(()=>{
    if(!draft||stale){setLoading(false);return;}
    let current=true;
    setLoading(true);setIssue("");setRefreshNeeded(false);
    workspaceRequest(project,{type:"previewBookSettings",revision:baseRevision,settings:draft,
      ...(selected?{asset:selected.asset,page:selected.page,side:selected.side,role:selected.role}:{})})
      .then(result=>{if(current){setPreview(result);setPreviewKey(key);}})
      .catch(error=>{if(current){setIssue(error instanceof Error?error.message:"Could not preview these settings.");setRefreshNeeded(error instanceof Error&&"code" in error&&error.code==="PREVIEW_CHANGED");}})
      .finally(()=>{if(current)setLoading(false);});
    return()=>{current=false;};
  },[key,baseRevision,project,retry,stale,selected?.asset,selected?.page,selected?.side,selected?.role]);
  function open(){
    const saved=settingsFromBook(book,collaborator);
    setDraft(saved);setBaseSettings(saved);setBaseRevision(book.revision);setPreview(undefined);setIssue("");setRefreshNeeded(false);setRebaseNote("");setPreviewKey("");setAudienceQuery("");
    applyRequest.current=undefined;onOpenChange(true);
  }
  function close(){
    if(mutation.current)return;
    setDraft(undefined);setIssue("");onOpenChange(false);
  }
  function field<K extends keyof BookSettings>(name:K,value:BookSettings[K]){
    setDraft(previous=>previous?{...previous,[name]:value}:previous);
  }
  function rebase(){
    if(!draft||!baseSettings)return;
    const fresh=settingsFromBook(book,collaborator);
    const next={...fresh};
    const conflicts:string[]=[];
    const labels:Record<keyof BookSettings,string>={size:"book size",photo_fit:"photo framing",pick_count:"photos per memory",map:"memory map",include_cover:"cover",include_closing:"closing page",page_layout:"layout",cover_color:"cover colour",captions:"captions",paper_style:"paper",audience:"audience"};
    const keep=<K extends keyof BookSettings>(key:K)=>{
      if(JSON.stringify(draft[key])===JSON.stringify(baseSettings[key]))return;
      if(JSON.stringify(fresh[key])!==JSON.stringify(baseSettings[key])&&JSON.stringify(fresh[key])!==JSON.stringify(draft[key]))conflicts.push(labels[key]);
      next[key]=draft[key];
    };
    for(const key of Object.keys(baseSettings) as (keyof BookSettings)[])keep(key);
    setBaseSettings(fresh);setDraft(next);setBaseRevision(book.revision);setPreviewKey("");setIssue("");setRefreshNeeded(false);
    setRebaseNote(conflicts.length?"The "+conflicts.join(", ")+" also changed. Review your staged choices before applying.":"Updated with the current book. Review your staged choices.");
  }
  async function apply(){
    if(!draft||!exact||loading||issue||!preview||preview.blocked||mutation.current)return;
    mutation.current=true;setSaving(true);setIssue("");
    if(applyRequest.current?.hash!==preview.proposalHash)applyRequest.current={hash:preview.proposalHash,request:crypto.randomUUID()};
    try{
      const result=await workspaceRequest(project,{type:"book",input:{op:"settingsApply",settings:draft,revision:baseRevision,request:applyRequest.current.request,proposalHash:preview.proposalHash}});
      onApplied({change:result.change,revision:result.revision,selected:preview.selected});
      setDraft(undefined);onOpenChange(false);router.refresh();
    }catch(error){setIssue(error instanceof Error?error.message:"Could not apply these settings.");setRefreshNeeded(error instanceof Error&&"code" in error&&error.code==="PREVIEW_CHANGED");}
    finally{mutation.current=false;setSaving(false);}
  }
  const thumbnailPage=preview?.page??preview?.spread?.[0]??scene.pages.find(page=>page.number===selected?.page)??scene.pages[0];
  const source=(asset:string)=>asset.startsWith("map-")?`/api/projects/${project}/map-artwork/${asset.slice(4)}`:collaborator?`/api/projects/${project}/shared-photo/${asset}`:`/api/photos/${asset}/thumbnail`;
  const audience="audienceOptions" in data?data.audienceOptions??[]:[];
  const shownDimensions=preview?{width:preview.width,height:preview.height}:{width:scene.width,height:scene.height};
  return <>
    <button ref={opener} id="book-settings" className="quiet book-settings-trigger" type="button" disabled={disabled} onClick={open}>
      <SlidersHorizontal size={17}/><span className="settings-long">Size &amp; layout · {bookFormats[book.size].label.split(" · ").at(-1)}</span><span className="settings-short">Size</span>
    </button>
    {draft&&<dialog ref={dialog} className="book-task-dialog settings-task" aria-label="Book settings" onCancel={event=>{event.preventDefault();close();}}>
      <div className="task-dialog-header"><h2>Book settings</h2><button type="button" className="quiet icon-button" aria-label="Cancel book settings" disabled={saving} onClick={close}><X size={20}/></button></div>
      <div className="size-preview-card" data-size-preview={preview?.settings.size??book.size} role="group" aria-label="Book size preview">
        {thumbnailPage&&<PrintPage page={thumbnailPage} dimensions={shownDimensions} source={source}/>}
        <div><strong>{bookFormats[preview?.settings.size??book.size].label.split(" · ").at(-1)}</strong>
          <p>{preview?.pages??scene.pages.length} pages{preview&&` · ${preview.collages} collages`}</p>
          {preview&&<small>{preview.insidePages} inside pages</small>}
          <p role="status" className={exact&&!loading?"sr-only":undefined}>{loading&&!stale?"Updating preview…":!exact?"Current or last preview":"Preview ready"}</p>
          {preview&&exact&&(preview.addedPhotos>0||preview.removedPhotos>0)&&<small>{preview.addedPhotos} added · {preview.removedPhotos} removed from automatic picks</small>}
        </div>
      </div>
      {stale&&<div role="alert"><p>The book changed while you were editing. Review a new preview before applying.</p>
        <button type="button" className="quiet" onClick={rebase}>Preview current book</button></div>}
      {rebaseNote&&<p role="status">{rebaseNote}</p>}
      {issue&&<div role="alert"><p>{issue}</p><button className="quiet" type="button" onClick={()=>{if(refreshNeeded)router.refresh();else setRetry(n=>n+1);}}>{refreshNeeded?"Refresh current book":"Try preview again"}</button></div>}
      <label>Book size<select aria-label="Book size" value={draft.size} disabled={saving} onChange={event=>field("size",event.target.value as BookSize)}>
        <option value="legacy">{bookFormats.legacy.label}</option>
        <optgroup label="Centimetres">{metricBookSizes.map(size=><option key={size} value={size}>{bookFormats[size].label}</option>)}</optgroup>
        <optgroup label="Inches">{inchBookSizes.map(size=><option key={size} value={size}>{bookFormats[size].label}</option>)}</optgroup>
        <optgroup label="Paper sizes">{paperBookSizes.map(size=><option key={size} value={size}>{bookFormats[size].label}</option>)}</optgroup>
      </select></label>
      <div className="settings-pairs">
        <label>Page layout<select value={draft.page_layout} disabled={saving} onChange={event=>field("page_layout",event.target.value as BookSettings["page_layout"])}><option value="auto">Auto collages</option><option value="single">Single photos</option></select></label>
        <label>Max photos per memory<select value={draft.pick_count} disabled={saving} onChange={event=>field("pick_count",Number(event.target.value) as BookSettings["pick_count"])}>{Array.from({length:7},(_,i)=><option key={i+1}>{i+1}</option>)}</select></label>
        <label>Photo framing<select aria-label="Photo framing" value={draft.photo_fit} disabled={saving} onChange={event=>field("photo_fit",event.target.value as BookSettings["photo_fit"])}><option value="fill">Fill frames</option><option value="fit">Fit whole photos</option></select></label>
        <label>Cover colour<select value={draft.cover_color} disabled={saving} onChange={event=>field("cover_color",event.target.value as BookSettings["cover_color"])}><option value="paper">Cream</option><option value="plum">Plum</option><option value="butter">Butter</option><option value="coral">Coral</option></select></label>
      </div>
      <label className="check-line"><input type="checkbox" checked={draft.captions} disabled={saving} onChange={event=>field("captions",event.target.checked)}/>Print place and date captions</label>
      <div className="settings-more">
      <details><summary>Pages and paper</summary>
        <label>Inside pages<select value={draft.paper_style} disabled={saving} onChange={event=>field("paper_style",event.target.value as BookSettings["paper_style"])}><option value="warm">Warm paper</option><option value="tinted">Coloured paper</option></select></label>
        {([["include_cover","Include cover page"],["map","Include memory map and places"],["include_closing","Include closing page"]] as const).map(([name,label])=>
          <label key={name} className="check-line"><input type="checkbox" checked={draft[name]} disabled={saving} onChange={event=>field(name,event.target.checked)}/>{label}</label>)}
      </details>
      {!collaborator&&<details><summary>Audience</summary><p>Choose people to feature on the cover.</p>
        {audience.length>7&&<input type="search" value={audienceQuery} aria-label="Find audience members" onChange={event=>setAudienceQuery(event.target.value)} />}
        {[...audience,...(draft.audience??[]).filter(key=>!audience.some(option=>option.key===key)).map(key=>({key,label:"Unavailable profile"}))].filter(option=>option.label.toLowerCase().includes(audienceQuery.toLowerCase())).map(option=>
          <label key={option.key} className="check-line"><input type="checkbox" checked={draft.audience?.includes(option.key)??false} disabled={saving} onChange={event=>field("audience",event.target.checked?[...(draft.audience??[]),option.key]:(draft.audience??[]).filter(key=>key!==option.key))}/>{option.label}</label>)}
      </details>}
      </div>
      {preview&&exact&&preview.issues.map((item,index)=><p className="settings-warning" role="status" key={index}>{item}</p>)}
      {preview&&exact&&preview.warnings.length>0&&<p className="settings-warning" role="status">{new Set(preview.warnings.map(warning=>warning.asset)).size} photos below recommended resolution.</p>}
      <div className="photo-actions settings-apply"><button className="quiet" type="button" disabled={saving} onClick={close}>Cancel</button>
        <button className="coral" type="button" disabled={!exact||loading||saving||Boolean(issue)||Boolean(preview?.blocked)} onClick={()=>void apply()}>{saving?"Applying…":"Apply changes"}</button></div>
    </dialog>}
  </>;
}

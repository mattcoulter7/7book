"use client";

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { bookFormats, inchBookSizes, paperBookSizes, type BookSize } from "@7book/book/formats";
import type { BookSettings, readBook, readBookSettingsPreview } from "@7book/domain/books";
import type { Occurrence } from "@7book/book/occurrences";
import { PrintPage } from "@7book/book/PrintPage";
import { bookPageCounts } from "@7book/book/page-counts";
import { workspaceRequest } from "./workspace-client";
import { useBookCommitFocus } from "./use-book-commit-focus";

type Book = NonNullable<Awaited<ReturnType<typeof readBook>>>;
type Preview = NonNullable<Awaited<ReturnType<typeof readBookSettingsPreview>>>;
const metricBookSizes = (Object.keys(bookFormats) as BookSize[]).filter(size =>
  size !== "legacy" && ![...inchBookSizes,...paperBookSizes].some(other=>other===size));
const settingsFromBook = (book: Book["book"], collaborator?: boolean): BookSettings => ({
  size: book.size, photo_fit: book.photo_fit, pick_count:book.pick_count,
  map: book.map, include_cover:book.include_cover, include_closing:book.include_closing,
  page_layout:book.page_layout, cover_color:book.cover_color, captions:book.captions, paper_style:book.paper_style,
  length_mode:book.length_mode??"current", custom_inside_pages:book.custom_inside_pages??null,
  ...(collaborator?{}:{audience:book.audience})
});
type LengthMode=NonNullable<BookSettings["length_mode"]>;
const lengthLabels:Record<LengthMode,string>={current:"Current layout",compact:"Compact",recommended:"Recommended",detailed:"Detailed",custom:"Custom…"};
const presets=["compact","recommended","detailed"] as const;
function insideCount(text:string):number|null {
  if(!/^\d+$/u.test(text.trim()))return null;
  const count=Number(text);
  // Match the bounded server request; this is separate from printable feasibility.
  return Number.isSafeInteger(count)&&count>0&&count<=100000?count:null;
}
export function BookSettingsDialog({project,data,selected,collaborator,disabled,openRequests=0,onOpenChange,onApplied}: {
  project:string;data:Book;selected?:Occurrence;collaborator?:boolean;disabled?:boolean;
  openRequests?:number;onOpenChange:(open:boolean)=>void; onApplied:(receipt:{change:string;revision:number;selected?:Occurrence;previous?:Occurrence;page?:number;memory?:string})=>void;
}) {
  const router=useRouter();
  const {book,scene}=data;
  const [draft,setDraft]=useState<BookSettings>();
  const [selectedAtOpen,setSelectedAtOpen]=useState<Occurrence>();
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
  const [customInput,setCustomInput]=useState("");
  const [detail,setDetail]=useState<"changes"|"photo">();
  const dialog=useRef<HTMLDialogElement>(null);
  const opener=useRef<HTMLButtonElement>(null);
  const detailOpener=useRef<HTMLButtonElement|null>(null);
  const detailBack=useRef<HTMLButtonElement>(null);
  const fields=useRef<HTMLDivElement>(null);
  const choicesPanel=useRef<HTMLDivElement>(null);
  const detailScroll=useRef({fields:0,choices:0});
  const lastOpenRequest=useRef(openRequests);
  const applyRequest=useRef<{hash:string;request:string}|undefined>(undefined);
  const mutation=useRef(false);
  const opening=Boolean(draft);
  const committedFocus=useBookCommitFocus(book.revision,!opening&&!disabled,()=>opener.current);
  const key=draft?JSON.stringify(draft):"";
  const custom=draft?.length_mode==="custom";
  const invalidCustom=custom&&insideCount(customInput)===null;
  const stale=opening&&baseRevision!==book.revision;
  const exact=preview && previewKey===key && preview.revision===baseRevision && !stale&&!invalidCustom&&!refreshNeeded;
  const visiblePreview=stale||refreshNeeded?undefined:preview;
  const currentCounts=bookPageCounts(scene);
  const chosenLength=visiblePreview?.length;
  const applying=Boolean(exact&&!loading&&!issue&&!preview?.blocked);
  useLayoutEffect(()=>{
    const element=dialog.current;
    if(opening&&element?.isConnected&&!element.open)element.showModal();
  });
  useEffect(()=>{
    if(!opening)return;
    const element=dialog.current;
    return()=>{element?.close();if(committedFocus.current===null)requestAnimationFrame(()=>opener.current?.focus({preventScroll:true}));};
  },[opening]);
  useEffect(()=>{
    if(lastOpenRequest.current===openRequests||disabled||opening)return;
    lastOpenRequest.current=openRequests;open();
  },[openRequests,disabled,opening]);
  useLayoutEffect(()=>{if(detail)detailBack.current?.focus({preventScroll:true});},[detail]);
  useEffect(()=>()=>onOpenChange(false),[onOpenChange]);
  useEffect(()=>{
    if(!draft||stale||invalidCustom){setLoading(false);return;}
    const controller=new AbortController();
    setLoading(true);setIssue("");setRefreshNeeded(false);
    const timer=window.setTimeout(()=>{
      workspaceRequest(project,{type:"previewBookSettings",revision:baseRevision,settings:draft,
        ...(selectedAtOpen?{asset:selectedAtOpen.asset,page:selectedAtOpen.page,side:selectedAtOpen.side,role:selectedAtOpen.role}:{})},"",controller.signal)
        .then(result=>{if(!controller.signal.aborted){setPreview(result);setPreviewKey(key);}})
        .catch(error=>{if(!controller.signal.aborted){setIssue(error instanceof Error?error.message:"Preview couldn’t update.");setRefreshNeeded(error instanceof Error&&"code" in error&&error.code==="PREVIEW_CHANGED");}})
        .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    },180);
    return()=>{window.clearTimeout(timer);controller.abort();};
  },[key,baseRevision,project,retry,stale,invalidCustom,selectedAtOpen?.asset,selectedAtOpen?.page,selectedAtOpen?.side,selectedAtOpen?.role]);
  function open(){
    const saved=settingsFromBook(book,collaborator);
    setDraft(saved);setBaseSettings(saved);setBaseRevision(book.revision);setPreview(undefined);setIssue("");setRefreshNeeded(false);setRebaseNote("");setPreviewKey("");setAudienceQuery("");
    setSelectedAtOpen(selected);
    setCustomInput(String(saved.custom_inside_pages??currentCounts.inside));setDetail(undefined);
    applyRequest.current=undefined;onOpenChange(true);
  }
  function close(){
    if(mutation.current)return;
    setDraft(undefined);setIssue("");onOpenChange(false);
  }
  function field<K extends keyof BookSettings>(name:K,value:BookSettings[K]){
    setDraft(previous=>previous?{...previous,[name]:value}:previous);
  }
  function changeLength(mode:LengthMode){
    setDraft(previous=>previous?{...previous,length_mode:mode,custom_inside_pages:mode==="custom"?insideCount(customInput):null}:previous);
  }
  function changeCustom(text:string){
    setCustomInput(text);field("custom_inside_pages",insideCount(text));
  }
  function showDetail(next:"changes"|"photo",event:MouseEvent<HTMLButtonElement>){
    detailOpener.current=event.currentTarget;detailScroll.current={fields:fields.current?.scrollTop??0,choices:choicesPanel.current?.scrollTop??0};setDetail(next);
  }
  function closeDetail(){
    setDetail(undefined);requestAnimationFrame(()=>{
      if(fields.current)fields.current.scrollTop=detailScroll.current.fields;
      if(choicesPanel.current)choicesPanel.current.scrollTop=detailScroll.current.choices;
      detailOpener.current?.focus({preventScroll:true});
    });
  }
  function rebase(){
    if(!draft||!baseSettings)return;
    const fresh=settingsFromBook(book,collaborator);
    const next={...fresh};
    const conflicts:string[]=[];
    const labels:Record<keyof BookSettings,string>={size:"book size",photo_fit:"photo framing",pick_count:"photos per memory",map:"memory map",include_cover:"cover",include_closing:"closing page",page_layout:"layout",cover_color:"cover colour",captions:"captions",paper_style:"paper",audience:"audience",length_mode:"book length",custom_inside_pages:"inside pages"};
    const keep=<K extends keyof BookSettings>(key:K)=>{
      if(JSON.stringify(draft[key])===JSON.stringify(baseSettings[key]))return;
      if(JSON.stringify(fresh[key])!==JSON.stringify(baseSettings[key])&&JSON.stringify(fresh[key])!==JSON.stringify(draft[key]))conflicts.push(labels[key]);
      next[key]=draft[key];
    };
    for(const key of Object.keys(baseSettings) as (keyof BookSettings)[])keep(key);
    if(next.length_mode==="custom"&&next.custom_inside_pages!==draft.custom_inside_pages)setCustomInput(String(next.custom_inside_pages??currentCounts.inside));
    if(selected&&selected.asset===selectedAtOpen?.asset)setSelectedAtOpen(selected);
    setBaseSettings(fresh);setDraft(next);setBaseRevision(book.revision);setPreviewKey("");setIssue("");setRefreshNeeded(false);
    setRebaseNote(conflicts.length?"The "+conflicts.join(", ")+" also changed. Review your staged choices before applying.":"Updated with the current book. Review your staged choices.");
  }
  async function apply(){
    if(!draft||!applying||!preview||mutation.current)return;
    mutation.current=true;setSaving(true);setIssue("");
    if(applyRequest.current?.hash!==preview.proposalHash)applyRequest.current={hash:preview.proposalHash,request:crypto.randomUUID()};
    try{
      const result=await workspaceRequest(project,{type:"book",input:{op:"settingsApply",settings:draft,revision:baseRevision,request:applyRequest.current.request,proposalHash:preview.proposalHash}});
      committedFocus.current=Number(result.revision);
      onApplied({change:result.change,revision:result.revision,selected:preview.selected,previous:selectedAtOpen,page:preview.page?.number,memory:preview.page?.memory});
      setDraft(undefined);onOpenChange(false);router.refresh();
    }catch(error){setIssue(error instanceof Error?error.message:"Could not apply these settings.");setRefreshNeeded(error instanceof Error&&"code" in error&&error.code==="PREVIEW_CHANGED");}
    finally{mutation.current=false;setSaving(false);}
  }
  const thumbnailPage=visiblePreview?.page??visiblePreview?.spread?.[0]??scene.pages.find(page=>page.number===selected?.page)??scene.pages[0];
  const proposedSpread=visiblePreview?.settings.length_mode!=="current"?visiblePreview?.spread:undefined;
  const previewLostSelection=Boolean(exact&&selectedAtOpen&&!preview.selected);
  const sourceAllowed=Boolean(selectedAtOpen&&data.photoSequence?.some(photo=>photo.asset===selectedAtOpen.asset)||selectedAtOpen&&data.photos.some(photo=>photo.id===selectedAtOpen.asset));
  const source=(asset:string)=>asset.startsWith("map-")?`/api/projects/${project}/map-artwork/${asset.slice(4)}`:collaborator?`/api/projects/${project}/shared-photo/${asset}`:`/api/photos/${asset}/thumbnail`;
  const audience="audienceOptions" in data?data.audienceOptions??[]:[];
  const shownDimensions=visiblePreview?{width:visiblePreview.width,height:visiblePreview.height}:{width:scene.width,height:scene.height};
  const shownInside=visiblePreview?.insidePages??currentCounts.inside,shownExported=visiblePreview?.pages??currentCounts.exported;
  const collages=visiblePreview?.collages??scene.pages.filter(page=>page.memory&&page.frames.length>1).length;
  const impact=exact?preview.changes:undefined;
  const material=Boolean(impact?.spreads.length||impact?.addedPhotos||impact?.removedPhotos);
  const impactText=impact?[
    impact.removedPhotos?impact.addedPhotos?`${impact.removedPhotos} ${impact.removedPhotos===1?"photo":"photos"} removed`:`${impact.removedPhotos} fewer ${impact.removedPhotos===1?"photo":"photos"}`:"",
    impact.addedPhotos?`${impact.addedPhotos} ${impact.addedPhotos===1?"photo":"photos"} added`:"",
    ...(visiblePreview?.length.visits===impact.keptVisits?[`All ${impact.keptVisits} ${impact.keptVisits===1?"visit":"visits"} kept`]:[])
  ].filter(Boolean).join(" · "):"";
  const dimensionsKey=(settings:BookSettings)=>{
    const {length_mode,custom_inside_pages,...other}=settings;
    return JSON.stringify(other);
  };
  const choices=visiblePreview&&draft&&dimensionsKey(visiblePreview.settings)===dimensionsKey(draft)?visiblePreview.length.choices:exact?preview.length.choices:[];
  const distinctPresets=presets.filter(mode=>{
    const choice=choices.find(item=>item.mode===mode);
    if(!choice?.compositionKey)return true;
    const same=choices.filter(item=>item.compositionKey===choice.compositionKey);
    const preferred=same.find(item=>item.mode===draft?.length_mode)??same.find(item=>item.mode===book.length_mode)??same.find(item=>item.mode==="recommended")??same[0];
    return mode===preferred?.mode;
  });
  const currentOptionCount=exact&&preview.length.mode==="current"?preview.length.inside:currentCounts.inside;
  const modeChoice=(mode:typeof presets[number])=>{
    const choice=choices.find(item=>item.mode===mode);
    return `${lengthLabels[mode]}${choice?` · ${choice.inside} inside ${choice.inside===1?"page":"pages"}`:""}`;
  };
  const alternatives=exact&&custom?preview.length.alternatives:[];
  const lengthStatus=exact&&custom?preview.length.status:undefined;
  const below=Boolean(chosenLength?.minimum!==undefined&&chosenLength.requested!==null&&chosenLength.requested<chosenLength.minimum);
  const above=Boolean(chosenLength?.maximum!==undefined&&chosenLength.requested!==null&&chosenLength.requested>chosenLength.maximum);
  const alternativeUnit=alternatives.length===1&&alternatives[0]===1?"page":"pages";
  const lengthExplanation=lengthStatus==="proved_out_of_range"&&below?`All ${chosenLength!.visits} ${chosenLength!.visits===1?"visit needs":"visits need"} at least ${chosenLength!.minimum} inside ${chosenLength!.minimum===1?"page":"pages"}.`
    :lengthStatus==="proved_out_of_range"&&above?`These photos fit up to ${chosenLength!.maximum} inside ${chosenLength!.maximum===1?"page":"pages"}.`
    :lengthStatus==="proved_gap"&&alternatives.length?`We can fit ${alternatives.join(" or ")} inside ${alternativeUnit}.`
    :lengthStatus==="options_found"?alternatives.length?`We found ${alternatives.join(" or ")} inside ${alternativeUnit}.`:"We couldn’t find a length yet."
    :undefined;
  return <>
    <button ref={opener} id="book-settings" className="quiet book-settings-trigger" type="button" disabled={disabled} onClick={open}>
      <SlidersHorizontal size={17}/><span className="settings-long">Size &amp; layout · {bookFormats[book.size].label.split(" · ").at(-1)}</span><span className="settings-short">Size</span>
    </button>
    {draft&&<dialog ref={dialog} className="book-task-dialog settings-task" aria-label="Book settings" onCancel={event=>{event.preventDefault();close();}}>
      <div className="task-dialog-header"><h2>{detail==="changes"?"Changes to your book":detail==="photo"?"Your photo":"Book settings"}</h2><button type="button" className="quiet icon-button" aria-label="Cancel book settings" disabled={saving} onClick={close}><X size={20}/></button></div>
      {detail&&<button ref={detailBack} type="button" className="quiet settings-detail-back" onClick={closeDetail}>← Back to settings</button>}
      {detail==="changes"&&<div className="settings-change-detail">
        {material?<>
          {impactText&&<p>{impactText}</p>}
          {!!impact?.spreads.length&&<p>Changed spreads · {impact.spreads.map(page=>`Page ${page}`).join(", ")}</p>}
          {preview?.issues.map((item,index)=><p className="settings-warning" key={index}>{item}</p>)}
          {!!preview?.warnings.length&&<ul className="settings-change-warnings">{preview.warnings.map((warning,index)=><li key={index}>Page {warning.page} · {warning.ppi} PPI</li>)}</ul>}
        </>:<p role="status">Review the latest preview to see changes.</p>}
      </div>}
      {detail==="photo"&&<div className="settings-photo-detail">
        {sourceAllowed&&!stale&&!refreshNeeded&&selectedAtOpen?<><img src={collaborator?source(selectedAtOpen.asset):`/api/photos/${selectedAtOpen.asset}/full`} alt="Your selected photo"/>
          <p>{data.visits.find(visit=>visit.id===selectedAtOpen.memory)?.title}</p></>:<p role="status">This photo is no longer available in this book.</p>}
      </div>}
      <div ref={fields} className="settings-fields" hidden={Boolean(detail)}>
      <div className="size-preview-card" data-size-preview={visiblePreview?.settings.size??book.size} role="group" aria-label="Book size preview">
        {thumbnailPage&&(proposedSpread&&proposedSpread.length>1?<div className="settings-spread-thumbnail">{proposedSpread.map(page=><div key={page.number} className={page.number===thumbnailPage.number?"settings-active-page":"settings-facing-page"}><PrintPage page={page} dimensions={shownDimensions} source={source}/></div>)}</div>:<PrintPage page={thumbnailPage} dimensions={shownDimensions} source={source}/>)}
        <div><strong>{bookFormats[visiblePreview?.settings.size??book.size].label.split(" · ").at(-1)}</strong>
          <p className="settings-page-count"><span>{shownInside} inside {shownInside===1?"page":"pages"}</span>{shownInside!==shownExported&&<> <span>· {shownExported} PDF {shownExported===1?"page":"pages"}</span></>}</p>
          <small>{collages} {collages===1?"collage":"collages"}</small>
          <p role="status" className={exact&&!loading&&!preview?.blocked?"sr-only":undefined}>{stale||refreshNeeded?"Current book":invalidCustom?"Last preview":loading||!exact&&!issue?"Updating preview…":issue?"Last preview":preview?.blocked?"Review these settings":"Preview ready"}</p>
          {material&&impactText&&<small>{impactText}</small>}
        </div>
      </div>
      {material&&<button type="button" className="quiet settings-detail-link" onClick={event=>showDetail("changes",event)}>See changes</button>}
      {previewLostSelection&&<p className="settings-warning">This photo is no longer on a page in the proposed book. {sourceAllowed&&<button type="button" className="quiet settings-detail-link" onClick={event=>showDetail("photo",event)}>View photo</button>}</p>}
      <div ref={choicesPanel} className="settings-choices">
      {stale&&<div role="alert"><p>The book changed while you were editing. Review a new preview before applying.</p>
        <button type="button" className="quiet" onClick={rebase}>Preview current book</button></div>}
      {rebaseNote&&<p role="status">{rebaseNote}</p>}
      {issue&&<div role="alert"><p>{issue}</p><button className="quiet" type="button" onClick={()=>{if(refreshNeeded)router.refresh();setRetry(n=>n+1);}}>{refreshNeeded?"Refresh current book":"Try preview again"}</button></div>}
      <label>Book size<select aria-label="Book size" value={draft.size} disabled={saving} onChange={event=>field("size",event.target.value as BookSize)}>
        <option value="legacy">{bookFormats.legacy.label}</option>
        <optgroup label="Centimetres">{metricBookSizes.map(size=><option key={size} value={size}>{bookFormats[size].label}</option>)}</optgroup>
        <optgroup label="Inches">{inchBookSizes.map(size=><option key={size} value={size}>{bookFormats[size].label}</option>)}</optgroup>
        <optgroup label="Paper sizes">{paperBookSizes.map(size=><option key={size} value={size}>{bookFormats[size].label}</option>)}</optgroup>
      </select></label>
      <label>Book length<select aria-label="Book length" value={draft.length_mode??"current"} disabled={saving} onChange={event=>changeLength(event.target.value as LengthMode)}>
        {((book.length_mode??"current")==="current"||draft.length_mode==="current")&&<option value="current">{lengthLabels.current} · {currentOptionCount} inside {currentOptionCount===1?"page":"pages"}</option>}
        {distinctPresets.map(mode=><option key={mode} value={mode}>{modeChoice(mode)}</option>)}
        <option value="custom">{lengthLabels.custom}</option>
      </select></label>
      {custom&&<>
        <label>Inside pages<input aria-describedby={invalidCustom?"book-length-invalid":lengthExplanation?"book-length-explanation":undefined} aria-invalid={Boolean(invalidCustom)} type="text" inputMode="numeric" value={customInput} disabled={saving} onChange={event=>changeCustom(event.target.value)}/></label>
        {invalidCustom&&<p id="book-length-invalid" className="settings-warning" role="alert">Enter 1 or more whole pages.</p>}
        {lengthExplanation&&<p id="book-length-explanation" role="status" className="settings-warning">{lengthExplanation}</p>}
        {!!alternatives.length&&lengthStatus!=="exact"&&<div className="settings-length-options">{alternatives.map(value=><button key={value} type="button" className="quiet" disabled={saving} onClick={()=>changeCustom(String(value))}>Use {value} {value===1?"page":"pages"}</button>)}</div>}
        {lengthStatus==="options_found"&&<div className="settings-length-options"><button className="quiet" type="button" onClick={close}>Keep current book</button><button className="quiet" type="button" onClick={()=>setRetry(n=>n+1)}>Try preview again</button></div>}
      </>}
      <div className="settings-pairs">
        <label>Page layout<select value={draft.page_layout} disabled={saving} onChange={event=>field("page_layout",event.target.value as BookSettings["page_layout"])}><option value="auto">Auto collages</option><option value="single">Single photos</option></select></label>
        <label>Max photos per memory<select value={draft.pick_count} disabled={saving} onChange={event=>field("pick_count",Number(event.target.value) as BookSettings["pick_count"])}>{Array.from({length:7},(_,i)=><option key={i+1}>{i+1}</option>)}</select></label>
        <label>Photo framing<select aria-label="Photo framing" value={draft.photo_fit} disabled={saving} onChange={event=>field("photo_fit",event.target.value as BookSettings["photo_fit"])}><option value="fill">Fill frames</option><option value="fit">Fit whole photos</option></select></label>
        <label>Cover colour<select value={draft.cover_color} disabled={saving} onChange={event=>field("cover_color",event.target.value as BookSettings["cover_color"])}><option value="paper">Cream</option><option value="plum">Plum</option><option value="butter">Butter</option><option value="coral">Coral</option></select></label>
      </div>
      <label className="check-line"><input type="checkbox" checked={draft.captions} disabled={saving} onChange={event=>field("captions",event.target.checked)}/>Print place and date captions</label>
      <div className="settings-more">
      <details><summary>Pages and paper</summary>
        <label>Paper<select value={draft.paper_style} disabled={saving} onChange={event=>field("paper_style",event.target.value as BookSettings["paper_style"])}><option value="warm">Warm paper</option><option value="tinted">Coloured paper</option></select></label>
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
      </div>
      </div>
      <div className="photo-actions settings-apply"><button className="quiet" type="button" disabled={saving} onClick={close}>Cancel</button>
        <button className="coral" type="button" disabled={!applying||saving} onClick={()=>void apply()}>{saving?"Applying…":"Apply changes"}</button></div>
    </dialog>}
  </>;
}

"use client";

import Link from "next/link";
import { Check, FileUp, Plus, ChevronRight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { contextAccept, contextLabel, standaloneContextProduct,type ContextProduct } from "@7book/contracts/takeout";
import {isPhotoArchive} from "@7book/contracts/photos";
import type { listContextReceipts, readContextReceipt } from "@7book/domain/account-context-import";
import type { readContextSources } from "@7book/domain/context-source";
import { useBookUploads, useUploadStatus } from "../UploadManager";
import styles from "./PlaceDetails.module.css";

type Receipt=Awaited<ReturnType<typeof readContextReceipt>>;
type Sources=Awaited<ReturnType<typeof readContextSources>>;
type Impact={key:string;photos:number;books:number;remaining:number;grants:string[];examples:string[]};

async function action(body: unknown) {
  const response=await fetch("/api/place-details",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const value=await response.json();
  if(!response.ok)throw Object.assign(new Error(value.message??"Could not save these details."),{status:response.status});
  return value;
}

function count(value:number,word:string){return `${value} ${word}${value===1?"":"s"}`;}
function coverage(first:string|null,last:string|null){
  if(!first)return "";
  const formatter=new Intl.DateTimeFormat("en-AU",{dateStyle:"medium",timeZone:"UTC"});
  const day=(value:string)=>formatter.format(new Date(value.slice(0,10)+"T12:00:00Z"));
  return !last||first.slice(0,10)===last.slice(0,10)?day(first):`${day(first)} – ${day(last)}`;
}

export function PlaceDetails({project,returnPath,initial,receipts:initialReceipts,sources:initialSources,mixed,intent,allowAdd,historyFocus,focusImports,focusReceipt,historyPage,historyPageSize,hasPhotos,timezone}:{project?:{id:string;title:string};returnPath:string;initial:Receipt|null;receipts:Awaited<ReturnType<typeof listContextReceipts>>;sources:Sources;mixed?:boolean;intent?:string;allowAdd:boolean;historyFocus:boolean;focusImports:boolean;focusReceipt?:string;historyPage:number;historyPageSize:number;hasPhotos:boolean;timezone:string}){
  const [receipt,setReceipt]=useState<Receipt|null>(initial);
  const [request,setRequest]=useState(initial?.id??"");
  const [showIntake,setShowIntake]=useState(!historyFocus);
  const importsHeading=useRef<HTMLHeadingElement>(null);
  const sourcesHeading=useRef<HTMLHeadingElement>(null);
  const impactDialog=useRef<HTMLDialogElement>(null);
  const impactOpener=useRef<HTMLElement|null>(null);
  const impactRequest=useRef<AbortController|null>(null);
  const [receipts,setReceipts]=useState(initialReceipts),[sources,setSources]=useState(initialSources);
  const [selected,setSelected]=useState<ContextProduct[] | null>(null);
  const [activity,setActivity]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [impact,setImpact]=useState<{source:string;everywhere:boolean;value?:Impact}|null>(null);
  const openingImpact=Boolean(impact);
  useEffect(()=>()=>impactRequest.current?.abort(),[]);
  useEffect(()=>{
    const element=impactDialog.current;
    if(!openingImpact||!element)return;
    element.showModal();return()=>{element.close();requestAnimationFrame(()=>{
      const opener=impactOpener.current;
      (opener?.isConnected?opener:sourcesHeading.current??importsHeading.current??document.querySelector<HTMLElement>(".place-details-page .back-link"))?.focus({preventScroll:true});
    });};
  },[openingImpact]);
  useEffect(()=>{
    if(historyFocus&&!request&&!showIntake){
      requestAnimationFrame(()=>{
        const row=focusReceipt?document.getElementById(`context-receipt-${focusReceipt}`):null;
        const heading=focusImports?importsHeading.current:sourcesHeading.current??importsHeading.current;
        const target=row??heading;
        target?.focus({preventScroll:true});target?.scrollIntoView({block:row?"center":"start",behavior:"instant"});
      });
    }
  },[historyFocus,focusImports,focusReceipt,request,showIntake]);
  const [extraChanges,setExtraChanges]=useState<{items:Receipt["changes"];next:string|null}|null>(null);
  const [changesOpen,setChangesOpen]=useState(false);
  const changeCursors=useRef<string[]>([]);
  const restoredReceipt=useRef("");
  const input=useRef<HTMLInputElement>(null);
  const resumeInput=useRef<HTMLInputElement>(null);
  const forBook=useBookUploads();const transfers=useUploadStatus().files.filter(file=>file.project==="context"&&file.batch===request);
  const loading=receipt?.state==="inspecting"&&(receipt.files.length<receipt.expectedFiles||receipt.files.some(file=>file.state==="transferring"));
  const confirmed=receipt?.state==="confirmed"||receipt?.state==="active";
  const settled=receipt?.state==="active"&&!receipt.checking;
  const changed=Boolean(receipt?.placed||receipt?.moved||receipt?.unplaced);
  const savedProducts=receipt?.products.filter(product=>receipt.result?.sources.some(source=>source.product===product.product&&source.sourceId))??[];
  const savedIds=new Set(receipt?.result?.sources.flatMap(source=>source.sourceId?[source.sourceId]:[])??[]);
  const hasDetails=savedIds.size>0;
  const removed=Boolean(settled&&hasDetails&&receipt?.activeSources?.length===0);
  const partiallyRemoved=Boolean(settled&&receipt?.activeSources?.length&&receipt.activeSources.length<savedIds.size);
  const savedName=savedProducts.length===1?contextLabel[savedProducts[0].product]:"Place details";
  const coverageStart=savedProducts.flatMap(product=>product.first?[product.first]:[]).sort()[0]??null;
  const coverageEnd=savedProducts.flatMap(product=>product.last?[product.last]:[]).sort().at(-1)??coverageStart;
  const scope=receipt?.scope==="book"?project?.title??"This book":"Across your library";
  const managePath=`?${new URLSearchParams({return:returnPath,manage:"1",...(project?{book:project.id}:{})})}`;
  const impactSource=sources.find(source=>source.id===impact?.source);
  const removalLabel=impactSource?contextLabel[impactSource.product]:"Place details";
  const removalScope=impact?.everywhere?"everywhere":impactSource?.scope==="book"?`from ${impactSource.book_title??"this book"}`:impactSource?.scope==="batch"?"from this upload":"from your library";
  const removalAction=impact?.everywhere?"Remove everywhere":impactSource?.scope==="book"?"Remove from this book":impactSource?.scope==="batch"?"Remove from this upload":"Remove from library";
  const products=receipt?.products.filter(product=>product.records>0)??[];
  const picked=selected??products.filter(product=>product.product!=="maps-activity").map(product=>product.product);
  const chosen=picked.filter(product=>product!=="maps-activity"||activity);
  const historyPath=`?${new URLSearchParams({return:returnPath,imports:String(historyPage),manage:"1",...(request?{focusReceipt:request}:{}),...(project?{book:project.id}:{})})}${request?`#context-receipt-${request}`:""}`;
  const returnLabel=returnPath.startsWith("/projects/")?"Back to book":returnPath.startsWith("/reports")?"Back to Reports":returnPath.startsWith("/connected-accounts")?"Back to Connected accounts":returnPath.startsWith("/privacy")?"Back to Privacy & data":returnPath.startsWith("/help")?"Back to Help":returnPath.startsWith("/places")?"Back to Your places":"Back to All photos";
  const historyRows=receipts.slice(0,historyPageSize).map((item,index)=>{
    const granted=new Set(item.result?.sources.flatMap(source=>source.sourceId?[source.sourceId]:[])).size;
    const savedStatus=granted>0&&item.activeSources?.length===0?"Removed":granted>(item.activeSources?.length??granted)?"Some details removed":"Saved";
    return {item,index,title:item.products.map(product=>contextLabel[product.product]).join(", ")||item.files[0]?.name||"Place details",
      date:new Date(item.createdAt).toLocaleString("en-AU",{timeZone:timezone,dateStyle:"medium",timeStyle:"short"}),
      status:item.state==="active"?(item.checking?"Updating places":savedStatus):item.state==="confirmed"?"Updating places":item.state==="inspecting"?"Continue import":"Could not finish"};
  });
  function rememberHistoryRow(receiptId:string){
    const url=new URL(window.location.href);url.searchParams.set("focusReceipt",receiptId);url.hash=`context-receipt-${receiptId}`;
    window.history.replaceState(window.history.state,"",url);
  }

  useEffect(()=>{
    if(!request)return;
    setExtraChanges(null);
    changeCursors.current=[];
    restoredReceipt.current="";
    setChangesOpen(new URL(window.location.href).searchParams.get("changes")==="1");
    const controller=new AbortController();
    let issued=0,applied=0;
    const update=async()=>{
      const sequence=++issued;
      try{
        const response=await fetch(`/api/place-details?receipt=${request}`,{signal:controller.signal,cache:"no-store"});
        if(response.ok){
          const value:Receipt=await response.json();
          if(controller.signal.aborted||sequence<applied)return;
          applied=sequence;
          setReceipt(previous=>previous?.id===value.id&&(previous.state!=="inspecting"&&value.state==="inspecting"||previous.state==="active"&&value.state==="confirmed")?previous:value);
        }else if(response.status===404&&!controller.signal.aborted&&sequence>=applied){
          applied=sequence;setError("This import is no longer available.");
        }
      }catch{}
    };
    void update();const timer=window.setInterval(update,2000);
    window.addEventListener("7book-transfer-finished",update);
    return()=>{controller.abort();window.clearInterval(timer);window.removeEventListener("7book-transfer-finished",update)};
  },[request]);
  async function moreChanges(){
    const after=extraChanges?.next??receipt?.nextChanges;
    if(!after||!receipt||busy)return;
    setBusy(true);
    try{
      const response=await fetch(`/api/place-details?receipt=${receipt.id}&after=${encodeURIComponent(after)}`,{cache:"no-store"});
      if(!response.ok)throw new Error("Could not open more changes.");
      const result:Receipt=await response.json();
      changeCursors.current.push(after);
      setExtraChanges({items:[...(extraChanges?.items??[]),...result.changes],next:result.nextChanges});
    }catch(problem){setError(problem instanceof Error?problem.message:"Could not open more changes.");}
    finally{setBusy(false);}
  }
  const groupedChanges=Map.groupBy([...(receipt?.changes??[]),...(extraChanges?.items??[])],change=>change.project??(change.unused?"unused":"library"));

  function toggleChanges(open:boolean){
    setChangesOpen(open);
    const url=new URL(window.location.href);
    if(open)url.searchParams.set("changes","1");else url.searchParams.delete("changes");
    window.history.replaceState(null,"",url);
  }
  function rememberChange(key:string){
    try{sessionStorage.setItem(`7book-receipt-return:${request}`,JSON.stringify({key,top:scrollY,cursors:changeCursors.current}));}catch{}
  }
  useEffect(()=>{
    if(!changesOpen||!receipt||receipt.state!=="active"||receipt.checking||restoredReceipt.current===request)return;
    let saved:{key:string;top:number;cursors:string[]}|null;
    try{saved=JSON.parse(sessionStorage.getItem(`7book-receipt-return:${request}`)??"null");}catch{return;}
    if(!saved)return;
    restoredReceipt.current=request;
    const controller=new AbortController();
    const restore=async()=>{
      const items:Receipt["changes"]=[];let next=receipt.nextChanges;
      for(const cursor of saved.cursors??[]){
        if(cursor!==next||controller.signal.aborted)break;
        const response=await fetch(`/api/place-details?receipt=${receipt.id}&after=${encodeURIComponent(cursor)}`,{cache:"no-store",signal:controller.signal});
        if(!response.ok)break;
        const result:Receipt=await response.json();items.push(...result.changes);next=result.nextChanges;changeCursors.current.push(cursor);
      }
      if(controller.signal.aborted)return;
      if(items.length)setExtraChanges({items,next});
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if(controller.signal.aborted)return;
        const link=[...document.querySelectorAll<HTMLElement>("[data-receipt-change]")].find(node=>node.dataset.receiptChange===saved.key);
        if(link){window.scrollTo({top:saved.top,behavior:"instant"});link.focus({preventScroll:true});
          const rect=link.getBoundingClientRect(),header=document.querySelector("header.site-header")?.getBoundingClientRect().bottom??0;
          if(rect.top<header||rect.bottom>innerHeight)link.scrollIntoView({block:"center",behavior:"instant"});}
        try{sessionStorage.removeItem(`7book-receipt-return:${request}`);}catch{}
      }));
    };
    void restore().catch(()=>{});
    return()=>controller.abort();
  },[changesOpen,request,receipt?.state,receipt?.checking]);

  async function refreshLists(){
    const [history,details]=await Promise.all([fetch(`/api/place-details?imports=${historyPage}`,{cache:"no-store"}),fetch("/api/place-details?sources=1",{cache:"no-store"})]);
    if(history.ok)setReceipts(await history.json());
    if(details.ok)setSources(await details.json());
  }
  useEffect(()=>{if(receipt?.state==="active"){void refreshLists().catch(()=>{});}},[receipt?.state,receipt?.checking]);

  async function add(files:FileList|File[]){
    if(busy||request)return;
    const incoming=Array.from(files);if(!incoming.length)return;
    if(incoming.some(file=>!isPhotoArchive(file.name)&&!standaloneContextProduct(file.name))){
      setError("Choose exported Calendar, Timeline, reservation, saved-place files or a supported Takeout ZIP.");return;
    }
    const requestId=crypto.randomUUID();setBusy(true);setError("");setSelected(null);setActivity(false);
    try{
      await action({op:"begin",request:requestId,files:incoming.length,project:project?.id,mixed,intent});
      setRequest(requestId);
      const url=new URL(window.location.href);url.searchParams.set("receipt",requestId);window.history.replaceState(null,"",url.toString());
      forBook("context").addFiles(incoming.map(file=>({data:file,name:file.name,type:file.type,meta:{name:file.name,batch:requestId,transfer:crypto.randomUUID()}})));
    }catch(problem){setError(problem instanceof Error?problem.message:"Could not open these files.");}
    finally{setBusy(false);}
  }
  function resume(files:FileList){
    if(!receipt||!request)return;
    const pending=receipt.files.filter(file=>file.state==="transferring");
    const staged=Array.from(files).filter(file=>isPhotoArchive(file.name)||standaloneContextProduct(file.name)).flatMap(file=>{
      const index=pending.findIndex(item=>item.name===file.name&&item.bytes===file.size);
      if(index>=0){const [original]=pending.splice(index,1);return [{data:file,name:file.name,type:file.type,meta:{name:file.name,batch:request,transfer:original.id}}];}
      if(receipt.files.some(item=>item.name===file.name&&item.bytes===file.size))return [];
      return [{data:file,name:file.name,type:file.type,meta:{name:file.name,batch:request,transfer:crypto.randomUUID()}}];
    });
    try{if(staged.length)forBook("context").addFiles(staged);else setError("Choose the original files that have not finished transferring.");}
    catch(problem){setError(problem instanceof Error?problem.message:"Could not resume. Choose the original files again.");}
  }
  async function cancel(){
    if(!request||busy)return;setBusy(true);setError("");
    try{await action({op:"cancel",receipt:request});const uploader=forBook("context");for(const file of uploader.getFiles())if(file.meta.batch===request)uploader.removeFile(file.id);clear();await refreshLists();}
    catch(problem){setError(problem instanceof Error?problem.message:"Could not cancel.");}finally{setBusy(false)}
  }
  function clear(){setRequest("");setReceipt(null);setSelected(null);setActivity(false);setShowIntake(!historyFocus);const url=new URL(window.location.href);url.searchParams.delete("receipt");url.searchParams.delete("changes");window.history.replaceState(null,"",url.toString());}
  async function promote(source:Sources[number]){
    if(busy)return;
    clear();setError("");window.scrollTo({top:0,behavior:"auto"});
    if(source.consent_version!=="v2.3"){
      setError("Choose the original or a newer export to use these details across your library. Your earlier permission stays in place.");
      return;
    }
    setBusy(true);
    try{
      const request=crypto.randomUUID();
      await action({op:"promote",source:source.id,request});
      const url=new URL(window.location.href);url.searchParams.set("receipt",request);window.history.replaceState(null,"",url.toString());
      setRequest(request);
    }catch(problem){setError(problem instanceof Error?problem.message:"Could not prepare these details.");}
    finally{setBusy(false);}
  }
  async function confirm(scope:"library"|"book",photos=false,details=true){
    if(!receipt||busy||!photos&&!chosen.length)return;setBusy(true);setError("");
    try{await action({op:"confirm",receipt:receipt.id,inspection:receipt.inspection,scope,products:details?chosen:[],activity:details&&activity,photos});setReceipt({...receipt,state:"confirmed",scope});}
    catch(problem){setError(problem instanceof Error?problem.message:"Could not confirm these details.");}finally{setBusy(false);}
  }
  async function readImpact(source:string,everywhere:boolean){
    impactRequest.current?.abort();
    const controller=new AbortController();
    impactRequest.current=controller;
    setImpact({source,everywhere});setError("");setNotice("");
    try{
      const response=await fetch(`/api/place-details?source=${source}&everywhere=${everywhere?1:0}`,{cache:"no-store",signal:controller.signal});
      if(!response.ok)throw new Error("Could not check which photos and books use this source.");
      const value=await response.json();
      if(!controller.signal.aborted)setImpact({source,everywhere,value});
    }catch(problem){
      if(!controller.signal.aborted)setError(problem instanceof Error?problem.message:"Could not check this source.");
    }
  }
  function dismissImpact(){
    impactRequest.current?.abort();
    setImpact(null);
    setError("");
  }
  async function remove(){
    if(!impact?.value||busy)return;setBusy(true);setError("");
    const expected=impact.value;
    const completed=()=>{
      setSources(previous=>previous.filter(source=>!expected.grants.includes(source.id)));dismissImpact();
      setNotice(`${removalLabel} removed ${removalScope}.`);
      void refreshLists().catch(()=>{});
    };
    try{await action({op:"remove",source:impact.source,everywhere:impact.everywhere,impact:expected.key});completed();
    }
    catch(problem){
      if(problem instanceof Error&&"status" in problem&&problem.status===409){
        await readImpact(impact.source,impact.everywhere);setError("Details changed. Check the updated removal before confirming.");
      }else{
        // A lost response is ambiguous. Check the actual grant state before
        // offering a retry, so an already committed removal cannot look failed.
        try{
          const response=await fetch("/api/place-details?sources=1",{cache:"no-store"});
          if(response.ok){
            const current:Sources=await response.json();setSources(current);
            if(expected.grants.every(id=>!current.some(source=>source.id===id))){completed();return;}
            if(!current.some(source=>source.id===impact.source)){dismissImpact();setError("Details changed. Review the remaining sources.");return;}
          }
        }catch{}
        setError(problem instanceof Error?problem.message:"Could not remove these details.");setImpact({...impact,value:undefined});
      }
    }finally{setBusy(false)}
  }

  return <section className={`workspace-content place-details-page ${styles.page}`}>
    <Link className={`back-link ${styles.back}`} href={historyFocus&&request?historyPath:returnPath}><span aria-hidden="true">← </span>{historyFocus&&request?"Back to imports":returnLabel}</Link>
    {(showIntake||request)&&<section className="context-sheet panel form-stack" aria-label="Add place details">
      {!request&&!allowAdd?<><h1>Your place details</h1><p>Adding new details is paused. You can still view and remove the details you previously added.</p></>:!request?<>
        <h1>{mixed?"Add from Google Takeout":"Add place details"}</h1><p>{mixed?"Choose the ZIP files from your export. You can include photos and choose which place details to use.":"Use exported Calendar, Timeline, reservations or saved places to help find where your photos were taken."}</p>
        <div className={`context-drop ${styles.drop}`} onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();void add(event.dataTransfer.files)}}>
          <FileUp size={34} aria-hidden="true"/><strong className={styles.dragHint}>Drop place-details files here</strong>
          <button className="coral" disabled={busy} type="button" onClick={()=>input.current?.click()}>Choose files</button>
          <input ref={input} hidden type="file" multiple accept={contextAccept} aria-label="Choose place details" onChange={event=>{if(event.target.files)void add(event.target.files)}} />
          <small>{mixed?"You’ll approve the photo processing estimate separately. Place details use 0 credits.":"Photos won’t be added. No processing credits are needed."}</small>
        </div>
      </>: loading||!receipt?<>
        <h1>{transfers.length?"Adding place details":"Checking place details"}</h1>
        <p role="status">{receipt?.files.filter(file=>file.state!=="transferring").length??0} of {receipt?.expectedFiles??transfers.length} files checked.</p>
        {transfers.some(file=>file.failed)?<><p role="alert">A transfer could not finish. Retry it or choose the files again.</p>
          <button type="button" className="quiet" onClick={()=>{for(const file of transfers.filter(file=>file.failed))void forBook("context").retryUpload(file.id).catch(()=>setError("Could not resume the transfer."));}}>Retry transfer</button></>
          :transfers.length>0?<p>Keep this tab open until your files are transferred.</p>:<p>7book is checking the selected files.</p>}
        {!transfers.length&&loading&&<><button className="quiet" type="button" onClick={()=>resumeInput.current?.click()}>Resume with original files</button><input ref={resumeInput} type="file" hidden multiple accept={contextAccept}
          aria-label="Resume place-details files" onChange={event=>{if(event.target.files)resume(event.target.files)}}/></>}
        <button className="quiet" disabled={busy} type="button" onClick={()=>void cancel()}>Cancel</button>
      </>:receipt.state==="inspecting"?<>
        <small className={styles.eyebrow}>Google Takeout</small><h1>{products.length?"Use these details to find places?":receipt.mixed&&receipt.photos?"Add your photos":"No usable place details found"}</h1>
        <p>Help place photos in your library and books you own, now and in future. People with book access may see resulting public place names. Your files stay private.</p>
        {receipt.products.map(product=><label className="context-product" key={product.product}>
          <input type="checkbox" disabled={!product.records||product.product==="maps-activity"&&!activity} checked={chosen.includes(product.product)} onChange={event=>setSelected(event.target.checked?[...new Set([...picked,product.product])]:picked.filter(value=>value!==product.product))}/>
          <span><strong>{contextLabel[product.product]}</strong><small>{product.records?count(product.records,"record"):product.product==="timeline"?"No visits found in this file":"No supported records"}{product.first&&` · ${coverage(product.first,product.last)}`}{product.skipped>0&&` · ${product.skipped} skipped`}</small></span>
        </label>)}
        {products.some(product=>product.product==="maps-activity")&&<label className="check-line"><input type="checkbox" checked={activity} onChange={event=>{setActivity(event.target.checked);setSelected(event.target.checked?[...new Set([...picked,"maps-activity" as const])]:picked.filter(product=>product!=="maps-activity"));}}/> Include sensitive Maps activity</label>}
        {receipt.files.some(file=>file.state!=="inspected")&&<small>Some files had no supported records or could not be opened safely. Valid details can still be added.</small>}
        <div className="context-quote"><strong>0 credits for place details</strong><small>{receipt.mixed&&receipt.photos?`${count(receipt.photos,"photo")} in these files. Review the photo estimate separately.`:"Photos won’t be added."}</small></div>
        {receipt.mixed&&receipt.photos>0&&<div className="form-stack">
          <button className="coral" type="button" disabled={busy||!chosen.length} onClick={()=>void confirm("library",true)}>Add photos & use details across my library</button>
          {project&&<button className="quiet" type="button" disabled={busy||!chosen.length} onClick={()=>void confirm("book",true)}>Add photos & use details in this book</button>}
          <button className="quiet" type="button" disabled={busy} onClick={()=>void confirm("library",true,false)}>Photos only</button>
        </div>}
        <button className={receipt.mixed&&receipt.photos?"quiet":"coral"} disabled={busy||!chosen.length} type="button" onClick={()=>void confirm("library")}><Check size={18}/> {receipt.mixed&&receipt.photos?"Use details only across my library":"Use across my library"}</button>
        {project&&<button className="quiet" disabled={busy||!chosen.length} type="button" onClick={()=>void confirm("book")}>This book only · {project.title}</button>}
        <button className="quiet" disabled={busy} type="button" onClick={()=>void cancel()}>Cancel</button>
      </>:confirmed?<>
        <h1>{!settled?"Updating places":removed?`${savedName} removed`:changed?"Place details added":hasDetails?`${savedName} saved`:receipt.photoBatch?"Photos ready for review":receipt.addingPhotos?"Preparing your photos":"Import saved"}</h1>
        {settled&&hasDetails&&<div className={styles.savedScope}><strong>{scope}</strong>{coverageStart&&<span>{coverage(coverageStart,coverageEnd)}</span>}</div>}
        <p role="status">{!settled?"You can leave now. 7book will update your photos and affected books automatically.":removed?"These details are no longer used to find places.":changed?"Your photo library and affected books are up to date.":hasDetails?"No places changed yet. We’ll use these details when you add compatible photos.":"Review the photo processing estimate before processing."}</p>
        {partiallyRemoved&&<p>Some details from this import have since been removed.</p>}
        <div className="context-quote">
          {receipt.placed>0&&<strong>{count(receipt.placed,"photo")} placed</strong>}{receipt.moved>0&&<strong>{count(receipt.moved,"photo")} moved</strong>}{receipt.unplaced>0&&<strong>{count(receipt.unplaced,"photo")} now unplaced</strong>}{receipt.books>0&&<strong>{count(receipt.books,"book")} updated</strong>}<strong>0 credits</strong>
        </div>
        {receipt.result?.sources.some(source=>source.duplicate)&&<p>Already added details were reused.</p>}
        {receipt.addingPhotos&&<p role="status">Preparing your photo upload. You can leave now.</p>}
        {receipt.files.some(file=>file.photoIssue)&&<p role="alert">Some photos could not be added. {receipt.files.find(file=>file.photoIssue)?.photoIssue} <Link href="/photos?add=1#add-photos">Add photos again</Link></p>}
        {receipt.photoBatch&&<Link className="button coral" href={`/reports?batch=${receipt.photoBatch}`}>Review photo processing</Link>}
        {receipt.changes.length>0&&<details open={changesOpen} onToggle={event=>toggleChanges(event.currentTarget.open)}><summary>See changes</summary>{[...groupedChanges].map(([group,changes])=><section className="receipt-changes" key={group}><h3>{group==="unused"?"Photos outside books":group==="library"?"All photos":changes[0].title??"Book"}</h3>
          <ul className="activity-list">{changes.map(change=><li key={`${change.project??"library"}:${change.asset}`}><Link data-receipt-change={`${change.project??"library"}:${change.asset}`} onClick={()=>rememberChange(`${change.project??"library"}:${change.asset}`)} href={change.project&&change.attached?`/projects/${change.project}?view=photos&photo=${change.asset}`:`/photos?photo=${change.asset}`}><img src={`/api/photos/${change.asset}/thumbnail`} alt=""/> View {change.outcome} photo{change.project&&!change.attached?" in All photos":""}</Link></li>)}</ul></section>)}
          {(extraChanges?extraChanges.next:receipt.nextChanges)&&<button className="quiet" type="button" disabled={busy} onClick={()=>void moreChanges()}>More changes</button>}</details>}
        {settled&&!receipt.addingPhotos&&!receipt.photoBatch&&<Link className="button coral" href={!hasPhotos?"/photos?add=1#add-photos":returnPath}>{!hasPhotos?"Add photos":returnLabel.replace("Back to","Return to")}</Link>}
        {settled&&<Link className="quiet" href={managePath}>Manage sources</Link>}
      </>:<><h1>Could not add these details</h1><p>Previously authorised details remain available.</p><button type="button" onClick={clear}>Choose again</button></>}
      {error&&<p role="alert">{error}</p>}
    </section>}
    {!request&&!showIntake&&<div className={styles.manageHeader}><h1>Place details</h1>{allowAdd&&<button className="coral" type="button" onClick={()=>{setShowIntake(true);requestAnimationFrame(()=>document.querySelector<HTMLElement>(".context-drop button")?.focus());}}>Add place details</button>}</div>}
    {!request&&!showIntake&&!allowAdd&&<p role="status">Adding new details is paused. You can still view and remove saved details.</p>}
    {notice&&!request&&!impact&&<p role="status" className={styles.removalNotice}>{notice}</p>}
    {!request&&!showIntake&&error&&!impact&&<p role="alert">{error}</p>}
    {!request&&(sources.length>0||!allowAdd)&&<section className="panel form-stack"><h2 ref={sourcesHeading} tabIndex={-1} className={styles.historyHeading}>Active sources</h2>
      {sources.length===0?<p>No place details added yet.</p>:sources.map(source=><article className="context-source-row" key={source.id}>
        <div><h3>{contextLabel[source.product]}</h3><small>{source.scope==="library"?"Across your library":source.scope==="book"?source.book_title??"This book":source.batch_name??"One upload"} · {count(source.records,"record")}{source.coverage_start&&` · ${coverage(source.coverage_start,source.coverage_end)}`}</small></div>
        <div className="photo-actions">{allowAdd&&source.scope!=="library"&&<button className="quiet" type="button" onClick={()=>void promote(source)}>Use across my library</button>}<button className="quiet" type="button" onClick={event=>{impactOpener.current=event.currentTarget;void readImpact(source.id,false);}}>{source.scope==="library"?"Remove from my library":"Remove"}</button></div>

      </article>)}
    </section>}
    {impact&&<dialog ref={impactDialog} className={`book-task-dialog context-impact ${styles.removal}`} aria-label="Confirm place details removal" onCancel={event=>{event.preventDefault();if(!busy)dismissImpact();}}>
      <header className="task-dialog-header"><h2>Remove {removalLabel} {removalScope}?</h2><button type="button" className="quiet icon-button" aria-label="Close confirmation" disabled={busy} onClick={dismissImpact}><X size={20}/></button></header>
      {!!impact.value?.examples?.length&&<div className={styles.affectedPhotos}>{impact.value.examples.map(asset=><img key={asset} src={`/api/photos/${asset}/thumbnail`} alt="" onError={event=>{event.currentTarget.hidden=true;}}/>)}</div>}
      {impact.everywhere&&<p>This also removes every restricted use of this source in your books and uploads.</p>}
      {impact.value?<p>{count(impact.value.photos,"photo")} and {count(impact.value.books,"book")} may change. Your chosen places and previous downloads stay saved.{impact.value.remaining>0&&` ${count(impact.value.remaining,"restricted use")} will remain.`}</p>:<p role="status">Checking affected photos and books…</p>}
      {error&&<p role="alert">{error}</p>}
      {!!impact.value?.remaining&&!impact.everywhere&&<button className="quiet" type="button" disabled={busy} onClick={()=>void readImpact(impact.source,true)}>Remove everywhere instead</button>}
      {impact.everywhere&&<button className="quiet" type="button" disabled={busy} onClick={()=>void readImpact(impact.source,false)}>Limit removal to {impactSource?.scope==="book"?"this book":impactSource?.scope==="batch"?"this upload":"your library"}</button>}
      <div className={`photo-actions ${styles.removalActions}`}><button className="quiet" type="button" disabled={busy} onClick={dismissImpact}>Keep details</button><button className="coral" type="button" disabled={busy||!impact.value} onClick={()=>void remove()}>{removalAction}</button></div>
      {!impact.value&&error&&<button type="button" className="quiet" disabled={busy} onClick={()=>void readImpact(impact.source,impact.everywhere)}>Retry</button>}
    </dialog>}
    {!request&&(receipts.length>0||historyPage>1||historyFocus)&&<section className="panel form-stack"><h2 ref={importsHeading} tabIndex={-1} className={styles.historyHeading}>Imports</h2>{historyRows.map(({item,index,title,date,status})=><Link id={`context-receipt-${item.id}`} data-context-receipt={item.id} className={`context-source-row ${styles.historyHeading}`} key={item.id} onClick={()=>rememberHistoryRow(item.id)} href={`?${new URLSearchParams({receipt:item.id,return:returnPath,imports:String(historyPage),...(project?{book:project.id}:{})})}`}>
      <span><strong>{title}</strong><small>{date} · {status}{historyRows.some(other=>other.index!==index&&other.title===title&&other.date===date&&other.status===status)&&` · Import ${(historyPage-1)*historyPageSize+index+1}`}</small></span><b>0 credits</b><ChevronRight size={16} aria-hidden="true"/></Link>)}
      {(historyPage>1||receipts.length>historyPageSize)&&<nav className="photo-actions" aria-label="Place detail import pages"><span>Page {historyPage}</span>{historyPage>1&&<Link href={`?${new URLSearchParams({return:returnPath,manage:"1",imports:String(historyPage-1),...(project?{book:project.id}:{})})}`}>Newer imports</Link>}{receipts.length>historyPageSize&&<Link href={`?${new URLSearchParams({return:returnPath,manage:"1",imports:String(historyPage+1),...(project?{book:project.id}:{})})}`}>Older imports</Link>}</nav>}
    </section>}
  </section>;
}

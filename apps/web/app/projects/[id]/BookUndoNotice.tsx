"use client";

import {useEffect,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {workspaceRequest} from "./workspace-client";
import {occurrenceLink,type Occurrence} from "@7book/book/occurrences";
import {safeProofReturn,withProofReturn} from "./book-navigation";

type Receipt={change:string;revision:number;selected?:Occurrence};
const storage=(project:string,actor:string)=>"7book-settings-undo:"+actor+":"+project;
const eventName="7book-book-settings-receipt";
export const settingsRefreshEvent="7book-book-settings-refresh";
export function publishSettingsReceipt(project:string,actor:string,receipt:Receipt){
  if(!receipt.change)return;
  try{sessionStorage.setItem(storage(project,actor),JSON.stringify(receipt));}catch{}
  window.dispatchEvent(new CustomEvent(eventName,{detail:{project,actor,receipt}}));
}
export function clearSettingsReceipt(project:string,actor:string){
  try{sessionStorage.removeItem(storage(project,actor));}catch{}
  window.dispatchEvent(new CustomEvent(eventName,{detail:{project,actor}}));
}
export function BookUndoNotice({project,actor,revision,proof=false}:{project:string;actor:string;revision:number;proof?:boolean}){
  const router=useRouter();
  const [receipt,setReceipt]=useState<Receipt>();
  const [issue,setIssue]=useState("");
  const [busy,setBusy]=useState(false);
  const [pendingRevision,setPendingRevision]=useState(0);
  const pending=useRef(false);
  useEffect(()=>{
    try{setReceipt(JSON.parse(sessionStorage.getItem(storage(project,actor))??"null")??undefined);}catch{}
    const receive=(event:Event)=>{
      const detail=(event as CustomEvent<{project:string;actor:string;receipt?:Receipt}>).detail;
      if(detail?.project===project&&detail.actor===actor){setReceipt(detail.receipt);setIssue("");}
    };
    window.addEventListener(eventName,receive);return()=>window.removeEventListener(eventName,receive);
  },[project,actor]);
  async function undo(){
    if(!receipt||pending.current)return;
    pending.current=true;setBusy(true);
    try{
      const result=await workspaceRequest(project,{type:"book",input:{op:"settingsUndo",revision,change:receipt.change}});
      const nextRevision=Number(result.revision);
      setPendingRevision(nextRevision);
      window.dispatchEvent(new CustomEvent(settingsRefreshEvent,{detail:{project,actor,revision:nextRevision}}));
      if(proof&&receipt.selected)window.history.replaceState(history.state?.proofProject===project?{proofProject:project}:null,"",withProofReturn(occurrenceLink(project,receipt.selected,new URLSearchParams(location.search).get("zoom")==="1"),safeProofReturn(new URLSearchParams(location.search).get("return"))));
      clearSettingsReceipt(project,actor);router.refresh();
    }catch(error){setIssue(error instanceof Error?error.message:"Could not undo settings.");}
    finally{pending.current=false;setBusy(false);}
  }
  if(pendingRevision>revision)return <p className="proof-undo" role="status">Updating your pages…</p>;
  if(!receipt)return null;
  if(revision<receipt.revision)return <p className="proof-undo" role="status">Updating your pages…</p>;
  return <div className="proof-undo" role="status"><div><strong>Book settings updated</strong>
    {issue&&<p role="alert">{issue}</p>}</div>
    <button type="button" className="quiet" aria-label="Undo book settings" disabled={busy||revision<receipt.revision} onClick={()=>void undo()}>Undo</button></div>;
}

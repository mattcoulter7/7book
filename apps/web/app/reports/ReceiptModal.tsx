"use client";

import { useEffect,useLayoutEffect,useRef,type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { X } from "lucide-react";

function receiptKey(owner:string,path:string,batch:string) {
  const url=new URL(path,window.location.origin);
  url.searchParams.delete("batch");
  url.searchParams.sort();
  return `7book-receipt-return:${owner}:${batch}:${url.pathname}${url.search}`;
}

export function UploadReceiptLink({owner,batch,href,children}:{owner:string;batch:string;href:string;children:ReactNode}) {
  return <Link className="report-row" data-upload-receipt={batch} href={href} scroll={false} onNavigate={()=>{
    try {sessionStorage.setItem(receiptKey(owner,href,batch),String(window.scrollY));} catch { /* The ordinary receipt link remains available. */ }
  }}>{children}</Link>;
}

function restoreReceiptAnchor(owner:string,path:string,batch:string,top:number|null) {
  try {sessionStorage.removeItem(receiptKey(owner,path,batch));} catch {}
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
    const target=document.querySelector<HTMLElement>(`[data-upload-receipt="${batch}"]`)??document.getElementById("reports-heading");
    if(top!==null)window.scrollTo({top,behavior:"instant"});
    target?.focus({preventScroll:top!==null});
  }));
}

export function ReceiptModal({owner,closePath,batch,children}:{owner:string;closePath:string;batch:string;children:ReactNode}){
  const router=useRouter();
  const dialog=useRef<HTMLDialogElement>(null);
  const closing=useRef(false);
  const savedScroll=useRef<number|null>(null);
  const close=()=>{
    closing.current=true;
    dialog.current?.close();
    router.replace(closePath,{scroll:false});
    restoreReceiptAnchor(owner,closePath,batch,savedScroll.current);
  };
  useLayoutEffect(()=>{
    const element=dialog.current;
    if(closing.current||!element?.isConnected||element.open)return;
    try {
      const saved=sessionStorage.getItem(receiptKey(owner,closePath,batch));
      if(saved!==null&&Number.isFinite(Number(saved))&&Number(saved)>=0)savedScroll.current=Number(saved);
    } catch {}
    element.showModal();
    let second=0;
    const first=requestAnimationFrame(()=>{second=requestAnimationFrame(()=>{
      if(!closing.current&&savedScroll.current!==null)window.scrollTo({top:savedScroll.current,behavior:"instant"});
    });});
    return ()=>{cancelAnimationFrame(first);cancelAnimationFrame(second);};
  },[owner,closePath,batch]);
  useEffect(()=>{
    const element=dialog.current;
    return()=>{
      element?.close();
      const current=new URL(window.location.href);
      if(!closing.current&&!current.searchParams.has("batch")&&receiptKey(owner,current.href,batch)===receiptKey(owner,closePath,batch)){
        restoreReceiptAnchor(owner,closePath,batch,savedScroll.current);
      }
    };
  },[owner,closePath,batch]);
  return <dialog ref={dialog} className="book-task-dialog upload-receipt-dialog" aria-label="Upload details"
    onCancel={event=>{event.preventDefault();close();}} onClick={event=>{if(event.target===event.currentTarget)close();}}>
      <header className="task-dialog-header"><h2>Upload details</h2><button className="quiet icon-button" type="button" aria-label="Close upload details" onClick={close} autoFocus><X size={20}/></button></header>
      {children}
    </dialog>;
}

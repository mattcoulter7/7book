"use client";

import { useEffect,useLayoutEffect,useRef,type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";

export function ReceiptModal({closePath,batch,children}:{closePath:string;batch:string;children:ReactNode}){
  const router=useRouter();
  const dialog=useRef<HTMLDialogElement>(null);
  const closing=useRef(false);
  const close=()=>{
    closing.current=true;
    dialog.current?.close();
    router.replace(closePath,{scroll:false});
    requestAnimationFrame(()=>{
      const target=document.querySelector<HTMLElement>(`[data-upload-receipt="${batch}"]`)??document.getElementById("reports-heading");
      target?.focus({preventScroll:true});
    });
  };
  useLayoutEffect(()=>{
    const element=dialog.current;
    if(!closing.current&&element?.isConnected&&!element.open)element.showModal();
  });
  useEffect(()=>{
    const element=dialog.current;
    return()=>{element?.close();};
  },[]);
  return <dialog ref={dialog} className="book-task-dialog upload-receipt-dialog" aria-label="Upload details"
    onCancel={event=>{event.preventDefault();close();}} onClick={event=>{if(event.target===event.currentTarget)close();}}>
      <header className="task-dialog-header"><h2>Upload details</h2><button className="quiet icon-button" type="button" aria-label="Close upload details" onClick={close} autoFocus><X size={20}/></button></header>
      {children}
    </dialog>;
}

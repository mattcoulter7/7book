"use client";

import { useEffect, useRef } from "react";

/** Restore the invoking edit or its selected frame once the committed proof is
 * interactive. A deliberate new input takes priority over delayed focus. */
export function useBookCommitFocus(revision:number,ready:boolean,target:()=>HTMLElement|null|undefined){
  const pending=useRef<number|null>(null);
  const findTarget=useRef(target);
  findTarget.current=target;
  useEffect(()=>{
    const movedOn=()=>{pending.current=null;};
    window.addEventListener("pointerdown",movedOn,true);
    window.addEventListener("keydown",movedOn,true);
    return()=>{window.removeEventListener("pointerdown",movedOn,true);window.removeEventListener("keydown",movedOn,true);};
  },[]);
  useEffect(()=>{
    if(!ready||pending.current===null||revision<pending.current)return;
    let next=0;
    const frame=requestAnimationFrame(()=>{next=requestAnimationFrame(()=>{
      if(pending.current===null)return;
      const element=findTarget.current(),active=document.activeElement;
      pending.current=null;
      if(element?.isConnected&&!element.matches(":disabled")&&(active===document.body||active===document.documentElement||active===element))element.focus({preventScroll:true});
    });});
    return()=>{cancelAnimationFrame(frame);cancelAnimationFrame(next);};
  },[revision,ready]);
  return pending;
}

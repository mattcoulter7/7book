/** An explicit account destination can be carried through proof selection and edits. */
export function safeProofReturn(value:string|null):string|undefined {
  if(!value)return;
  try {
    const url=new URL(value,"https://7book.invalid");
    if(url.origin!=="https://7book.invalid"||!["/places","/photos","/reports"].includes(url.pathname))return;
    return url.pathname+url.search+url.hash;
  } catch { return; }
}
export function withProofReturn(path:string,returnPath?:string):string {
  if(!returnPath)return path;
  const url=new URL(path,"https://7book.invalid");
  url.searchParams.set("return",returnPath);
  return url.pathname+url.search+url.hash;
}

/** Show a committed Undo receipt below the sticky app header, keeping the
 * selected printed frame in view when the physical page fits. */
export function revealProofReceipt(notice:HTMLElement,frame?:HTMLElement|null){
  const receipt=notice.getBoundingClientRect();
  const selected=frame?.getBoundingClientRect();
  const header=document.querySelector(".horizontal-header")?.getBoundingClientRect().bottom??0;
  if(receipt.top>=header&&receipt.bottom<=innerHeight&&(!selected||selected.top>=header&&selected.bottom<=innerHeight))return;
  const bottomTarget=Math.max(0,(selected?.bottom??receipt.bottom)+scrollY-innerHeight+8);
  const receiptTarget=Math.max(0,receipt.top+scrollY-header-8);
  window.scrollTo({top:Math.min(bottomTarget,receiptTarget),behavior:"instant"});
}

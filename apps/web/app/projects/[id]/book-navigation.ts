/** An explicit account destination can be carried through proof selection and edits. */
export function safeProofReturn(value:string|null):string|undefined {
  if(!value)return;
  try {
    const url=new URL(value,"https://7book.invalid");
    if(url.origin!=="https://7book.invalid"||!["/places","/photos"].includes(url.pathname))return;
    return url.pathname+url.search+url.hash;
  } catch { return; }
}
export function withProofReturn(path:string,returnPath?:string):string {
  if(!returnPath)return path;
  const url=new URL(path,"https://7book.invalid");
  url.searchParams.set("return",returnPath);
  return url.pathname+url.search+url.hash;
}

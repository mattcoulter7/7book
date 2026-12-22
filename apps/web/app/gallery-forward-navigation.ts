type Destination="/places"|"/photos";
function key(owner:string,destination:Destination) { return `7book-gallery-forward:${owner}:${destination}`; }

function scopedPath(url:URL) {
  url.searchParams.sort();
  return url.pathname+url.search+url.hash;
}

/** Only an explicit forward transition should reset the viewing anchor. */
function remember(owner:string,href:string,destination:Destination) {
  try {
    const target=new URL(href,window.location.origin);
    const scoped=target.searchParams.has("place")||destination==="/photos"&&target.searchParams.has("batch");
    if(target.origin!==window.location.origin||target.pathname!==destination||!scoped)return;
    sessionStorage.setItem(key(owner,destination),scopedPath(target));
  } catch { /* The ordinary link works when session storage is unavailable. */ }
}

function consume(owner:string,destination:Destination) {
  try {
    const target=sessionStorage.getItem(key(owner,destination));
    sessionStorage.removeItem(key(owner,destination));
    return target!==null&&target===scopedPath(new URL(window.location.href));
  } catch { return false; }
}

export const rememberGalleryForward=(owner:string,href:string)=>remember(owner,href,"/photos");
export const consumeGalleryForward=(owner:string)=>consume(owner,"/photos");
export const rememberPlaceDetailForward=(owner:string,href:string)=>remember(owner,href,"/places");
export const consumePlaceDetailForward=(owner:string)=>consume(owner,"/places");

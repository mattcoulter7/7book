import { headers } from "next/headers";
import {randomUUID} from "node:crypto";
import { redirect,notFound } from "next/navigation";
import { account } from "@7book/domain/auth";
import { BookError,id } from "@7book/contracts";
import { requirePhotoUploadScope,photoInUpload } from "@7book/domain/upload-receipt";
import Link from "next/link";
import { inspectAsset, libraryImport, existingLibraryImport, readAccountGallery } from "@7book/domain/account-gallery";
import { readBookPhotos } from "@7book/domain/photos";
import { listProjects } from "@7book/domain/projects";
import { BookPhotos } from "../projects/[id]/BookPhotos";
import { PhotoGallery } from "../PhotoGallery";
import { getCreditBalance, hosted } from "@7book/domain/credits";
import { googleDriveConfig } from "@7book/domain/google-drive";
import { googlePickerEnabled } from "@7book/domain/google-picker";
import { readReceivedPhotos } from "@7book/domain/photo-access";
import { PhotoAccessTabs, ReceivedPhotos } from "../ReceivedPhotos";
import { galleryPageSize } from "@7book/contracts/photos";
import { readPlaceDirectory } from "@7book/domain/personal-places";
import {serviceReturn} from "../service-return";

export default async function Photos({ searchParams }: { searchParams: Promise<{ photo?: string; view?: string; day?: string; location?: string; book?: string; make?: string; intent?: string; add?: string; batch?:string; place?:string; return?:string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const query = await searchParams;
  const batch=query.batch?id.safeParse(query.batch).data:undefined;
  if(query.batch&&!batch)notFound();
  if(batch&&(query.view==="shared"||query.make==="1"||query.add==="1"||query.book||query.place))notFound();
  const placeId = query.place ? id.safeParse(query.place).data : undefined;
  if(query.place&&!placeId)notFound();
  if(placeId&&(query.view==="shared"||query.make==="1"||query.add==="1"||query.book||query.location))notFound();
  const placeRecord = placeId ? (await readPlaceDirectory(user.id)).find(item => item.id === placeId || item.aliasIds.includes(placeId)) : undefined;
  if (placeId && !placeRecord) notFound();
  const batchRecord=batch?await requirePhotoUploadScope(user.id,batch).catch(error=>{if(error instanceof BookError&&error.status===404)notFound();throw error;}):undefined;
  let returnPath=batch?"/reports?batch="+batch:"/reports";
  if(batch&&query.return){
    try{
      const target=new URL(query.return,"https://seven.invalid");
      if(target.origin==="https://seven.invalid"&&target.pathname==="/reports"&&target.searchParams.get("batch")===batch){
        const allowed=new URLSearchParams();
        for(const name of ["batch","period","from","through","uploads","downloads","imports"]){const value=target.searchParams.get(name);if(value!==null)allowed.set(name,value);}
        const parent=serviceReturn(target.searchParams.get("return")??undefined,"");
        if(parent==="/help"||parent.startsWith("/help?")||parent.startsWith("/help#"))allowed.set("return",parent);
        returnPath="/reports?"+allowed;
      }
    }catch{}
  }
  let placeReturn = placeRecord ? `/places?place=${placeRecord.id}` : "/places";
  if(placeRecord&&query.return){
    try {
      const target = new URL(query.return, "https://seven.invalid");
      const requestedPlace = target.searchParams.get("place");
      if(target.origin==="https://seven.invalid"&&target.pathname==="/places"&&requestedPlace&&
        (requestedPlace===placeRecord.id||placeRecord.aliasIds.includes(requestedPlace))){
        const allowed = new URLSearchParams({ place: placeRecord.id });
        for(const name of ["q","sort","saved"]){const value=target.searchParams.get(name);if(value!==null)allowed.set(name,value);}
        placeReturn = `/places?${allowed}` + (/^#place-day-(?:\d{4}-\d{2}-\d{2}|unknown)$/u.test(target.hash) ? target.hash : "");
      }
    } catch {}
  }
  if (query.view === "shared") return <section className="workspace-content account-gallery">
    <PhotoAccessTabs shared compact />
    <ReceivedPhotos initial={await readReceivedPhotos(user.id)} />
  </section>;
  const make=query.make==="1";
  const intent=make?id.safeParse(query.intent).data:undefined;
  if(make&&!intent)redirect("/photos?make=1&intent="+randomUUID()+"#add-photos");
  const deferLibrary = !make && query.add !== "1";
  const [upload, data, books, balance] = await Promise.all([
    batch||placeRecord?null:deferLibrary ? existingLibraryImport(user.id) : libraryImport(user.id), readAccountGallery(user.id, undefined, false, placeRecord?.assets, { limit: galleryPageSize,batch }), listProjects(user.id), hosted ? getCreditBalance(user.id) : null,
  ]);
  const transfers = upload ? await readBookPhotos(user.id, upload, undefined, "all", intent) : null;
  const requested = id.safeParse(query.photo);
  const photo = requested.success && (data.photos.some(({ id }) => id === requested.data)
    || batch && await photoInUpload(user.id,batch,requested.data)
    || !batch && (!placeRecord || placeRecord.assets.includes(requested.data)) && await inspectAsset(user.id, requested.data).catch(() => null)) ? requested.data : undefined;
  const date = query.day && /^\d{4}-\d{2}-\d{2}$/u.test(query.day) && Number.isFinite(Date.parse(query.day)) ? query.day : undefined;
  const location = id.safeParse(query.location);
  const book = books.find(({ id }) => id === query.book)?.id;
  const detail = !batch && location.success ? await inspectAsset(user.id, location.data, book).catch(() => null) : null;
  const map = detail ? { name: detail.metadata.label ?? undefined, point: detail.metadata.place ?? undefined,
    placeId: detail.metadata.googlePlaceId ?? undefined, context: book } : undefined;
  return <section className="workspace-content account-gallery">
    {!make&&!batch&&!placeRecord&&<PhotoAccessTabs shared={false} compact />}
    {!batch&&!placeRecord&&transfers&&upload&&<BookPhotos key={intent??upload} project={upload} initial={transfers} uploadOnly external={process.env.AI_PRIVACY_MODE === "external"}
      bookIntent={intent} credits={balance?.available} allowGoogle={googlePickerEnabled} drive={googleDriveConfig()} />}
    {!make&&<PhotoGallery key={`${date ?? ""}:${location.data ?? ""}:${book ?? ""}:${batch??""}:${placeRecord?.id??""}`} initial={data} initialPhoto={photo}
      initialDay={date} initialMap={map} accountScope={user.id} placeScope={placeRecord?.id} placePresentation={placeRecord?{title:placeRecord.nickname??placeRecord.name,returnPath:placeReturn}:undefined}
      batchScope={batchRecord?{id:batchRecord.id,title:batchRecord.title,returnPath}:undefined} receiptSurface={!batch&&!placeRecord} uploadTimezone={user.timezone} books={books.map(({ id, title }) => ({ id, title }))}
      headerAction={!batch&&!placeRecord&&<><Link className="quiet button" href="/place-details?return=%2Fphotos">Add place details</Link><Link className="button coral" href="/photos?add=1#add-photos">Add photos</Link></>}/>}
  </section>;
}

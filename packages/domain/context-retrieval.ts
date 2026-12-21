import { pool } from "@7book/db";
import { distanceKm } from "@7book/clustering";
import { matchingSign, normalizedVenue } from "@7book/clustering/place-resolution";
import { point, type Place, type RawMetadata } from "@7book/clustering/metadata";
import { calendarOccurrences } from "./context-calendar";
import { contextHash, type ContextObservation } from "./context-types";
import type { PlaceQuery, ProviderPlace } from "./place-providers";

type ContextRow = ContextObservation & { id: string; batch: string | null; source: string; revision: string };
type Capture = { asset: string; instant: string | null; local_time?: string | null; device: string | null; sign: string | null; raw: RawMetadata; latitude: number | null; longitude: number | null; capture_fingerprint?:string; alignment_revision?:string; mode?:string|null };
type Window = { owner: string; project: string | null; local_day: string | null };
const hour = 3_600_000;
const contains = (row: ContextObservation, at: number) => row.start != null && row.end != null && Date.parse(row.start) <= at && Date.parse(row.end) >= at;
const belongs = (row: ContextRow, asset: string, batches: Map<string, Set<string>>) => !row.batch || batches.get(asset)?.has(row.batch);
const atPoint = (a: Place | null, b: Place | null, metres: number) => Boolean(a && b && distanceKm(a, b) * 1000 <= metres);
const nameFits = (a: string | null, b: string | null) => Boolean(a && b && normalizedVenue(a).length >= 4 && normalizedVenue(b).includes(normalizedVenue(a)));
export function contextCameraDevice(capture:Pick<Capture,"device"|"raw">){
  const serial=capture.raw["ExifIFD:SerialNumber"];
  return capture.device??(typeof serial==="string"&&serial.trim()?serial:typeof serial==="number"&&Number.isSafeInteger(serial)?String(serial):null);
}

export function estimateTrackClockRange(matches:{at:number;start:number;end:number;point:Place}[]) {
  // Only spatially separate, independently geotagged anchors may constrain an
  // offset. A long visit does not provide an exact alignment point.
  const distinct=matches.filter((match,index)=>matches.slice(0,index).every((other)=>Math.abs(match.at-other.at)>=10*60_000&&distanceKm(match.point,other.point)>=.2));
  if(distinct.length<3)return null;
  const low=Math.max(-3*hour,...matches.map((m)=>m.start-m.at));
  const high=Math.min(3*hour,...matches.map((m)=>m.end-m.at));
  return low<=high&&high-low<=120_000&&(low>0||high<0)?{low,high}:null;
}

export async function loadContextWindow(window: Window, captures: Capture[]) {
  if (!window.local_day || !captures.length) return null;
  const from = Date.parse(window.local_day + "T00:00:00Z") - 24 * hour;
  const to = from + 72 * hour;
  const { rows } = await pool.query<{
    id: string; batch: string | null; source: string; revision: string; record_key: string; kind: ContextObservation["kind"];
    start_at: string | null; end_at: string | null; precision: ContextObservation["precision"]; latitude: number | null; longitude: number | null;
    radius: number | null; name: string | null; address: string | null; device: string | null; status: ContextObservation["status"]; origin_group: string; details: Record<string, unknown>;
  }>(`WITH sources AS MATERIALIZED (
      SELECT c.* FROM context_import c WHERE c.owner=$1 AND c.state='active' AND (c.scope='library' OR c.project=$2::uuid OR
        $2::uuid IS NOT NULL AND c.scope='batch' AND (EXISTS(SELECT 1 FROM project_source_batch b WHERE b.project=$2 AND b.batch=c.batch AND b.owner=$1)
          OR EXISTS(SELECT 1 FROM import_batch b WHERE b.id=c.batch AND b.project=$2 AND b.owner=$1)))
    ), timed AS MATERIALIZED (
      SELECT o.* FROM context_observation o JOIN sources s ON s.id=o.source WHERE o.owner=$1 AND
        ((o.start_at<=$4 AND coalesce(o.end_at,o.start_at)>=$3) OR o.kind='plan' AND (o.details->>'recurring'='true' OR o.start_at IS NULL)
          OR o.kind='reservation' AND o.status='cancelled' AND o.start_at IS NULL AND EXISTS(
            SELECT 1 FROM context_observation prior JOIN sources s2 ON s2.id=prior.source WHERE prior.origin_group=o.origin_group AND prior.owner=$1
              AND prior.start_at<=$4 AND coalesce(prior.end_at,prior.start_at)>=$3))
      ORDER BY o.start_at NULLS LAST,o.id LIMIT 2049
    ), hints AS (
      SELECT o.* FROM context_observation o JOIN sources s ON s.id=o.source WHERE o.owner=$1 AND o.kind IN ('saved','alias','site') AND (
        lower(o.name)=ANY($5::text[]) OR EXISTS(SELECT 1 FROM jsonb_to_recordset($6::jsonb) pin(latitude float8,longitude float8)
          WHERE o.latitude BETWEEN pin.latitude-.003 AND pin.latitude+.003 AND abs(o.longitude-pin.longitude)<.012)
        OR EXISTS(SELECT 1 FROM timed t WHERE t.kind IN ('stop','reservation','plan') AND
          (lower(t.name)=lower(o.name) OR t.latitude IS NOT NULL AND o.latitude BETWEEN t.latitude-.003 AND t.latitude+.003 AND abs(t.longitude-o.longitude)<.012)))
      ORDER BY o.id LIMIT 257
    )
    SELECT o.id,s.batch,s.id AS source,s.revision,o.record_key,o.kind,o.start_at::text,o.end_at::text,o.precision,o.latitude,o.longitude,o.radius,o.name,o.address,o.device,o.status,o.origin_group,o.details
    FROM (SELECT * FROM timed UNION ALL SELECT * FROM hints) o JOIN sources s ON s.id=o.source`,
  [window.owner, window.project, new Date(from), new Date(to), captures.flatMap((c) => c.sign ? [c.sign.toLowerCase()] : []),
    JSON.stringify(captures.flatMap((c)=>c.latitude!=null&&c.longitude!=null?[{latitude:c.latitude,longitude:c.longitude}]:[]))]);
  if (!rows.length) return null;
  const incomplete = rows.filter((r) => ["saved","alias","site"].includes(r.kind)).length > 256 || rows.length >= 2049;
  const observations: ContextRow[] = rows.map((r) => ({
    id: r.id, batch: r.batch, source: r.source, revision: r.revision, recordKey: r.record_key, kind: r.kind, start: r.start_at, end: r.end_at,
    precision: r.precision, point: point(r.latitude, r.longitude), radius: r.radius, name: r.name, address: r.address, device: r.device,
    status: r.status, origin: r.origin_group, details: r.details,
  }));
  const { rows: alignment } = await pool.query<Capture>(`SELECT a.id AS asset,e.instant::text,coalesce(f.device,nullif(m.raw->>'ExifIFD:SerialNumber','')) AS device,m.raw,f.latitude,f.longitude,f.fingerprint AS capture_fingerprint,
      concat_ws(':',CASE WHEN b.capture_override OR b.mode IN ('manual','clear') THEN b.revision END,CASE WHEN l.capture_override OR l.mode IN ('manual','clear') THEN l.revision END,m.raw->>'ExifIFD:SerialNumber') AS alignment_revision
    FROM photo_capture_fact f
    JOIN asset a ON a.id=f.asset AND a.owner=f.owner AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL AND a.state='ready'
    JOIN asset_metadata m ON m.asset=a.id
    LEFT JOIN photo_place_decision b ON b.asset=a.id AND b.project=$5
    LEFT JOIN photo_place_decision l ON l.asset=a.id AND l.project IS NULL
    CROSS JOIN LATERAL (SELECT CASE WHEN b.capture_override THEN b.capture_instant WHEN l.capture_override THEN l.capture_instant ELSE f.instant END AS instant,
      CASE WHEN b.mode IN ('manual','clear') THEN b.mode WHEN l.mode IN ('manual','clear') THEN l.mode ELSE 'inherit' END AS mode) e
    WHERE f.owner=$1 AND e.instant BETWEEN $2 AND $3 AND e.mode<>'clear' AND coalesce(f.device,nullif(m.raw->>'ExifIFD:SerialNumber',''))=ANY($4::text[])
      AND f.latitude IS NOT NULL AND f.longitude IS NOT NULL AND ($5::uuid IS NULL OR
        EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=$5 AND pa.asset=a.id AND pa.included))
    ORDER BY e.instant,a.id LIMIT 513`,[window.owner,new Date(from),new Date(to),[...new Set(captures.flatMap((c)=>contextCameraDevice(c)?[contextCameraDevice(c)!]:[]))],window.project]);
  const { rows: memberships } = await pool.query<{ asset: string; batch: string }>(
    "SELECT DISTINCT asset,batch FROM imported_photo_name WHERE asset=ANY($1::uuid[]) AND batch=ANY($2::uuid[])", [[...new Set([...captures,...alignment].map((c) => c.asset))], [...new Set(rows.flatMap((r) => r.batch ? [r.batch] : []))]]);
  const batches = new Map([...Map.groupBy(memberships, (r) => r.asset)].map(([asset, values]) => [asset, new Set(values.map((r) => r.batch))]));
  // Only original camera coordinates can establish that a track and camera
  // travelled together. Matching twice avoids accepting a single coincident pin.
  const anchors = [...new Map([...alignment,...captures].map((c)=>[c.asset,c])).values()].flatMap((capture) => {
    const pin = point(capture.raw["Composite:GPSLatitude"], capture.raw["Composite:GPSLongitude"]);
    const device=contextCameraDevice(capture);
    return capture.mode!=="clear" && device && capture.instant && pin ? [{ ...capture,device,pin,at:Date.parse(capture.instant) }] : [];
  });
  const stops = observations.filter((r) => r.kind === "stop" && r.status === "active" && r.device && r.point);
  const versions = [...new Map(rows.map((r) => [r.source, { id: r.source, revision: r.revision }])).values()];
  return { observations, batches, anchors, stops, versions, alignment:alignment.map(({asset,capture_fingerprint,alignment_revision})=>({asset,fingerprint:capture_fingerprint,revision:alignment_revision})),
    offsetCache:new Map<string,Map<string,{low:number;high:number}>>(),incomplete: incomplete || alignment.length > 512, from, to };
}

type ContextWindow = NonNullable<Awaited<ReturnType<typeof loadContextWindow>>>;
type Match = { venue: ProviderPlace; references: string[]; verified: boolean; origin: string };
type Lookup = (query: PlaceQuery) => Promise<ProviderPlace[]>;

export async function contextCandidates(context: ContextWindow, window: Window, capture: Capture, sign: string | null, lookup: Lookup): Promise<{matches:Match[];stops:string[]}> {
  capture={...capture,device:contextCameraDevice(capture)};
  const explicit=Boolean(capture.instant);
  const at=Date.parse(capture.instant??(capture.local_time?capture.local_time+"Z":""));
  if(!Number.isFinite(at))return {matches:[],stops:[]};
  // A local clock with no reliable offset provides a bounded range of possible
  // instants. It can discover candidates but cannot establish track presence.
  const inTime=(row:ContextObservation)=>explicit?contains(row,at):
    row.start!=null&&row.end!=null&&Date.parse(row.start)<=at+14*hour&&Date.parse(row.end)>=at-14*hour;
  const cameraPoint=point(capture.latitude,capture.longitude);
  const eligible = context.observations.filter((r) => belongs(r, capture.asset, context.batches));
  const stops=eligible.filter((r)=>r.kind==="stop"&&r.status==="active"&&r.point&&r.device);
  const offsetKey=JSON.stringify([capture.device,[...(context.batches.get(capture.asset)??[])].sort()]);
  let offsets=context.offsetCache.get(offsetKey);
  if(!offsets){
    offsets=new Map<string,{low:number;high:number}>();
    if(capture.device&&!context.incomplete){
      for(const [device,track] of Map.groupBy(stops,(r)=>r.device!).entries()){
        const matches=context.anchors.filter((a)=>a.device===capture.device).flatMap((a)=>{
          const possibilities=track.filter((s)=>belongs(s,a.asset,context.batches)&&atPoint(s.point,a.pin,Math.min(100,s.radius??75))&&
            s.start&&s.end&&Date.parse(s.start)<=a.at+3*hour&&Date.parse(s.end)>=a.at-3*hour);
          return possibilities.length===1?[{at:a.at,start:Date.parse(possibilities[0].start!),end:Date.parse(possibilities[0].end!),point:a.pin}]:[];
        });
        const range=estimateTrackClockRange(matches);
        if(range)offsets.set(device,range);
      }
    }
    context.offsetCache.set(offsetKey,offsets);
  }
  const nearby=stops.filter((r)=> {
    const offset=explicit?offsets.get(r.device!):undefined;
    return inTime(r)||Boolean(offset&&r.start&&r.end&&Date.parse(r.start)<=at+offset.high&&Date.parse(r.end)>=at+offset.low);
  });
  const stopKey = (stop: ContextRow) => JSON.stringify([stop.start,stop.end,stop.point]);
  const supporting = new Map<string,string[]>();
  const matched = nearby.filter((stop) => {
    if (!explicit || !contains(stop,at) || !capture.device || !stop.device) return false;
    const compatible = context.anchors.filter((a) => a.device === capture.device && belongs(stop,a.asset,context.batches));
    const track = context.stops.filter((s) => s.device === stop.device && belongs(s,capture.asset,context.batches));
    const agrees = compatible.filter((a) => track.some((s) => belongs(s, a.asset, context.batches) && contains(s, a.at) && atPoint(s.point, a.pin, Math.min(100, s.radius ?? 75))));
    if (!agrees.some((a) => agrees.some((b) => Math.abs(a.at - b.at) >= 10 * 60_000 && distanceKm(a.pin,b.pin) >= .2))) return false;
    if (compatible.some((a) => track.some((s) => belongs(s, a.asset, context.batches) && contains(s, a.at) && !atPoint(s.point, a.pin, 200)))) return false;
    if (eligible.some((r) => r.device === stop.device && r.kind === "movement" && contains(r, at))) return false;
    supporting.set(stop.id,[...agrees.map((a)=>a.asset),...track.filter((s)=>agrees.some((a)=>belongs(s,a.asset,context.batches)&&contains(s,a.at)&&atPoint(s.point,a.pin,Math.min(100,s.radius??75)))).map((s)=>"context:"+s.id)]);
    return true;
  });
  const results: Match[] = [];
  let calls = 0;
  const search = async (fields: Pick<PlaceQuery, "point" | "sign" | "address" | "radius">, refs: ContextRow[], verifiedStop?: ContextRow) => {
    if (calls++ >= 24) return;
    const venues = (await lookup({ owner: window.owner, project: window.project, context: true, ...fields,
      radius:fields.radius==null?undefined:Math.max(10,Math.min(200,fields.radius)) })).filter((v) => v.source !== "personal");
    const matching = venues.filter((v) => v.kind === "venue" && matchingSign(sign, v.label) &&
      (!verifiedStop || atPoint(verifiedStop.point, v.point, verifiedStop.radius ?? 75)));
    const unique = new Set(matching.map((v) => v.id)).size === 1 && !venues.some((v) => v.incomplete);
    const group=refs.some((r)=>r.kind==="plan"||r.kind==="reservation") ? "plan" : refs.some((r)=>r.kind==="stop") ? "stop:"+stopKey(refs.find((r)=>r.kind==="stop")!) : "hint";
    const references=[...refs.map((r)=>"context:"+r.id),...(verifiedStop?supporting.get(verifiedStop.id)??[]:[])];
    const usedSources=new Set(eligible.filter((r)=>references.includes("context:"+r.id)).map((r)=>r.source));
    for (const venue of venues) results.push({ venue, references: [...references,
      ...(verifiedStop ? context.versions.filter((source)=>usedSources.has(source.id)).map((source)=>"context-version:"+source.id+":"+source.revision) : [])],
      verified: Boolean(verifiedStop && unique && matching.includes(venue) && !context.incomplete), origin:"context-group:"+contextHash([group,venue.id]) });
  };
  // First discover the entire stop, then repeat using its area and the visible name.
  if (sign) await search({point:null,sign},[]);
  for (const group of [...Map.groupBy(nearby,stopKey).values()].slice(0,6)) {
    const stop=group[0];
    const verified = new Set(matched.map(stopKey)).size === 1 ? matched.find((s)=>stopKey(s)===stopKey(stop)) : undefined;
    await search({ point: stop.point, sign: null, radius: stop.radius ?? 75 }, group);
    if (sign) await search({ point: stop.point, sign, radius: stop.radius ?? 75 }, group, verified);
  }
  const occurrences = calendarOccurrences(eligible.filter((r) => r.kind === "plan" && r.details.event), context.from, context.to) as ContextRow[];
  const reservations = [...Map.groupBy(eligible.filter((r)=>r.kind==="reservation"),(r)=>r.origin).values()].map((versions)=>{
    versions.sort((a,b)=>String(b.details.modified??"").localeCompare(String(a.details.modified??""))||Number(b.status==="cancelled")-Number(a.status==="cancelled"));
    const latest=versions[0];
    const prior=versions.find((row)=>row.status==="active");
    return latest.status==="cancelled"&&prior?{...latest,start:latest.start??prior.start,end:latest.end??prior.end,
      name:latest.name??prior.name,address:latest.address??prior.address}:latest;
  });
  const cancelled = reservations.filter((r) => r.status === "cancelled");
  const plans = [...occurrences.filter((r) => inTime(r) || r.precision==="floating" && capture.local_time &&
    typeof r.details.wall==="string" && typeof r.details.wallEnd==="string" && capture.local_time>=r.details.wall && capture.local_time<=r.details.wallEnd),
    ...reservations.filter((r) => r.status === "active" && inTime(r))]
    .filter((r) => !cancelled.some((c) => c.start && r.start && Math.abs(Date.parse(c.start)-Date.parse(r.start))<=hour &&
      (nameFits(c.name, r.name) || nameFits(r.name,c.name) || nameFits(c.address, r.address) || nameFits(r.address,c.address))));
  // A plan's name and another compatible plan's address may be useful together,
  // but no number of plans establishes presence. Deduplicate joined requests.
  const seen = new Set<string>();
  for (const plan of plans.slice(0, 8)) {
    const names = [sign, plan.name].filter((v): v is string => Boolean(v));
    if(plan.name)await search({point:null,sign:plan.name},[plan]);
    for (const name of names) for (const address of plans.filter((r) => r.address).slice(0, 4)) {
      const key = JSON.stringify([name, address.address]);
      if (seen.has(key)) continue;
      seen.add(key);
      await search({ point: null, sign: name, address: address.address }, [plan, address]);
    }
    if (plan.point) await search({ point: plan.point, sign: sign ?? plan.name, radius: 100 }, [plan]);
  }
  for (const hint of eligible.filter((r) => ["saved", "site", "alias", "direction"].includes(r.kind) && r.status === "active" &&
    (r.kind !== "direction" || r.start && at >= Date.parse(r.start) && at - Date.parse(r.start) <= 2 * hour) &&
    (nameFits(sign, r.name) || atPoint(cameraPoint,r.point,200) || nearby.some((s) => atPoint(s.point, r.point, 200)))).slice(0, 8)) {
    if(hint.point)await search({point:hint.point,sign:null,radius:75},[hint]);
    if (hint.point || hint.address && (sign || hint.name)) await search({ point: hint.point, sign: sign ?? hint.name, address: hint.address, radius: 100 }, [hint]);
  }
  const matchedKeys=[...new Set(matched.map(stopKey))];
  return {matches:results,stops:!context.incomplete&&matchedKeys.length===1?matchedKeys.map(contextHash):[]};
}

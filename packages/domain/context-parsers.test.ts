import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyTakeoutEntry } from "@7book/contracts/takeout";
import type { ContextProduct } from "@7book/contracts/takeout";
import { parseContextFile } from "./context-parsers";
import { calendarOccurrences, parseCalendar } from "./context-calendar";
import { parseSidecar } from "./metadata";
import { normalizeMetadata } from "@7book/clustering/metadata";
import archiver from "archiver";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { scanPhotoArchive,InvalidPhotoArchive } from "./photo-archive";
import { estimateTrackClockRange,contextCameraDevice } from "./context-retrieval";
import { reliableCapture } from "./place-day";

async function parse(product: ContextProduct, name: string, text: string) {
  const dir = await mkdtemp(join(tmpdir(), "seven-context-"));
  try {
    const path = join(dir, name);
    await writeFile(path, text);
    return await parseContextFile(product, path, name, "fixture");
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test("Takeout paths isolate unrelated images and keep ordinary ZIP photos", () => {
  assert.deepEqual(classifyTakeoutEntry("Takeout/Google Photos/Album/a.jpg", true), { kind: "photo" });
  assert.deepEqual(classifyTakeoutEntry("Takeout/Google Photos/Album/a.jpg.json", true), { kind: "sidecar" });
  assert.deepEqual(classifyTakeoutEntry("Takeout/Mail/a.jpg", true), { kind: "unrelated" });
  assert.deepEqual(classifyTakeoutEntry("Takeout/My Activity/Search/MyActivity.json", true), { kind: "unrelated" });
  assert.deepEqual(classifyTakeoutEntry("Takeout/My Activity/Maps/MyActivity.json", true), { kind: "context", product: "maps-activity" });
  assert.deepEqual(classifyTakeoutEntry("Album/a.jpg", false), { kind: "photo" });
});

test("mixed ordinary ZIP retains loose photos alongside wrapped Takeout while excluding unrelated products", async () => {
  const dir = await mkdtemp(join(tmpdir(), "seven-mixed-archive-"));
  try {
    const path = join(dir, "mixed.zip");
    const zip = archiver("zip", { store: true });
    const done = pipeline(zip, createWriteStream(path));
    for (const name of ["known.jpg", "repeat.jpg", "Takeout/Google Photos/Europe: Rome/new.jpg", "Takeout/Mail/private.jpg", "Mail/private.jpg"]) {
      zip.append("synthetic photo bytes", { name });
    }
    await zip.finalize(); await done;
    const ordinary: string[] = [];
    const mixed = await scanPhotoArchive(path, async entry => { ordinary.push(entry.relative); await entry.digest(); }, AbortSignal.timeout(10_000), undefined, false, "December coastal photos.zip");
    assert.equal(mixed.photos, 3);
    assert.deepEqual(ordinary, ["known.jpg", "repeat.jpg", "Takeout/Google Photos/Europe: Rome/new.jpg"]);
    const wrapped: string[] = [];
    const exported = await scanPhotoArchive(path, async entry => { wrapped.push(entry.relative); await entry.digest(); }, AbortSignal.timeout(10_000), undefined, false, "takeout-archive.zip");
    assert.equal(exported.photos, 1);
    assert.deepEqual(wrapped, ["Takeout/Google Photos/Europe: Rome/new.jpg"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("camera, original Takeout and edited coordinates retain provenance without counting exact copies twice",()=>{
  const sidecar=parseSidecar("photo.jpg.json",JSON.stringify({title:"photo.jpg",geoDataExif:{latitude:-37.8,longitude:145},geoData:{latitude:-37.801,longitude:145.001}}));
  assert.ok("geoDataExif" in sidecar);
  const raw={"Composite:GPSLatitude":-37.8,"Composite:GPSLongitude":145,"7book:Sidecars":{fixture:sidecar}};
  const normalized=normalizeMetadata(raw);
  assert.deepEqual(normalized.places.map((p)=>p.provenance),["camera","takeout-location"]);
  assert.deepEqual(sidecar.geoDataExif,{latitude:-37.8,longitude:145});
  const withoutCamera=normalizeMetadata({"7book:Sidecars":{fixture:sidecar}});
  assert.deepEqual(withoutCamera.places.map((p)=>p.provenance),["takeout-exif","takeout-location"]);
  assert.deepEqual(reliableCapture(raw).point,{latitude:-37.8,longitude:145,source:"Camera GPS"});
  const aliasRaw={...raw,"ExifIFD:SerialNumber":"camera-alias"};
  assert.deepEqual(reliableCapture(aliasRaw),reliableCapture(raw));
  assert.equal(contextCameraDevice({device:null,raw:aliasRaw}),"camera-alias");
  const distant={...sidecar,geoData:{latitude:-38.9,longitude:146}};
  const conflictRaw={...raw,"7book:Sidecars":{fixture:distant}};
  assert.equal(normalizeMetadata(conflictRaw).places.length,2);
  assert.deepEqual(reliableCapture(conflictRaw),reliableCapture(raw));
});

test("shared two-pass archive classifier retains ordinary photos and bounds nested map archives",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"seven-archive-"));
  try{
    const path=join(dir,"root.zip");
    const zip=archiver("zip",{store:true});
    const done=pipeline(zip,createWriteStream(path));
    zip.append("photo bytes",{name:"Holiday/photo.jpg"});
    zip.append("BEGIN:VCALENDAR\r\nEND:VCALENDAR",{name:"Calendar/events.ics"});
    await zip.finalize();await done;
    const entries:string[]=[];
    const catalog=await scanPhotoArchive(path,async(entry)=>{entries.push(entry.relative);await entry.digest();},AbortSignal.timeout(10_000),undefined,true,"holiday.zip");
    assert.deepEqual(entries,["Holiday/photo.jpg","Calendar/events.ics"]);
    assert.equal(catalog.photos,1);
    const map=join(dir,"map.kmz");
    const inner=archiver("zip",{store:true});const written=pipeline(inner,createWriteStream(map));
    inner.append('<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>Market</name><Point><coordinates>145,-37.8</coordinates></Point></Placemark></kml>',{name:"doc.kml"});
    await inner.finalize();await written;
    assert.equal((await parseContextFile("mymaps",map,"map.kmz","fixture")).observations.length,1);
    const damaged=join(dir,"damaged.zip");
    const bytes=await import("node:fs/promises").then(({readFile})=>readFile(path));
    for(let index=bytes.indexOf("Holiday/");index>=0;index=bytes.indexOf("Holiday/",index+3))bytes.write("../",index);
    await writeFile(damaged,bytes);
    await assert.rejects(scanPhotoArchive(damaged,async()=>assert.fail("Unsafe archive must not extract"),AbortSignal.timeout(10_000)),InvalidPhotoArchive);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test("Timeline interval, historical sample, movement and settings-only stay distinct", async () => {
  const times = { startTime: "2025-02-01T01:00:00Z", endTime: "2025-02-01T02:00:00Z" };
  const result = await parse("timeline", "Timeline.json", JSON.stringify({ semanticSegments: [
    { ...times, deviceTag: "one", visit: { topCandidate: { placeLocation: { latLng: "-37.8,145" }, probability: 0.9 } } },
    { ...times, deviceTag: "two", activity: { start: "-37.8,145" } },
    { timestamp: times.startTime, latitudeE7: -378000000, longitudeE7: 1450000000 },
    { ...times, visit: { topCandidate: { placeLocation: "0,0" } } },
  ] }));
  assert.deepEqual(result.observations.map((row) => row.kind), ["stop", "movement", "sample"]);
  assert.notEqual(result.observations[0].device, result.observations[1].device);
  assert.equal(result.skipped, 1);
  const historical = await parse("timeline", "2025_FEBRUARY.json", JSON.stringify({ timelineObjects: [{ placeVisit: {
    duration: { startTimestamp: times.startTime, endTimestamp: times.endTime }, location: { latitudeE7: -378000000, longitudeE7: 1450000000, name: "Market" }
  } }] }));
  assert.equal(historical.observations[0].kind, "stop");
  const settings = await parse("timeline", "Timeline.json", '{"settings":{"enabled":true}}').catch(() => null);
  assert.equal(settings?.observations.length ?? 0, 0);
});

test("clock estimate requires three separate consistent camera alignments",()=>{
  const offset=3600000;
  const anchors=[0,1,2].map((i)=>({at:i*3600000,start:i*3600000+offset-15000,end:i*3600000+offset+15000,point:{latitude:-37.8-i*.01,longitude:145}}));
  assert.equal(estimateTrackClockRange(anchors.slice(0,2)),null);
  assert.deepEqual(estimateTrackClockRange(anchors),{low:offset-15000,high:offset+15000});
  assert.equal(estimateTrackClockRange([...anchors,{...anchors[2],start:anchors[2].start+600000,end:anchors[2].end+600000}]),null);
});

test("Calendar recurrence, exceptions and cancellations retain only minimal place and time fields", () => {
  const result = parseCalendar([
    "BEGIN:VCALENDAR","VERSION:2.0","BEGIN:VEVENT","UID:fixture-series","DTSTAMP:20250101T000000Z",
    "DTSTART:20250201T010000Z","DTEND:20250201T020000Z","RRULE:FREQ=DAILY;COUNT=4","LOCATION:Market",
    "SUMMARY:private appointment","DESCRIPTION:private note","ATTENDEE:mailto:private@example.com","END:VEVENT",
    "BEGIN:VEVENT","UID:fixture-series","RECURRENCE-ID:20250202T010000Z","SEQUENCE:1","DTSTART:20250202T030000Z","DTEND:20250202T040000Z","LOCATION:Other branch","END:VEVENT",
    "BEGIN:VEVENT","UID:fixture-series","RECURRENCE-ID:20250203T010000Z","STATUS:CANCELLED","SEQUENCE:1","END:VEVENT",
    "BEGIN:VEVENT","UID:all-day","DTSTART;VALUE=DATE:20250201","LOCATION:Market","END:VEVENT",
    "BEGIN:VEVENT","UID:floating","DTSTART:20250201T010000","DTEND:20250201T020000","LOCATION:Market","END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n"));
  assert.ok(!JSON.stringify(result).includes("private"));
  assert.ok(!JSON.stringify(result).includes("fixture-series"));
  const occurrences = calendarOccurrences(result.observations, Date.parse("2025-02-01"), Date.parse("2025-02-05"));
  assert.deepEqual(occurrences.filter((row) => row.start).map((row) => [row.start,row.name]), [
    ["2025-02-01T01:00:00.000Z","Market"],["2025-02-02T03:00:00.000Z","Other branch"],["2025-02-04T01:00:00.000Z","Market"],
  ]);
  assert.equal(occurrences.filter((row) => row.precision === "floating").length, 1);
  const boundary=parseCalendar(["BEGIN:VCALENDAR","VERSION:2.0","BEGIN:VEVENT","UID:dst","DTSTART;TZID=Australia/Sydney:20250406T023000",
    "DTEND;TZID=Australia/Sydney:20250406T024500","LOCATION:Market","END:VEVENT","END:VCALENDAR"].join("\r\n"));
  const ambiguous=calendarOccurrences(boundary.observations,Date.parse("2025-04-05"),Date.parse("2025-04-07"));
  assert.equal(ambiguous.length,1);
  assert.equal(ambiguous[0].precision,"floating");
  assert.equal(ambiguous[0].start,null);
});

test("Reservation, Saved, GeoJSON, alias, maps layer and opt-in activity parsers emit hints", async () => {
  const reservation = await parse("reservations", "Reservations.json", JSON.stringify([{ uniqueId: "book", merchantName: "Bakery", address: "4 Market St", startTime: "2025-02-01T01:00:00Z", canceled: true, price: "secret" }]));
  assert.equal(reservation.observations[0].status, "cancelled");
  assert.ok(!JSON.stringify(reservation).includes("secret"));
  const saved = await parse("saved", "Saved.csv", "item_title,item_content_url\nBakery,https://www.google.com/maps/place/Bakery/\n=evil,https://evil.example/\n");
  assert.equal(saved.observations.length, 1);
  const geo = await parse("places", "Places.geojson", JSON.stringify({ type: "FeatureCollection", features: [{ geometry: { type: "Point", coordinates: [145,-37.8] }, properties: { location: { name: "Bakery" } } }] }));
  assert.deepEqual(geo.observations[0].point, { latitude: -37.8, longitude: 145 });
  assert.equal((await parse("aliases", "Labels.json", '[{"name":"My bakery","latitude":-37.8,"longitude":145}]')).observations[0].kind, "alias");
  assert.equal((await parse("mymaps","map.kml", '<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>Market</name><Point><coordinates>145,-37.8</coordinates></Point></Placemark></kml>')).observations[0].kind, "saved");
  await assert.rejects(parse("mymaps","map.kml", '<!DOCTYPE kml SYSTEM "https://example.com/private"><kml/>'));
  const activity = await parse("maps-activity", "MyActivity.json", JSON.stringify([
    { header: "Maps", title: "Directions to Bakery", time: "2025-02-01T01:00:00Z" },
    { header: "Search", title: "Searched for private", time: "2025-02-01T01:00:00Z" },
  ]));
  assert.equal(activity.observations.length, 1);
  assert.equal(activity.observations[0].kind, "direction");
  const markup=await parse("maps-activity","MyActivity.html",'<div class="outer-cell">Maps<br>Directions to Bakery<br>Feb 1, 2025, 1:00:00 AM UTC<script>Directions to Private</script></div>');
  assert.equal(markup.observations[0].name,"Bakery");
  assert.ok(!JSON.stringify(markup).includes("Private"));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildVisitOptions, composeBook, pruneVisitLayouts, reachableLengths, type EditorialCandidate, type EditorialLayoutOption, type EditorialVisitMenu } from "./editorial";

test("length witnesses preserve a gap and the only completing prefix independently of ranking", () => {
  const menu = (left: number[], right: number[]) => ({ options: {
    left: left.map(pageCount => ({ pageCount })), right: right.map(pageCount => ({ pageCount })),
  } });
  const sections = { prefix: 0, cover: true, closing: false };
  const gap = reachableLengths([menu([1, 2], [1, 2]), menu([2], [1])], sections);
  assert.deepEqual(gap.inside, [2, 4]);
  assert.deepEqual(gap.exported, [3, 5]);
  assert.deepEqual(gap.nearest(3), [2, 4]);
  assert.deepEqual(gap.witness(4)?.map(option => option.pageCount), [2, 2]);
  const sole = reachableLengths([menu([1, 2], [1, 2]), menu([2], [])], { ...sections, prefix: 4 });
  assert.deepEqual(sole.inside, [8]);
  assert.deepEqual(sole.witness(8)?.map(option => option.pageCount), [2, 2]);
  assert.equal(sole.complete, true);
  assert.deepEqual(sole.nearest(0), []);
  assert.deepEqual(sole.nearest(1.5), []);
  assert.deepEqual(reachableLengths([], sections).inside, []);
  assert.equal(reachableLengths([menu([1], [1])], sections, { shouldStop: () => true }).complete, false);
});

test("reachable lengths agree with exhaustive side-aware small menus", () => {
  const menus = [[], [1], [2], [1, 2], [1, 3]];
  const options = (counts: number[]) => counts.map(pageCount => ({ pageCount }));
  for (const a of menus) for (const b of menus) for (const c of menus) for (const d of menus) {
    const visits = [{ options: { left: options(a), right: options(b) } }, { options: { left: options(c), right: options(d) } }];
    for (const prefix of [0, 1, 4]) {
      const expected = new Set<number>();
      const walk = (index: number, used: number) => {
        if (index === visits.length) { expected.add(used + 1); return; }
        for (const option of visits[index].options[used % 2 ? "right" : "left"]) walk(index + 1, used + option.pageCount);
      };
      walk(0, prefix);
      const reachable = reachableLengths(visits, { prefix, cover: false, closing: true });
      assert.deepEqual(reachable.inside, [...expected].sort((x, y) => x - y));
      for (const count of reachable.inside) assert.equal(reachable.witness(count)!.reduce((total, option) => total + option.pageCount, prefix + 1), count);
    }
  }
});

test("protected reviewed sets never silently add or remove a photo and partial pins survive alternatives", () => {
  const candidates: EditorialCandidate[] = [
    { id: "pin", quality: .8, stack: "pin" }, { id: "wide", quality: .9, type: "wide", stack: "wide" },
    { id: "detail", quality: .85, type: "detail", stack: "detail" }, { id: "excluded", excluded: true, quality: 1 },
  ];
  const current = [{ asset: "pin", pinned: true }, { asset: "wide", pinned: false }];
  const input = { id: "visit", current, hero: "pin", required: [current[0]], limit: 3, candidates, overrides: [] };
  const reviewed = buildVisitOptions({ ...input, reviewed: true, protectHero: true });
  assert.equal(reviewed.complete, true);
  assert.deepEqual(reviewed.variants.map(variant => variant.picks), [current]);
  const partial = buildVisitOptions({ ...input, protectHero: true });
  assert.ok(partial.variants.some(variant => variant.current));
  assert.ok(partial.variants.some(variant => variant.picks.length === 1));
  assert.ok(partial.variants.some(variant => variant.picks.length === 3));
  for (const variant of partial.variants) {
    assert.equal(variant.hero, "pin");
    assert.ok(variant.picks.some(pick => pick.asset === "pin" && pick.pinned));
    assert.ok(!variant.picks.some(pick => pick.asset === "excluded"));
  }
});

const photo = (id: string, type: string, quality = .85): EditorialCandidate => ({ id, type, quality, tags: [type] });
function visit(id: string, candidates: readonly EditorialCandidate[], pinned?: string): EditorialVisitMenu {
  const current = [{ asset: pinned ?? candidates[0].id, pinned: Boolean(pinned) }];
  const options = candidates.filter(candidate => !pinned || candidate.id === pinned).map(candidate => {
    const picks = [{ asset: candidate.id, pinned: Boolean(pinned) }];
    const option: EditorialLayoutOption = { id: candidate.id, picks, hero: candidate.id, current: candidate.id === current[0].asset,
      recipe: { version: 1, photos: [candidate.id], parts: [{ kind: "page", assets: [candidate.id] }] }, pageCount: 1,
      pages: [{ number: 1, side: "left", label: id, memory: id, background: "#fff", text: [], rectangles: [], frames: [
        { asset: candidate.id, x: 0, y: 0, w: 500, h: 400, width: 1000, height: 800, crop: { x: 0, y: 0, w: 1000, h: 800 }, ppi: 300, alt: "" },
      ] }], protected: Boolean(pinned) };
    return option;
  });
  return { id, current, candidates, complete: true, options: { left: options, right: options.map(option => ({ ...option, pages: option.pages.map(page => ({ ...page, side: "right" })) })) } };
}

test("the same middle visit changes with neighbouring and distant repetition, but never a pin", () => {
  const middle = visit("middle", [photo("portrait", "portrait"), photo("wide", "wide")]);
  const fixed = (id: string, type: string) => visit(id, [photo(id, type)], id);
  const sections = { prefix: 0, cover: true, closing: false };
  const around = (type: string) => composeBook({ visits: [fixed("before", type), middle, fixed("after", type)], sections, target: 3 }).custom!;
  assert.equal(around("portrait").choices[1].picks[0].asset, "wide");
  assert.equal(around("wide").choices[1].picks[0].asset, "portrait");
  assert.ok(around("portrait").choices[1].reasonCodes?.some(reason => reason.code === "different-neighbour" && reason.asset === "wide"));
  // Four unchanged physical leaves on either side of the middle exclude the
  // changed motifs from its two-neighbouring-spread window.
  const distant = (type: string) => composeBook({ visits: [fixed("one", type), fixed("two", type), fixed("three", type),
    ...Array.from({length: 4}, (_, i) => fixed(`near-before-${i}`, "detail")), middle,
    ...Array.from({length: 4}, (_, i) => fixed(`near-after-${i}`, "detail")), fixed("four", type), fixed("five", type), fixed("six", type)], sections, target: 15 }).custom!;
  assert.equal(distant("portrait").choices[7].picks[0].asset, "wide");
  assert.equal(distant("wide").choices[7].picks[0].asset, "portrait");
  assert.ok(distant("portrait").choices[7].reasonCodes?.some(reason => reason.code === "different-book-motif"));
  const pinned = visit("middle", middle.candidates, "portrait");
  assert.equal(composeBook({ visits: [fixed("before", "portrait"), pinned, fixed("after", "portrait")], sections }).recommended!.choices[1].picks[0].asset, "portrait");
});

test("presets preserve their count ordering, admit meaningful extra space, and collapse a singleton", () => {
  const candidates = [photo("wide", "wide"), photo("portrait", "portrait")];
  const base = visit("visit", candidates);
  const first = base.options.left[0];
  const second = base.options.left[1];
  const picks = [first.picks[0], second.picks[0]];
  const collage: EditorialLayoutOption = { ...first, id: "collage", picks, current: true, hero: "wide",
    recipe: { version: 1, photos: ["wide", "portrait"], parts: [{ kind: "page", assets: ["wide", "portrait"] }] },
    pages: [{ ...first.pages[0], frames: [first.pages[0].frames[0], second.pages[0].frames[0]].map((frame, index) => ({ ...frame, x: index * 250, w: 250 })) }] };
  const split: EditorialLayoutOption = { ...collage, id: "split", current: false, pageCount: 2,
    recipe: { version: 1, photos: ["wide", "portrait"], parts: [{ kind: "page", assets: ["wide"] }, { kind: "page", assets: ["portrait"] }] },
    pages: [first.pages[0], { ...second.pages[0], number: 2, side: "right" }] };
  const reverse = (option: EditorialLayoutOption) => ({ ...option, pages: option.pages.map(page => ({ ...page, side: page.side === "left" ? "right" as const : "left" as const })) });
  const menu: EditorialVisitMenu = { ...base, current: picks, options: { left: [collage, split], right: [reverse(collage), reverse(split)] } };
  const sections = { prefix: 0, cover: true, closing: false };
  const result = composeBook({ visits: [menu], sections, target: 2 });
  assert.equal(result.compact!.inside, 1);
  assert.equal(result.recommended!.inside, 1);
  assert.equal(result.detailed!.inside, 2);
  assert.equal(result.custom!.inside, 2);
  assert.equal(result.custom!.exported, 3);
  const sparse = composeBook({ visits: [visit("solo", [photo("only", "portrait")])], sections });
  assert.equal(sparse.compact!.inside, sparse.recommended!.inside);
  assert.equal(sparse.detailed!.inside, sparse.recommended!.inside);
  assert.deepEqual(composeBook({ visits: [menu], sections, target: 3 }).reachability.nearest(3), [2]);
  assert.equal(composeBook({ visits: [menu], sections, target: 3 }).status, "proved_out_of_range");
  assert.equal(composeBook({ visits: [{ ...menu, complete: false }], sections, target: 3 }).status, "options_found");
  assert.ok(composeBook({ visits: [menu], sections, target: 0 }).recommended);
});

test("a failed full witness cannot remove a reachable count if a distinct legal path survives", () => {
  const menu = visit("middle", [photo("portrait", "portrait"), photo("wide", "wide")]);
  const result = composeBook({ visits: [menu], sections: { prefix: 0, cover: false, closing: false }, target: 1,
    validate: choices => choices[0].picks[0].asset === "wide" });
  assert.equal(result.custom?.choices[0].picks[0].asset, "wide");
  assert.deepEqual(result.reachability.inside, [1]);
  assert.equal(result.reachability.complete, false);
  assert.equal(result.reachability.witness(1)?.[0].picks[0].asset, "wide");
});

test("creative pruning preserves every actual side/count and the valid current choice", () => {
  const menu = visit("middle", Array.from({ length: 10 }, (_, i) => photo(`asset-${i}`, i % 2 ? "portrait" : "wide")));
  const before = reachableLengths([menu], { prefix: 0, cover: true, closing: false });
  const pruned = pruneVisitLayouts(menu, 1);
  assert.ok(pruned.options.left.length < menu.options.left.length);
  assert.ok(pruned.options.left.some(option => option.current));
  assert.deepEqual(reachableLengths([pruned], { prefix: 0, cover: true, closing: false }).inside, before.inside);
  assert.equal(pruned.complete, true);
});

test("novelty does not sacrifice a material amount of photographic quality", () => {
  const middle = visit("middle", [photo("strong", "portrait", .95), photo("poor", "wide", .20)]);
  const fixed = (id: string) => visit(id, [photo(id, "portrait")], id);
  const plan = composeBook({ visits: [fixed("before"), middle, fixed("after")], sections: { prefix: 0, cover: false, closing: false }, target: 3 }).custom!;
  assert.equal(plan.choices[1].picks[0].asset, "strong");
});

test("thirty repetitive visits use comparable alternatives without dropping a repeat-only visit", context => {
  const visits = Array.from({ length: 30 }, (_, index) => visit(`visit-${index}`, [photo(`portrait-${index}`, "portrait"),
    ...(index === 12 ? [] : [photo(`wide-${index}`, "wide"), photo(`detail-${index}`, "detail")])], index === 8 ? `portrait-${index}` : undefined));
  const result = composeBook({ visits, sections: { prefix: 0, cover: false, closing: false }, target: 30 });
  const choices = result.custom!.choices;
  assert.equal(choices.length, 30);
  assert.equal(choices[12].picks[0].asset, "portrait-12");
  assert.equal(choices[8].picks[0].asset, "portrait-8");
  const repeat = choices.slice(1).filter((choice, index) => choice.picks[0].asset.split("-")[0] === choices[index].picks[0].asset.split("-")[0]).length;
  assert.ok(repeat <= 21, `Expected at least 25% fewer adjacent repeated leads than 29 local repeats, saw ${repeat}`);
  context.diagnostic(`Synthetic matched 30-page comparison: local 29 adjacent repeated leads; composed ${repeat}; all 30 visits retained.`);
  assert.deepEqual(composeBook({ visits, sections: { prefix: 0, cover: false, closing: false }, target: 30 }).custom, result.custom);
});

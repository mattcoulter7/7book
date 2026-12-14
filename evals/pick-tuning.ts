import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { z } from "zod";
import { id } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { reviewData } from "@7book/domain/memories";
import { curationInput, savedCuration } from "@7book/domain/curation-state";
import { suggest } from "@7book/selection";
import { defaultPickWeights, type PickWeights } from "@7book/selection/pick-weights";

const manifest = z.array(z.object({ memory: id, favorites: z.array(id).min(1) })).min(1);

async function run(file: string) {
  const fixtures = manifest.parse(JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/u, "")));
  const rows = await transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const data = [];
    for (const { memory, favorites } of fixtures) {
      const { rows: [record] } = await tx.query<{ title: string; pick_count: number }>("SELECT title,pick_count FROM memory WHERE id=$1", [memory]);
      if (!record) throw new Error("A memory in the manifest is unavailable.");
      const review = await reviewData(tx, memory, undefined, true);
      if (favorites.some((favorite) => !review.candidates.some((photo) => photo.id === favorite && !photo.excluded))) {
        throw new Error("Every favourite must belong to its memory and be eligible for picks.");
      }
      const { snapshot } = await curationInput(tx, memory);
      data.push({ ...record, ...review, favorites: new Set(favorites), scores: await savedCuration(tx, memory, snapshot) });
    }
    return data;
  });

  function print(weights: PickWeights) {
    let favoritesPicked = 0, favoritesTotal = 0;
    for (const row of rows) {
      const result = suggest(row.candidates, row.picks.filter((pick) => pick.pinned), row.overrides, row.scores, row.pick_count, weights);
      const picked = result.picks.map(({ asset }) => row.candidates.find((photo) => photo.id === asset)!);
      const favorites = picked.filter(({ id }) => row.favorites.has(id)).length;
      favoritesPicked += favorites;
      favoritesTotal += row.favorites.size;
      const people = new Set(picked.flatMap((photo) => photo.people ?? [])).size;
      const subjects = new Set(picked.flatMap((photo) => photo.tags ?? [])).size;
      const names = new Map(row.photos.map((photo) => [photo.id, photo.name]));
      console.log(`\n${row.title} · ${favorites}/${row.favorites.size} favourites · ${people} people · ${subjects} subjects${row.scores?.size ? "" : " · assessment only"}`);
      for (const pick of picked) console.log(`  ${row.favorites.has(pick.id) ? "★" : " "} ${names.get(pick.id)} · ${result.explanations[pick.id]}`);
    }
    console.log(`\nTotal ${favoritesPicked}/${favoritesTotal} favourites`);
  }

  console.log("Default weights");
  print(defaultPickWeights);
  if (!stdin.isTTY) return;
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    console.log("Enter percentages for relevance, diversity, shot types, capture times, comparison, appearance, people, and subjects.");
    console.log("The first four must total 100. The last three must total 100. Comparison is the percentage of relevance assigned to memory comparisons.");
    console.log("Defaults 73 15 6 6 85 60 20 20. Enter defaults to repeat the baseline or quit to exit.");
    for (;;) {
      const input = (await prompt.question("Weights > ")).trim();
      if (input === "quit" || !input) break;
      if (input === "defaults") { print(defaultPickWeights); continue; }
      const values = input.split(/\s+/u).map(Number);
      if (values.length !== 8 || values.some((value) => !Number.isFinite(value) || value < 0 || value > 100)
        || Math.abs(values.slice(0, 4).reduce((a, b) => a + b) - 100) > .0001
        || Math.abs(values.slice(5).reduce((a, b) => a + b) - 100) > .0001) {
        console.log("Enter eight percentages with the specified totals.");
        continue;
      }
      const [relevance, diversity, shotType, captureTime, comparison, visual, people, tags] = values.map((value) => value / 100);
      print({ relevance, diversity, shotType, captureTime, comparison, assessedPhoto: 1 - comparison, visual, people, tags });
    }
  } finally { prompt.close(); }
}

const file = process.argv[2];
if (!file) throw new Error("Provide a private JSON manifest of memory IDs and favourite photo IDs.");
run(file).catch((error) => { console.error(error instanceof Error ? error.message : "Could not run the comparison."); process.exitCode = 1; })
  .finally(() => pool.end());

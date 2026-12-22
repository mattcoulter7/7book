import { readFile, writeFile } from "node:fs/promises";
import { reachableLengths } from "@7book/selection/editorial";

type MenuCase = {
  id: string;
  cover: boolean;
  map: number;
  directory: number;
  closing: boolean;
  visits: { L: number[]; R: number[] }[];
  targets: Record<string, unknown>;
};

async function main() {
  const source = JSON.parse(await readFile("checks/length-cases.json", "utf8")) as { cases: MenuCase[] };
  const actual = Object.fromEntries(source.cases.map(({ id, cover, map, directory, closing, visits, targets }) => {
    const reachable = reachableLengths(visits.map(visit => ({ options: {
      left: visit.L.map(pageCount => ({ pageCount })), right: visit.R.map(pageCount => ({ pageCount })),
    } })), { prefix: map + directory, cover, closing });
    return [id, { inside: reachable.inside, exported: reachable.exported,
      targets: Object.fromEntries(Object.keys(targets).map(target => [target, reachable.nearest(Number(target))])) }];
  }));
  await writeFile(process.argv[2] ?? "actual-lengths.json", JSON.stringify(actual, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });

import assert from "node:assert/strict";
import { test } from "node:test";
import { openBookProposal, sealBookProposal } from "./book-proposal";

test("a settings proposal is read-only, bound to its digest, tamper-resistant and expires",()=>{
  const now=1_790_000_000_000,digest="a".repeat(64);
  const token=sealBookProposal(digest,now);
  assert.equal(openBookProposal(token,now),digest);
  assert.equal(openBookProposal(token,now+11*60_000),null);
  assert.equal(openBookProposal(token.replace(digest,"b".repeat(64)),now),null);
  assert.equal(openBookProposal(token.slice(0,-1)+(token.endsWith("a")?"b":"a"),now),null);
  assert.equal(openBookProposal(digest,now),null);
});

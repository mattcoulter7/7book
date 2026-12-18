import assert from "node:assert/strict";
import { pool } from "@7book/db";
import { authorizeDrive, finishDriveAuthorization, googleDriveConfig, readDriveAuthorization } from "@7book/domain/google-drive";
import { seed, origin } from "./wave31-fixture";
import { googleOAuthClient } from "@7book/domain/google-oauth";

async function main() {
  const { project } = await seed();
  const { rows: [book] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project]);
  const { owner } = book;
  process.env.GOOGLE_CALENDAR_CLIENT_ID = "12345-fixture.apps.googleusercontent.com";
  process.env.GOOGLE_CALENDAR_CLIENT_SECRET = "fixture-calendar-secret";
  process.env.GOOGLE_CALENDAR_ENCRYPTION_KEY = Buffer.alloc(32).toString("base64");
  process.env.GOOGLE_DRIVE_PICKER_KEY = "fixture-picker-browser-key";
  assert.ok(googleDriveConfig()?.redirect);
  process.env.GOOGLE_CLIENT_ID = "67890-shared.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET = "fixture-shared-secret";
  process.env.GOOGLE_MAPS_BROWSER_KEY = "fixture-shared-browser-key";
  process.env.GOOGLE_DRIVE_PROJECT_NUMBER = "12345";
  for (const service of ["DRIVE", "PICKER", "CALENDAR"] as const) {
    assert.deepEqual(googleOAuthClient(service), { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET });
  }
  assert.equal(googleDriveConfig()?.appId, "67890");
  assert.equal(googleDriveConfig()?.apiKey, "fixture-shared-browser-key");
  const url = new URL(await authorizeDrive(owner, project));
  const scope = "https://www.googleapis.com/auth/drive.file";
  const callback = origin + "/api/drive/google/callback";
  assert.equal(url.searchParams.get("redirect_uri"), callback);
  assert.equal(url.searchParams.get("client_id"), process.env.GOOGLE_CLIENT_ID);
  assert.equal(url.searchParams.get("scope"), scope);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  const state = url.searchParams.get("state")!;
  const original = globalThis.fetch;
  let exchanges = 0;
  try {
    globalThis.fetch = async (input, init) => {
      assert.equal(String(input), "https://oauth2.googleapis.com/token");
      exchanges++;
      const payload = new URLSearchParams(String(init?.body));
      assert.equal(payload.get("redirect_uri"), callback);
      assert.equal(payload.get("client_secret"), "fixture-shared-secret");
      assert.ok(payload.get("code_verifier"));
      return Response.json({ scope, access_token: "fixture-drive-token", expires_in: 3600 });
    };
    assert.equal(await finishDriveAuthorization(fixtureOtherOwner, state, "fixture-code"), null);
    const session = await finishDriveAuthorization(owner, state, "fixture-code");
    assert.ok(session);
    assert.equal(await finishDriveAuthorization(owner, state, "fixture-replayed"), null);
    assert.equal(exchanges, 1);
    assert.equal(await readDriveAuthorization(fixtureOtherOwner, project, session.id), null);
    assert.equal((await readDriveAuthorization(owner, project, session.id))?.token, "fixture-drive-token");
    assert.notEqual((await pool.query("SELECT token FROM google_drive_authorization WHERE id=$1", [session.id])).rows[0].token, "fixture-drive-token");
  } finally { globalThis.fetch = original; }
  console.log("Drive OAuth reused the shared web client, validated the redirect and one-time state, and encrypted the session.");
}
const fixtureOtherOwner = "00000000-0000-4000-8000-000000000000";
main().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });

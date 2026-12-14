import { createHash } from "node:crypto";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import * as oidc from "openid-client";
import { pool, transaction } from "@7book/db";
import { BookError } from "@7book/contracts";
import { hosted, recordAccountActivity } from "./credits";

export const origin = process.env.APP_ORIGIN ?? "http://7book.localhost:8080";
const issuer = process.env.AUTH_ISSUER ?? "http://auth.7book.localhost:8080/application/o/7book/";
const redirectUri = origin + "/api/auth/oidc/callback";
const secure = origin.startsWith("https:");
let discovery: Promise<oidc.Configuration> | undefined;

function configuration() {
  if (discovery) return discovery;
  const local = new URL(issuer);
  const insecure = local.protocol === "http:" && (local.hostname === "localhost" || local.hostname.endsWith(".localhost"));
  discovery = oidc.discovery(
    local,
    process.env.AUTH_CLIENT_ID ?? "7book",
    process.env.AUTH_CLIENT_SECRET,
    undefined,
    { execute: insecure ? [oidc.allowInsecureRequests, oidc.enableNonRepudiationChecks] : [oidc.enableNonRepudiationChecks] },
  ).catch((error) => { discovery = undefined; throw error; });
  return discovery;
}

const stateOptions = { httpOnly: true, secure, sameSite: "lax" as const, path: "/api/auth/oidc", maxAge: 300 };
const stateCookie = "7book_oidc";
const roles = {
  owner: process.env.AUTH_OWNER_GROUP ?? "7book-owners",
  member: process.env.AUTH_MEMBER_GROUP ?? "7book-members",
};

const authentik = {
  id: "7book-authentik",
  endpoints: {
    authentikStart: createAuthEndpoint("/oidc/start", { method: "GET" }, async (ctx) => {
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const verifier = oidc.randomPKCECodeVerifier();
      const parameters = {
        redirect_uri: redirectUri, scope: "openid email profile", state, nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
      };
      const authorization = oidc.buildAuthorizationUrl(await configuration(), parameters);
      await ctx.setSignedCookie(stateCookie, JSON.stringify({ state, nonce, verifier }), ctx.context.secret, stateOptions);
      throw ctx.redirect(authorization.href);
    }),
    authentikCallback: createAuthEndpoint("/oidc/callback", { method: "GET", requireRequest: true }, async (ctx) => {
      const signed = await ctx.getSignedCookie(stateCookie, ctx.context.secret);
      ctx.setCookie(stateCookie, "", { ...stateOptions, maxAge: 0 });
      if (!signed || !ctx.request) throw ctx.redirect(origin + "/?signin=expired");
      let identity;
      try {
        const state = JSON.parse(signed);
        const callback = new URL(redirectUri);
        callback.search = new URL(ctx.request.url).search;
        const result = await oidc.authorizationCodeGrant(await configuration(), callback, {
          pkceCodeVerifier: state.verifier, expectedState: state.state, expectedNonce: state.nonce, idTokenExpected: true,
        });
        identity = result.claims();
      } catch (error) {
        const code = error instanceof oidc.ClientError ? error.code : error instanceof Error ? error.name : "unknown";
        console.warn("7book OIDC callback failed", code);
        throw ctx.redirect(origin + "/?signin=invalid");
      }
      if (!identity || identity.iss !== issuer || !identity.sub) {
        console.warn("7book could not bind the verified OIDC identity to its configured issuer");
        throw ctx.redirect(origin + "/?signin=invalid");
      }
      const groups: unknown[] = Array.isArray(identity.groups) ? identity.groups : [];
      const isOwner = !hosted && groups.includes(roles.owner);
      const verifiedEmail = identity.email_verified === true && typeof identity.email === "string" &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(identity.email) && identity.email.length <= 254 ? identity.email : null;
      if (hosted ? !verifiedEmail : !isOwner && !groups.includes(roles.member)) throw ctx.redirect(origin + "/?signin=denied");
      const subject = identity.sub;
      const name = typeof identity.name === "string" ? identity.name.slice(0, 160) : "Bookmaker";
      const userId = await transaction(async (tx) => {
        await tx.query("SELECT pg_advisory_xact_lock(71862)");
        const { rows: [existing] } = await tx.query("SELECT id,enabled FROM app_profile WHERE issuer=$1 AND subject=$2", [issuer, subject]);
        if (existing) {
          if (!existing.enabled) return null;
          await tx.query("UPDATE app_profile SET verified_email=$2 WHERE id=$1 AND verified_email IS DISTINCT FROM $2", [existing.id, verifiedEmail]);
          return existing.id as string;
        }
        const { rowCount } = await tx.query("SELECT 1 FROM app_profile WHERE is_owner");
        if (!hosted && !rowCount && !isOwner) return null;
        const { rows: [profile] } = await tx.query(
          "INSERT INTO app_profile(issuer,subject,display_name,is_owner,verified_email) VALUES ($1,$2,$3,$4,$5) RETURNING id",
          [issuer, subject, name, !rowCount && isOwner, verifiedEmail],
        );
        const internalEmail = createHash("sha256").update(issuer).update("\0").update(subject).digest("hex") + "@identity.invalid";
        await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now())', [profile.id, name, internalEmail]);
        return profile.id as string;
      });
      if (!userId) throw ctx.redirect(origin + "/?signin=denied");
      const user = await ctx.context.internalAdapter.findUserById(userId);
      const session = await ctx.context.internalAdapter.createSession(userId);
      if (!user || !session) throw ctx.redirect(origin + "/?signin=invalid");
      if (hosted) await recordAccountActivity(userId);
      await setSessionCookie(ctx, { session, user });
      throw ctx.redirect(origin + "/");
    }),
  },
} satisfies BetterAuthPlugin;

export const auth = betterAuth({
  baseURL: origin,
  secret: process.env.BETTER_AUTH_SECRET ?? "build-only-secret-local-development-change-me",
  database: pool,
  trustedOrigins: [origin],
  plugins: [authentik],
  session: { expiresIn: 60 * 60 * 24 * 365, updateAge: 60 * 60 * 24, cookieCache: { enabled: false } },
  advanced: { useSecureCookies: secure },
});

export async function account(headers: Headers) {
  const result = await auth.api.getSession({ headers, query: { disableRefresh: true } });
  if (!result) return null;
  const { rows: [profile] } = await pool.query(
    `SELECT id,display_name,timezone,onboarded,is_owner,avatar_revision,
      (avatar_image IS NOT NULL OR EXISTS (SELECT 1 FROM asset WHERE id=avatar_asset AND deleted_at IS NULL)) AS has_avatar
      FROM app_profile WHERE id=$1 AND enabled
      AND (NOT $2::boolean OR verified_email IS NOT NULL)`, [result.user.id, hosted],
  );
  return profile as { id: string; display_name: string; timezone: string; onboarded: boolean; is_owner: boolean;
    avatar_revision: number; has_avatar: boolean } | undefined ?? null;
}

export async function requireAccount(headers: Headers) {
  const profile = await account(headers);
  if (!profile) throw new BookError("SIGN_IN_REQUIRED", "Sign in to continue.", 401);
  return profile;
}

export function requireOrigin(request: Request) {
  if (request.headers.get("origin") !== origin) throw new BookError("INVALID_ORIGIN", "Open 7book in its original tab.", 403);
}

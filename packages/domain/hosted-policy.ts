import { readFileSync } from "node:fs";
import { join } from "node:path";

export const policyNames = {
  terms: "Terms of Service", privacy: "Privacy policy", "billing-refunds": "Billing and refunds",
  "acceptable-use": "Acceptable use", retention: "Data retention", ai: "How 7book uses AI",
  subprocessors: "Service providers", cookies: "Cookies",
} as const;

export function approvedPolicy(name: keyof typeof policyNames) {
  const directory = process.env.HOSTED_POLICY_DIRECTORY;
  if (!directory || process.env.HOSTED_POLICIES_APPROVED !== "1") return null;
  try { return readFileSync(join(directory, name + ".txt"), "utf8").trim() || null; } catch { return null; }
}

export function readyToPublishPolicies() {
  return (Object.keys(policyNames) as (keyof typeof policyNames)[]).every((name) => Boolean(approvedPolicy(name)));
}

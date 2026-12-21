import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const runtimeDirectories = ["apps", "packages", "services", "scripts", "evals", ".github", "infra"];
const sourceFile = /\.(?:[cm]?[jt]sx?|py|ya?ml|sh|ps1|json|toml|ini|conf|css|html|sql)$/i;
const generatedDirectories = new Set([".next", ".local", "node_modules", "__pycache__", ".pytest_cache", "dist"]);
const forbidden = [
  {
    pattern: /\b(?:[A-Z][A-Z0-9_]*_)?V\d+_[A-Z][A-Z0-9_]*\b/g,
    description: "release-number-based configuration",
  },
  {
    pattern: /\b(?:SEVEN_|FEATURE_)V\d+\b/g,
    description: "release-number-based configuration",
  },
  {
    pattern: /\b(?:(?:is|use|select|get|has|choose)?v\d+(?:Ux(?:Enabled|Selected|Mode)?|Owner(?:Enabled|Enrolled)?|Pipeline(?:Enabled|Selected|Mode)?|FeatureEnabled|Experience(?:Enabled|Selected|Mode)?|Shell(?:Enabled|Selected|Mode)?|EditorEnabled)|newBookPipelineVersion|v\d+_enabled_owners|v\d+_(?:mode|enabled|disabled|new_books_disabled|automatic_disabled|context_grants_disabled|context_writes_disabled|calendar_file_only|ux|ux_mode|pipeline|experience))\b/gi,
    description: "historical product selector or enrolment",
  },
  {
    pattern: /(?:^|\/|\\)ux-version(?:\.test)?(?:\.[cm]?[jt]s)?(?=['"\s:]|$)/gm,
    description: "historical UX selector module",
  },
];

function violations(text) {
  return forbidden.flatMap(({ pattern, description }) =>
    [...text.matchAll(pattern)].map(match => ({
      description,
      token: match[0],
      line: text.slice(0, match.index).split("\n").length,
    })));
}

function isRuntimePath(path) {
  return path !== "scripts/check-latest-only.mjs" &&
    // This synthetic upgrade fixture deliberately constructs the obsolete keys in
    // a dedicated pre-migration database and verifies their retirement.
    path !== "evals/latest-only-settings-upgrade.ts" &&
    !path.startsWith("packages/db/migrations/") &&
    (path === ".env.example" || sourceFile.test(path));
}

function forbiddenPath(path) {
  return /(?:^|\/)ux-version(?:\.test)?\.[cm]?[jt]sx?$/.test(path);
}

function filesIn(directory) {
  const paths = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && !generatedDirectories.has(entry.name)) {
      paths.push(...filesIn(path));
    } else if (entry.isFile()) {
      paths.push(path);
    }
  }
  return paths;
}

function selfTest() {
  for (const example of [
    'process.env.SEVEN_V24_NEW_EDITOR === "1"',
    'process.env.SEVEN_V24',
    'const ux = useV25Experience()',
    'const selected = isV24UxEnabled(user)',
    "SELECT value FROM service_setting WHERE key='v24_mode'",
    'FEATURE_V25_ENABLED: 0',
    'evals use v23UxEnabled()',
    'import { v22UxEnabled } from "./ux-version"',
    "SELECT value FROM service_setting WHERE key='v2_enabled_owners'",
  ]) assert.ok(violations(example).length, example);

  for (const example of [
    'const release = "v2.4.0"',
    'process.env.ASSESSMENT_ROUTE_VERSION',
    'process.env.PLACE_PUBLIC_LOOKUP',
    'migration 097 and snapshot version 2',
    'const document = { format: "v2", revision: 2 }',
    'const sourceVersion = v2HistoricalFixture',
    'https://api.example.com/v2/photos',
  ]) assert.deepEqual(violations(example), [], example);

  assert.equal(isRuntimePath("packages/db/migrations/097_latest_only.sql"), false);
  assert.equal(isRuntimePath("evals/latest-only-settings-upgrade.ts"), false);
  assert.equal(isRuntimePath("apps/web/app/feature-v25.tsx"), true);
  assert.equal(forbiddenPath("packages/domain/ux-version.ts"), true);
  assert.equal(forbiddenPath("packages/book/document-version.ts"), false);
  console.log("Latest-only architecture guard self-test passed");
}

if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  const paths = runtimeDirectories.flatMap(dir => filesIn(join(root, dir)));
  paths.push(...readdirSync(root)
    .filter(name => name === ".env.example" || /^compose(?:\.[a-z-]+)?\.ya?ml$/.test(name))
    .map(name => join(root, name)));
  const failures = paths.flatMap(path => {
    const name = relative(root, path).replaceAll("\\", "/");
    if (!isRuntimePath(name)) return [];
    if (forbiddenPath(name)) return [`${name}: historical UX selector module`];
    return violations(readFileSync(path, "utf8")).map(
      issue => `${name}:${issue.line}: ${issue.description}: ${issue.token}`,
    );
  });
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Latest-only architecture guard passed");
  }
}

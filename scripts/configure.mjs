import { randomBytes, pbkdf2Sync } from "node:crypto";
import { openSync, writeFileSync, closeSync } from "node:fs";

const random = () => randomBytes(36).toString("hex");
const salt = randomBytes(12).toString("hex");
const recovery = random();
const rounds = 1_000_000;
const config = {
  APP_DB_PASSWORD: random(), AUTH_DB_PASSWORD: random(), AUTHENTIK_SECRET_KEY: random(),
  AUTH_CLIENT_SECRET: random(), BETTER_AUTH_SECRET: random(),
  LITELLM_KEY: "sk-" + random(),
  AUTHENTIK_BOOTSTRAP_TOKEN: random(),
  AUTHENTIK_BOOTSTRAP_PASSWORD_HASH: "pbkdf2_sha256$" + rounds + "$" + salt + "$" +
    pbkdf2Sync(recovery, salt, rounds, 32, "sha256").toString("base64"),
};
let file;
try {
  file = openSync(process.argv[2] ?? ".env", "wx", 0o600);
} catch (error) {
  if (error.code === "EEXIST") process.exit(0);
  throw error;
}
writeFileSync(file, Object.entries(config).map(([key, value]) => key + "='" + value + "'").join("\n") + "\n");
closeSync(file);
if (!process.env.SEVEN_QUIET_SETUP) console.log("Save this authentik recovery password for akadmin: " + recovery);

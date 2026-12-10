import { resolve } from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  outputFileTracingRoot: resolve(__dirname, "../.."),
  poweredByHeader: false,
  serverExternalPackages: ["pg", "@tus/server", "@tus/file-store"],
  experimental: { cpus: 2 },
};
export default config;

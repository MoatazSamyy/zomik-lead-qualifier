import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

// Tests that talk to real services: `npm run test:live`.
//   test/live/sheet-sync.live.ts   Google Sheets, against the copy in SHEET_ID_TEST
//   test/live/extraction.live.ts   the extraction model, on your Anthropic account
// They need your own credentials, so they read .env.local. (Next's loader,
// @next/env, skips .env.local when NODE_ENV is "test", which is what Vitest
// sets, so the file is loaded with Node directly.)
const envFile = path.resolve(import.meta.dirname, ".env.local");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const isSet = (name: string) => Boolean(process.env[name]?.trim());
// A line left empty in .env.local must not hide a sign-in from `ant auth login`.
for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) {
  if (!isSet(name)) delete process.env[name];
}

const sheetMissing = ["GOOGLE_SERVICE_ACCOUNT_JSON", "SHEET_ID_TEST"].filter((name) => !isSet(name));
if (sheetMissing.length > 0) {
  console.warn(
    `\nLive sheet tests will be skipped: ${sheetMissing.join(" and ")} not set in .env.local (see README, step 5).`,
  );
}

const anthropicReady =
  isSet("ANTHROPIC_API_KEY") ||
  isSet("ANTHROPIC_AUTH_TOKEN") ||
  existsSync(path.join(os.homedir(), ".config", "anthropic"));
if (!anthropicReady) {
  console.warn(
    "\nLive extraction tests will be skipped: no Anthropic access on this machine. Run `ant auth login`, or set ANTHROPIC_API_KEY in .env.local (see README, step 4).",
  );
}

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  test: {
    environment: "node",
    include: ["test/live/**/*.live.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});

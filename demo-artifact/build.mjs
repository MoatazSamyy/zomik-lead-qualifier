// Builds demo-artifact/core.js from the project's source, for the demo page.
// Run from the project root: npm run demo:build
//
// rolldown is not listed in package.json: it comes with vitest (through vite).
// If a future vitest drops it, add rolldown as a devDependency.
import path from "node:path";
import { rolldown } from "rolldown";

const here = import.meta.dirname;
const root = path.join(here, "..");
// Paths in the bundle's comments are written relative to here, so no machine path ends up in it.
process.chdir(root);

const bundle = await rolldown({
  input: path.join(here, "entry.mjs"),
  cwd: root,
  platform: "browser",
  resolve: {
    alias: {
      "@anthropic-ai/sdk/helpers/zod": path.join(root, "node_modules/@anthropic-ai/sdk/helpers/zod.mjs"),
      "@anthropic-ai/sdk": path.join(here, "sdk-stub.mjs"),
      "@": path.join(root, "src"),
    },
  },
});
const { output } = await bundle.write({ file: path.join(here, "core.js"), format: "esm", minify: false });
await bundle.close();
for (const chunk of output) console.log(`${chunk.fileName}: ${Math.round(chunk.code.length / 1024)} KB`);

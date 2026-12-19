// What the demo page uses from the project. Nothing is rewritten for the page:
// core.js is these modules, bundled as they are. Rebuild with `npm run demo:build`.
export { scoreExtraction, cheapestMatch } from "../src/scoring/score";
export { SCORING } from "../src/scoring/config";
export { readAmount, checkBudget } from "../src/conversation/amounts";
export { EXTRACTION } from "../src/conversation/config";
export { extractFromTranscript } from "../src/conversation/extract";
export { emptyExtraction, FALLBACK_FIELD_OPTIONS, JUNK_REASONS } from "../src/domain/qualification";
export { loadInventory } from "../src/kb/inventory";
export { QUALIFICATION_CASES } from "../test/cases/qualification-cases";

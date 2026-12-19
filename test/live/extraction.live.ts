import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createAnthropicClient } from "@/ai/client";
import { extractFromTranscript } from "@/conversation/extract";
import { emptyExtraction, type Extraction, FALLBACK_FIELD_OPTIONS } from "@/domain/qualification";
import { loadInventory } from "@/kb/inventory";
import { scoreExtraction } from "@/scoring/score";
import { QUALIFICATION_CASES } from "../cases/qualification-cases";

/**
 * The conversations in test/cases/qualification-cases.ts, read by the real
 * extraction model: `npm run test:live`.
 *
 * Each conversation is one request to MODEL_EXTRACT (claude-haiku-5-5 unless
 * .env.local says otherwise), billed to your Anthropic account: about 35
 * short requests in all. It needs Anthropic access on this machine: either
 * `ant auth login`, or ANTHROPIC_API_KEY in .env.local. Without it the whole
 * file is skipped, and vitest.live.config.mts says so.
 *
 * A failure here is a wrong reading by the model, or a prompt that needs
 * work. It prints the fields that differ, never the conversation.
 */

const apiKey = process.env.ANTHROPIC_API_KEY?.trim() || undefined;
const ready =
  apiKey !== undefined ||
  Boolean(process.env.ANTHROPIC_AUTH_TOKEN?.trim()) ||
  existsSync(path.join(os.homedir(), ".config", "anthropic"));
const model = process.env.MODEL_EXTRACT?.trim() || "claude-haiku-5-5";

const inventory = loadInventory();
const COMPARED = (Object.keys(emptyExtraction()) as (keyof Extraction)[]).filter(
  (field) => field !== "confidence", // the model's own view of its answer
);

describe.skipIf(!ready)(`extraction by ${model}`, () => {
  const client = ready ? createAnthropicClient({ apiKey }) : null;
  const tokens = { requests: 0, input: 0, output: 0 };

  afterAll(() => {
    console.info(
      `\n${tokens.requests} requests to ${model}: ${tokens.input} input tokens, ${tokens.output} output tokens.`,
    );
  });

  it.concurrent.each(QUALIFICATION_CASES.map((c) => [c.id, c] as const))("%s", async (_id, c) => {
    const result = await extractFromTranscript({
      client: client!,
      model,
      transcript: c.transcript,
      lead: c.lead,
      options: FALLBACK_FIELD_OPTIONS,
      inventory,
    });
    if (!result.ok) throw new Error(`${result.reason}: ${result.detail}`);
    if (result.usage) {
      tokens.requests += 1;
      tokens.input += result.usage.inputTokens;
      tokens.output += result.usage.outputTokens;
    }

    const right: Extraction = { ...emptyExtraction(), ...c.answer };
    const compared = COMPARED.filter((field) => !c.flexible?.includes(field));
    const pick = (from: Extraction) => Object.fromEntries(compared.map((field) => [field, from[field]]));
    expect(pick(result.extraction)).toEqual(pick(right));

    const { score, reasons } = scoreExtraction(
      result.extraction,
      { phoneValid: true, wentSilent: c.wentSilent ?? false },
      inventory,
    );
    expect(score, reasons.join(" | ")).toBe(c.score);
  });
});

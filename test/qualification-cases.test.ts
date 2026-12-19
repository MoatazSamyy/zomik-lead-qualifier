import { describe, expect, it } from "vitest";
import { checkBudget } from "@/conversation/amounts";
import { EXTRACTION } from "@/conversation/config";
import { buildConversation, type ModelAnswer, normalizeExtraction } from "@/conversation/extract";
import { emptyExtraction, type Extraction, FALLBACK_FIELD_OPTIONS, onList } from "@/domain/qualification";
import { loadInventory } from "@/kb/inventory";
import { scoreExtraction } from "@/scoring/score";
import { QUALIFICATION_CASES, type QualificationCase } from "./cases/qualification-cases";

/**
 * Checks the table of conversations against the code, with no model
 * involved: that each right answer scores as the table says, that the budget
 * reader agrees with every budget in it, and that a right answer comes
 * through the checks unchanged. test/live/extraction.live.ts then puts the
 * same conversations to the real model.
 */

const inventory = loadInventory();
const options = FALLBACK_FIELD_OPTIONS;
const cases = QUALIFICATION_CASES.map((c) => [c.id, c] as const);

const rightAnswer = (c: QualificationCase): Extraction => ({ ...emptyExtraction(), ...c.answer });
const buyerLines = (c: QualificationCase) =>
  c.transcript.filter((m) => m.from === "buyer").map((m) => m.text);
const budgetRange = (c: QualificationCase) =>
  c.answer.buyOrRent === "Rent" ? EXTRACTION.plausibleBudget.rent : EXTRACTION.plausibleBudget.buy;

describe("the table of conversations", () => {
  it("has at least 25, each with its own id", () => {
    expect(QUALIFICATION_CASES.length).toBeGreaterThanOrEqual(25);
    expect(new Set(QUALIFICATION_CASES.map((c) => c.id)).size).toBe(QUALIFICATION_CASES.length);
  });

  it("covers Arabic numerals, refusals and each kind of buyer in the brief", () => {
    const count = (tag: QualificationCase["tags"][number]) =>
      QUALIFICATION_CASES.filter((c) => c.tags.includes(tag)).length;
    expect(count("arabic-numerals")).toBeGreaterThanOrEqual(10);
    expect(count("refusal")).toBeGreaterThanOrEqual(5);
    expect(count("junk")).toBeGreaterThanOrEqual(3);
    for (const tag of ["english", "franco-arabic", "rent", "handoff", "security"] as const) {
      expect(count(tag), tag).toBeGreaterThanOrEqual(1);
    }
    const scores = new Set(QUALIFICATION_CASES.map((c) => c.score));
    expect([...scores].sort()).toEqual(["Cold", "Hot", "Junk", "Warm"]);
  });

  it("really has Arabic digits where it says so", () => {
    for (const c of QUALIFICATION_CASES.filter((x) => x.tags.includes("arabic-numerals"))) {
      expect(buyerLines(c).some((line) => /[٠-٩]/.test(line)), c.id).toBe(true);
    }
  });
});

describe.each(cases)("%s", (_id, c) => {
  const answer = rightAnswer(c);

  it("uses only values on the lists and projects in the knowledge base", () => {
    for (const field of ["buyOrRent", "area", "purpose", "unitType", "paymentMethod", "timeline"] as const) {
      if (answer[field] !== null) expect(onList(options[field], answer[field]), field).toBe(answer[field]);
    }
    if (answer.project !== null) {
      expect(inventory.projects_for_sale.map((p) => p.name)).toContain(answer.project);
    }
  });

  it(`scores ${c.score}`, () => {
    const result = scoreExtraction(answer, { phoneValid: true, wentSilent: c.wentSilent ?? false }, inventory);
    expect(result.score, result.reasons.join(" | ")).toBe(c.score);
  });

  it("comes through the checks unchanged", () => {
    const fromModel: ModelAnswer = { ...answer, budgetQuote: c.budgetQuote ?? null };
    expect(normalizeExtraction(fromModel, options, inventory)).toEqual({ extraction: answer, notes: [] });
  });

  it("keeps the buyer's messages inside the transcript", () => {
    const text = buildConversation(c.transcript, c.lead);
    expect(text.match(/<\/transcript>/g)).toHaveLength(1);
    expect(text.match(/^buyer: /gm) ?? []).toHaveLength(buyerLines(c).filter((l) => l.trim() !== "").length);
  });

  if (c.answer.budgetEgp != null) {
    const budget = c.answer.budgetEgp;

    it("quotes the budget from what the buyer wrote", () => {
      expect(c.budgetQuote).toBeDefined();
      expect(buyerLines(c).some((line) => line.includes(c.budgetQuote!))).toBe(true);
    });

    it("reads the same budget from those words, whatever figure the model gives", () => {
      const range = budgetRange(c);
      expect(checkBudget(budget, c.budgetQuote!, range)).toEqual({ value: budget, note: null });
      for (const slip of [budget * 10, budget / 10, budget * 1000, budget / 1000]) {
        expect(checkBudget(slip, c.budgetQuote!, range).value, `model gave ${slip}`).toBe(budget);
      }
    });
  } else {
    it("has no budget to quote", () => {
      expect(c.budgetQuote).toBeUndefined();
    });
  }
});

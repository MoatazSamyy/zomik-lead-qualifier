import { z } from "zod";
import projectsFile from "../../kb/projects.json";

/**
 * The inventory: kb/projects.json, checked once when it is first needed.
 *
 * The file is the brokerage's data and is never rewritten by the app. The
 * check exists so that a bad edit (a price typed as text, a missing area)
 * stops the app with a clear message instead of producing wrong scores or
 * wrong prices in a chat.
 */

const price = z.number().positive();

const saleUnitSchema = z.looseObject({
  type: z.string().min(1),
  size_sqm: z.tuple([z.number().positive(), z.number().positive()]),
  bedrooms: z.array(z.number()),
  starting_price: price,
  availability: z.string().min(1),
});

const paymentPlanSchema = z.looseObject({
  name: z.string().min(1),
  down_payment_pct: z.number().optional(),
  years: z.number().optional(),
  installments: z.string().optional(),
  cash_discount_pct: z.number().optional(),
});

const projectSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().min(1),
  area: z.string().min(1),
  developer: z.string(),
  location_notes: z.string(),
  delivery: z.string(),
  finishing: z.string(),
  amenities: z.array(z.string()),
  maintenance_deposit: z.string(),
  units: z.array(saleUnitSchema).min(1),
  payment_plans: z.array(paymentPlanSchema),
});

const rentalSchema = z.looseObject({
  id: z.string().min(1),
  area: z.string().min(1),
  type: z.string().min(1),
  size_sqm: z.number().positive(),
  bedrooms: z.number(),
  furnished: z.boolean(),
  monthly_rent: price,
  minimum_term_months: z.number(),
  availability: z.string().min(1),
});

const inventorySchema = z.looseObject({
  brokerage: z.looseObject({
    name: z.string().min(1),
    office_address: z.string(),
    office_hours: z.string(),
    viewing_days: z.string(),
    languages: z.array(z.string()),
  }),
  currency: z.literal("EGP"),
  prices_last_updated: z.string(),
  projects_for_sale: z.array(projectSchema).min(1),
  units_for_rent: z.array(rentalSchema),
});

export type Inventory = z.infer<typeof inventorySchema>;
export type Project = z.infer<typeof projectSchema>;
export type SaleUnit = z.infer<typeof saleUnitSchema>;
export type Rental = z.infer<typeof rentalSchema>;

/** kb/projects.json does not have the shape the app relies on. */
export class InventoryError extends Error {
  constructor(readonly problems: string[]) {
    super(
      `kb/projects.json cannot be used:\n${problems.map((p) => `- ${p}`).join("\n")}`,
    );
    this.name = "InventoryError";
  }
}

/** Checks inventory data. Throws InventoryError naming every problem. */
export function parseInventory(json: unknown): Inventory {
  const parsed = inventorySchema.safeParse(json);
  if (!parsed.success) {
    throw new InventoryError(
      parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "file"}: ${issue.message}`,
      ),
    );
  }
  return parsed.data;
}

let loaded: Inventory | undefined;

/** The inventory in kb/projects.json. Read and checked once. */
export function loadInventory(): Inventory {
  loaded ??= parseInventory(projectsFile);
  return loaded;
}

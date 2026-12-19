import type { SheetLists } from "@/ports/sheet-sync";
import { type CellValue, SheetLayoutError } from "./api";
import { LIST_HEADERS, LISTS_TAB } from "./layout";

const fold = (value: CellValue | undefined) =>
  String(value ?? "")
    .trim()
    .toLowerCase();

/**
 * Turns the Lists tab into dropdown lists. Each list is the column under its
 * header, wherever that column sits, so reordering the tab breaks nothing.
 */
export function parseLists(rows: CellValue[][]): SheetLists {
  const header = rows[0] ?? [];
  const missing: string[] = [];
  const lists = {} as SheetLists;

  for (const key of Object.keys(LIST_HEADERS) as (keyof SheetLists)[]) {
    const wanted = LIST_HEADERS[key];
    const column = header.findIndex((cell) => fold(cell) === fold(wanted));
    if (column === -1) {
      missing.push(wanted);
      continue;
    }
    const values: string[] = [];
    for (const row of rows.slice(1)) {
      const value = String(row[column] ?? "").trim();
      if (value !== "" && !values.includes(value)) values.push(value);
    }
    lists[key] = values;
  }

  if (missing.length > 0) {
    throw new SheetLayoutError(
      `The ${LISTS_TAB} tab has no column headed ${missing
        .map((name) => `"${name}"`)
        .join(", ")}.`,
    );
  }
  return lists;
}

/**
 * The list's own spelling of a value, matched without regard to case or
 * surrounding spaces. Undefined when the value is not on the list.
 */
export function canonical(list: string[], value: string): string | undefined {
  const wanted = fold(value);
  return list.find((entry) => fold(entry) === wanted);
}

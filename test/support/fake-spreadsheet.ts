import {
  type CellValue,
  type SheetGrid,
  type SheetsApi,
  SheetsApiError,
  type ValueRange,
} from "@/sheets/api";
import { LEAD_HEADERS } from "@/sheets/layout";

/**
 * An in-memory spreadsheet that behaves like Google Sheets where the sync
 * depends on it. Each behaviour below was checked against a real copy of the
 * team's sheet in December 2026:
 *
 * - reads leave out trailing empty rows and trailing empty cells;
 * - writes are all-or-nothing and fail past the last row of the grid;
 * - dropdown rules are NOT enforced on API writes;
 * - column M is an array formula in M2 that fills the column by itself, and
 *   shows #REF! as soon as any cell below it holds a value;
 * - a sort moves that formula along with the row it sits in, and the rows
 *   that end up above it show no band until the sort is undone;
 * - rows inserted inside the filter's range extend the filter; rows inserted
 *   at the very end do not.
 */

interface Tab {
  sheetId: number;
  rowCount: number;
  filterEndRow: number | null;
  /** cells[rowNumber - 1][columnIndex]; undefined is an empty cell. */
  cells: (CellValue | undefined)[][];
}

interface ParsedRange {
  tab: string;
  firstColumn: number;
  lastColumn: number;
  firstRow: number;
  /** Infinity for an open-ended range such as A2:A. */
  lastRow: number;
}

const BAND_COLUMN = 12; // M
const BUDGET_COLUMN = 11; // L
const BUY_OR_RENT_COLUMN = 6; // G
const ARRAY_FORMULA =
  '=ARRAYFORMULA(IF(L2:L="",,IF(G2:G="Rent",VLOOKUP(L2:L,Lists!$O$2:$P$4,2,TRUE),VLOOKUP(L2:L,Lists!$L$2:$M$6,2,TRUE))))';

const BUY_BANDS: [number, string][] = [
  [0, "Under 3M"],
  [3_000_000, "3M to 6M"],
  [6_000_000, "6M to 10M"],
  [10_000_000, "10M to 20M"],
  [20_000_000, "20M+"],
];
const RENT_BANDS: [number, string][] = [
  [0, "Rent under 30K"],
  [30_000, "Rent 30K to 60K"],
  [60_000, "Rent 60K+"],
];

export function columnIndex(letters: string): number {
  let index = 0;
  for (const letter of letters.toUpperCase()) {
    index = index * 26 + (letter.charCodeAt(0) - 64);
  }
  return index - 1;
}

export function parseRange(range: string): ParsedRange {
  const match =
    /^(?:'((?:[^']|'')+)'|([^'!]+))!([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$/.exec(
      range,
    );
  if (!match) throw new Error(`The fake cannot parse the range "${range}"`);
  const [, quoted, plain, c1, r1, c2, r2] = match;
  const firstRow = r1 ? Number(r1) : 1;
  return {
    tab: quoted?.replaceAll("''", "'") ?? plain ?? "",
    firstColumn: columnIndex(c1 ?? "A"),
    lastColumn: columnIndex(c2 ?? c1 ?? "A"),
    firstRow,
    lastRow: c2 === undefined ? firstRow : r2 ? Number(r2) : Infinity,
  };
}

const isEmpty = (value: CellValue | undefined) =>
  value === undefined || value === "";

export class FakeSpreadsheet implements SheetsApi {
  /** Every API call, in order. */
  readonly calls: { method: string; ranges: string[] }[] = [];
  /** Every value range written, in order. */
  readonly writes: ValueRange[] = [];

  private readonly tabs = new Map<string, Tab>();
  private failures: (Error | null)[] = [];
  private beforeWrite: (() => void) | undefined;

  addTab(
    name: string,
    options: { sheetId: number; rowCount: number; filterEndRow?: number | null },
  ): void {
    this.tabs.set(name, {
      sheetId: options.sheetId,
      rowCount: options.rowCount,
      filterEndRow: options.filterEndRow ?? null,
      cells: [],
    });
  }

  // ------------------------------------------------------------ SheetsApi

  async batchGet(ranges: string[]): Promise<CellValue[][][]> {
    this.record("batchGet", ranges);
    return ranges.map((range) => this.read(parseRange(range)));
  }

  async batchUpdate(data: ValueRange[]): Promise<void> {
    this.record(
      "batchUpdate",
      data.map((item) => item.range),
    );
    const hook = this.beforeWrite;
    this.beforeWrite = undefined;
    hook?.();

    // Check everything first: one bad range and nothing is applied.
    const parsed = data.map((item) => ({ ...item, at: parseRange(item.range) }));
    for (const { at, range, values } of parsed) {
      const tab = this.tab(at.tab);
      const width = at.lastColumn - at.firstColumn + 1;
      const height = at.lastRow - at.firstRow + 1;
      if (values.length > height || values.some((row) => row.length > width)) {
        throw new SheetsApiError(
          `Google Sheets answered 400: Requested writing within range [${range}], but tried writing outside it`,
          400,
          false,
        );
      }
      if (at.firstRow + values.length - 1 > tab.rowCount) {
        throw new SheetsApiError(
          `Google Sheets answered 400: Range (${range}) exceeds grid limits. Max rows: ${tab.rowCount}`,
          400,
          false,
        );
      }
    }
    for (const { at, range, values } of parsed) {
      const tab = this.tab(at.tab);
      values.forEach((row, rowOffset) => {
        row.forEach((value, columnOffset) => {
          if (value === null || value === undefined) return; // nulls are skipped
          this.store(
            tab,
            at.firstRow + rowOffset,
            at.firstColumn + columnOffset,
            value,
          );
        });
      });
      this.writes.push({ range, values: values.map((row) => [...row]) });
    }
  }

  async getGrid(name: string): Promise<SheetGrid> {
    this.record("getGrid", [name]);
    const tab = this.tab(name);
    return {
      sheetId: tab.sheetId,
      rowCount: tab.rowCount,
      filterEndRow: tab.filterEndRow,
    };
  }

  async insertRows(
    sheetId: number,
    startIndex: number,
    count: number,
    inheritFromBefore: boolean,
  ): Promise<void> {
    this.record("insertRows", [`${sheetId}:${startIndex}+${count}`]);
    const tab = [...this.tabs.values()].find((t) => t.sheetId === sheetId);
    if (!tab) throw new SheetsApiError("No such sheet", 400, false);
    if (startIndex > tab.rowCount || (inheritFromBefore && startIndex === 0)) {
      throw new SheetsApiError("Invalid insertDimension range", 400, false);
    }
    if (!inheritFromBefore && startIndex >= tab.rowCount) {
      throw new SheetsApiError("No row after to inherit from", 400, false);
    }
    while (tab.cells.length < startIndex) tab.cells.push([]);
    tab.cells.splice(startIndex, 0, ...Array.from({ length: count }, () => []));
    tab.rowCount += count;
    if (tab.filterEndRow !== null && startIndex < tab.filterEndRow) {
      tab.filterEndRow += count;
    }
  }

  // ------------------------------------------------------- test controls

  /** The next API calls fail with these errors, one each; null lets a call through. */
  failNext(...errors: (Error | null)[]): void {
    this.failures.push(...errors);
  }

  /** Runs once, after the next write is sent and before it is applied. */
  onNextWrite(action: () => void): void {
    this.beforeWrite = action;
  }

  callsTo(method: string): number {
    return this.calls.filter((call) => call.method === method).length;
  }

  /** True if any write so far covered this column of this tab. */
  wroteToColumn(tabName: string, letter: string): boolean {
    const column = columnIndex(letter);
    return this.writes.some(({ range }) => {
      const at = parseRange(range);
      return (
        at.tab === tabName &&
        at.firstColumn <= column &&
        column <= at.lastColumn
      );
    });
  }

  // ------------------------------------------- what a person would see or do

  /** A cell as stored: "" when empty. For column M see band(). */
  cell(tabName: string, a1: string): CellValue {
    const at = parseRange(`${tabName}!${a1}`);
    return this.tab(tabName).cells[at.firstRow - 1]?.[at.firstColumn] ?? "";
  }

  /** Types a value into a cell, as a person would ("" clears it). */
  setCell(tabName: string, a1: string, value: CellValue): void {
    const at = parseRange(`${tabName}!${a1}`);
    this.store(this.tab(tabName), at.firstRow, at.firstColumn, value);
  }

  /** Row 1 is the header; values start at column A. */
  setRow(tabName: string, rowNumber: number, values: CellValue[]): void {
    const tab = this.tab(tabName);
    values.forEach((value, column) =>
      this.store(tab, rowNumber, column, value),
    );
  }

  /** Columns A to U of a row, "" for empty cells, column M as stored. */
  row(tabName: string, rowNumber: number): CellValue[] {
    const cells = this.tab(tabName).cells[rowNumber - 1] ?? [];
    return LEAD_HEADERS.map((_, column) => cells[column] ?? "");
  }

  /**
   * The 20 cells the bot may write (A:L then N:U) of the first row carrying
   * this Lead ID, wherever that row is now. Null when no row has the ID.
   */
  lead(tabName: string, leadId: string): CellValue[] | null {
    const [rowNumber] = this.rowsWithId(tabName, leadId);
    if (rowNumber === undefined) return null;
    return this.row(tabName, rowNumber).filter((_, i) => i !== BAND_COLUMN);
  }

  /** Every Lead ID in column A, top to bottom, blanks left out. */
  ids(tabName: string): string[] {
    return this.tab(tabName)
      .cells.slice(1)
      .map((cells) => String(cells?.[0] ?? ""))
      .filter((id) => id !== "");
  }

  /** Number of the last row holding any value in columns A to U, M aside. */
  lastUsedRow(tabName: string): number {
    const { cells } = this.tab(tabName);
    for (let index = cells.length - 1; index >= 0; index--) {
      const used = (cells[index] ?? []).some(
        (value, column) => column !== BAND_COLUMN && !isEmpty(value),
      );
      if (used) return index + 1;
    }
    return 0;
  }

  /** Row numbers whose column A holds this Lead ID. */
  rowsWithId(tabName: string, leadId: string): number[] {
    const found: number[] = [];
    this.tab(tabName).cells.forEach((cells, index) => {
      if (cells?.[0] === leadId) found.push(index + 1);
    });
    return found;
  }

  /**
   * Sorts the data rows by a column, as the filter's "Sort A to Z" does:
   * whole rows move, the array formula in column M included, and empty rows
   * stay at the bottom.
   */
  sortBy(tabName: string, letter: string, descending = false): void {
    const tab = this.tab(tabName);
    const column = columnIndex(letter);
    const data = tab.cells
      .slice(1, this.lastUsedRow(tabName))
      .map((cells) => [...(cells ?? [])]);
    data.sort((a, b) => {
      const [x, y] = [a[column], b[column]];
      if (isEmpty(x) !== isEmpty(y)) return isEmpty(x) ? 1 : -1;
      const order = String(x ?? "").localeCompare(String(y ?? ""), "en", {
        numeric: true,
      });
      return descending ? -order : order;
    });
    tab.cells.splice(1, data.length, ...data);
  }

  /**
   * What column M shows on a row. The array formula fills the column from
   * its own row down with the budget band (or "" without a budget). A value
   * in any cell below it blocks the formula: its cell then shows #REF! and
   * the rest of the column shows only what was typed there. Rows above the
   * formula, which a sort can produce, show nothing.
   */
  band(tabName: string, rowNumber: number): string {
    const tab = this.tab(tabName);
    const cells = tab.cells[rowNumber - 1] ?? [];
    const stored = String(cells[BAND_COLUMN] ?? "");
    const formulaRow =
      tab.cells.findIndex((row) => row?.[BAND_COLUMN] === ARRAY_FORMULA) + 1;
    if (formulaRow === 0) return stored;
    if (rowNumber < formulaRow) return stored;
    const blocked = tab.cells.some(
      (row, index) => index >= formulaRow && !isEmpty(row?.[BAND_COLUMN]),
    );
    if (blocked) return rowNumber === formulaRow ? "#REF!" : stored;
    const budget = cells[BUDGET_COLUMN];
    if (typeof budget !== "number") return "";
    const bands = cells[BUY_OR_RENT_COLUMN] === "Rent" ? RENT_BANDS : BUY_BANDS;
    return bands.filter(([from]) => from <= budget).at(-1)?.[1] ?? "";
  }

  /** The formula text in a cell, or "" when the cell holds no formula. */
  formula(tabName: string, a1: string): string {
    const stored = this.cell(tabName, a1);
    return typeof stored === "string" && stored.startsWith("=") ? stored : "";
  }

  // --------------------------------------------------------------- inside

  private record(method: string, ranges: string[]): void {
    this.calls.push({ method, ranges });
    const failure = this.failures.shift();
    if (failure) throw failure;
  }

  private tab(name: string): Tab {
    const tab = this.tabs.get(name);
    if (!tab) {
      throw new SheetsApiError(
        `Google Sheets answered 400: Unable to parse range: ${name}`,
        400,
        false,
      );
    }
    return tab;
  }

  private store(
    tab: Tab,
    rowNumber: number,
    column: number,
    value: CellValue,
  ): void {
    while (tab.cells.length < rowNumber) tab.cells.push([]);
    const cells = (tab.cells[rowNumber - 1] ??= []);
    if (value === "") delete cells[column];
    else cells[column] = value;
  }

  private read(at: ParsedRange): CellValue[][] {
    const tab = this.tab(at.tab);
    const lastRow = Math.min(at.lastRow, tab.rowCount, tab.cells.length);
    const rows: CellValue[][] = [];
    for (let rowNumber = at.firstRow; rowNumber <= lastRow; rowNumber++) {
      const cells = tab.cells[rowNumber - 1] ?? [];
      const row: CellValue[] = [];
      for (let column = at.firstColumn; column <= at.lastColumn; column++) {
        // Reads return what a cell shows, so column M comes back computed.
        row.push(
          column === BAND_COLUMN
            ? this.band(at.tab, rowNumber)
            : (cells[column] ?? ""),
        );
      }
      while (row.length > 0 && row.at(-1) === "") row.pop();
      rows.push(row);
    }
    while (rows.length > 0 && rows.at(-1)?.length === 0) rows.pop();
    return rows;
  }
}

export const DEMO_ROWS: CellValue[][] = [
  // A, B (date serial), C, D, E, F, G, H, I, J, K, L, M, N, O, P, Q, R, S, T, U
  ["DEMO-001", 46345, "Amr Kamel", "0100 000 0001", "Facebook lead form", "Sahel chalets", "", "", "", "", "", "", "", "", "", "", "New"],
  ["DEMO-002", 46345, "Farida Adel", "0100 000 0002", "Instagram lead form", "Capital apartments", "", "", "", "", "", "", "", "", "", "Junk", "Lost"],
  ["DEMO-003", 46374, "Nour Farouk", "0100 000 0003", "Website form", "Website", "Buy", "New Cairo", "Live", "Townhouse", 210, 13_250_000, "", "Installments", "Just looking", "Cold", "Qualified"],
];

const LISTS_ROWS: CellValue[][] = [
  // The real tab's order, which differs from the build brief's.
  ["Area", "Source", "Buy / Rent", "Purpose", "Unit type", "Payment method", "Timeline", "Score", "Status", "Agent", "", "Buy band from (EGP)", "Buy budget band", "", "Rent band from (EGP per month)", "Rent budget band"],
  ["New Cairo", "Facebook lead form", "Buy", "Live", "Apartment", "Cash", "Within 1 month", "Hot", "New", "Ahmed", "", 0, "Under 3M", "", 0, "Rent under 30K"],
  ["Sheikh Zayed", "Instagram lead form", "Rent", "Invest", "Villa", "Installments", "1-3 months", "Warm", "Bot chatting", "Mai", "", 3_000_000, "3M to 6M", "", 30_000, "Rent 30K to 60K"],
  ["New Capital", "Website form", "", "", "Townhouse", "", "3-6 months", "Cold", "Qualified", "Karim", "", 6_000_000, "6M to 10M", "", 60_000, "Rent 60K+"],
  ["North Coast", "", "", "", "Twin house", "", "6+ months", "Junk", "Assigned", "Mohamed", "", 10_000_000, "10M to 20M"],
  ["", "", "", "", "Chalet", "", "Just looking", "", "Called", "Salma", "", 20_000_000, "20M+"],
  ["", "", "", "", "Studio", "", "", "", "Viewing"],
  ["", "", "", "", "Commercial", "", "", "", "Deal"],
  ["", "", "", "", "", "", "", "", "Lost"],
];

/**
 * A spreadsheet laid out like the team's: Leads with its header, three demo
 * rows, the array formula in M2 and a filter over the whole table; and Lists.
 */
export function teamSheet(
  options: { rowCount?: number; filterEndRow?: number | null } = {},
): FakeSpreadsheet {
  const rowCount = options.rowCount ?? 1000;
  const filterEndRow =
    options.filterEndRow === undefined ? rowCount : options.filterEndRow;
  const sheet = new FakeSpreadsheet();
  sheet.addTab("Leads", { sheetId: 0, rowCount, filterEndRow });
  sheet.addTab("Lists", { sheetId: 101, rowCount: 1000 });
  sheet.setRow("Leads", 1, [...LEAD_HEADERS]);
  DEMO_ROWS.forEach((row, index) => sheet.setRow("Leads", index + 2, row));
  sheet.setCell("Leads", "M2", ARRAY_FORMULA);
  LISTS_ROWS.forEach((row, index) => sheet.setRow("Lists", index + 1, row));
  return sheet;
}

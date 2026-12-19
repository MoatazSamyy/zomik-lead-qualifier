/**
 * The few Google Sheets calls the sync needs, as an interface.
 * GoogleSheetsApi talks to Google; tests use an in-memory spreadsheet.
 */

export type CellValue = string | number | boolean;

export interface ValueRange {
  /** A1 notation, e.g. Leads!A5:L5 */
  range: string;
  /** One inner array per row. */
  values: CellValue[][];
}

export interface SheetGrid {
  sheetId: number;
  /** How many rows the tab has, used or not. */
  rowCount: number;
  /** Last row (1-based) covered by the tab's filter, or null when it has none. */
  filterEndRow: number | null;
}

export interface SheetsApi {
  /**
   * Reads several ranges in one request. Values come back unformatted: real
   * numbers, dates as serial numbers. Trailing empty rows and trailing empty
   * cells are left out, as Google leaves them out.
   */
  batchGet(ranges: string[]): Promise<CellValue[][][]>;

  /**
   * Writes several ranges in one request, all or nothing. Values are stored
   * exactly as given (RAW): text stays text, nothing is parsed as a formula.
   */
  batchUpdate(data: ValueRange[]): Promise<void>;

  /** Size and filter of one tab. Throws if the tab does not exist. */
  getGrid(tab: string): Promise<SheetGrid>;

  /**
   * Inserts empty rows before the row at startIndex (0-based). The new rows
   * take their formatting and dropdowns from the row above
   * (inheritFromBefore) or the row below.
   */
  insertRows(
    sheetId: number,
    startIndex: number,
    count: number,
    inheritFromBefore: boolean,
  ): Promise<void>;
}

/** A request Google refused or that never got through. */
export class SheetsApiError extends Error {
  constructor(
    message: string,
    /** HTTP status, or 0 when there was no response. */
    readonly status: number,
    /** True for rate limits, server errors and network failures. */
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "SheetsApiError";
  }
}

/** The sheet no longer looks the way the sync expects. A person has to fix it. */
export class SheetLayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SheetLayoutError";
  }
}

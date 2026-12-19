import type {
  SheetLeadRow,
  SheetLists,
  SheetSync,
  SheetWriteResult,
} from "@/ports/sheet-sync";
import {
  type CellValue,
  SheetLayoutError,
  type SheetsApi,
  type ValueRange,
} from "./api";
import {
  a1,
  isHumanOwnedStatus,
  isUntouchableId,
  L,
  LEAD_HEADERS,
  LEADS_TAB,
  LEFT,
  LISTS_TAB,
  R,
  RIGHT,
} from "./layout";
import { parseLists } from "./lists";
import { phoneKey, prepareRow, type PreparedRow } from "./row";

export interface SheetSyncOptions {
  leadsTab?: string;
  listsTab?: string;
  /** How long loadLists() trusts its last read. Default 5 minutes. */
  listsTtlMs?: number;
  /** How long readStatuses() trusts its last read. Default 15 seconds. */
  statusTtlMs?: number;
  /** Spare rows added each time the Leads tab fills up. Default 200. */
  growBy?: number;
  now?: () => number;
}

/** One data row of the Leads tab as last read: the two blocks the bot may write. */
interface SheetRow {
  rowNumber: number;
  left: CellValue[];
  right: CellValue[];
}

interface Snapshot {
  rows: SheetRow[];
  /** Last row holding anything in A:L or N:U. 1 when only the header exists. */
  lastUsedRow: number;
  byId: Map<string, SheetRow[]>;
}

interface Update {
  key: string;
  lead: PreparedRow;
  rowNumber: number;
  /** Rows that carried this Lead ID before the write. */
  copies: number;
}

interface Create {
  key: string;
  lead: PreparedRow;
}

/** A "repeat inquiry" line for the Notes cell of the row that owns a phone. */
interface Note {
  ownerId: string;
  text: string;
  /** The repeat leads this note speaks for. */
  keys: string[];
}

const columnAt = (first: string, offset: number) =>
  String.fromCharCode(first.charCodeAt(0) + offset);
const ID_COLUMN = columnAt(LEFT.first, L.leadId);
const STATUS_COLUMN = columnAt(RIGHT.first, R.status);
const NOTES_COLUMN = columnAt(RIGHT.first, R.notes);

const fold = (value: CellValue | undefined) =>
  String(value ?? "")
    .trim()
    .toLowerCase();

const isBlank = (cell: CellValue) =>
  typeof cell === "string" && cell.trim() === "";

function pad(cells: CellValue[] | undefined, width: number): CellValue[] {
  const padded = new Array<CellValue>(width).fill("");
  (cells ?? []).slice(0, width).forEach((cell, index) => {
    padded[index] = cell ?? "";
  });
  return padded;
}

const sameCells = (a: CellValue[], b: CellValue[]) =>
  a.every((value, index) => value === b[index]);

const idOf = (row: SheetRow) => String(row.left[L.leadId]).trim();

function checkHeaders(
  tab: string,
  leftHeader: CellValue[] | undefined,
  rightHeader: CellValue[] | undefined,
): void {
  const actual = [
    ...pad(leftHeader, LEFT.width),
    "", // column M is never read
    ...pad(rightHeader, RIGHT.width),
  ];
  LEAD_HEADERS.forEach((expected, index) => {
    if (index === LEFT.width) return;
    if (fold(actual[index]) !== fold(expected)) {
      const letter = String.fromCharCode(65 + index);
      throw new SheetLayoutError(
        `Column ${letter} of the ${tab} tab should be headed "${expected}" but is "${String(actual[index])}". ` +
          "The sync has stopped so that nothing is written into the wrong column.",
      );
    }
  });
}

function buildSnapshot(
  leftRows: CellValue[][],
  rightRows: CellValue[][],
): Snapshot {
  const rows: SheetRow[] = [];
  const byId = new Map<string, SheetRow[]>();
  let lastUsedRow = 1;

  const count = Math.max(leftRows.length, rightRows.length);
  for (let index = 1; index < count; index++) {
    const row: SheetRow = {
      rowNumber: index + 1,
      left: pad(leftRows[index], LEFT.width),
      right: pad(rightRows[index], RIGHT.width),
    };
    rows.push(row);
    if (![...row.left, ...row.right].every(isBlank)) {
      lastUsedRow = row.rowNumber;
    }
    const id = idOf(row);
    if (id !== "") byId.set(id, [...(byId.get(id) ?? []), row]);
  }
  return { rows, lastUsedRow, byId };
}

/** The row that holds a phone number, as it will stand after this pass's updates. */
interface PhoneOwner {
  rowNumber: number;
  id: string;
  status: string;
  notes: string;
}

/**
 * The first row holding each phone number. Demo rows are left out. A row
 * that this pass is about to rewrite counts with its new contents.
 */
function indexPhones(
  snapshot: Snapshot,
  updates: Update[],
): Map<string, PhoneOwner> {
  const rewritten = new Map(updates.map((u) => [u.rowNumber, u.lead]));
  const owners = new Map<string, PhoneOwner>();
  for (const row of snapshot.rows) {
    const id = idOf(row);
    if (isUntouchableId(id)) continue;
    const next = rewritten.get(row.rowNumber);
    const right = next?.right ?? row.right;
    const key = next ? next.phoneKey : phoneKey(id, row.left[L.phone]);
    if (key !== null && !owners.has(key)) {
      owners.set(key, {
        rowNumber: row.rowNumber,
        id,
        status: String(right[R.status]),
        notes: String(right[R.notes]),
      });
    }
  }
  return owners;
}

/**
 * Keeps the team's Google Sheet in step with the database.
 *
 * Every pass reads the sheet first and finds each lead's row by its Lead ID,
 * because people sort and filter the sheet and row numbers do not hold still.
 * Writes go to A:L and N:U only; column M belongs to the array formula in M2.
 */
export class GoogleSheetSync implements SheetSync {
  private readonly leadsTab: string;
  private readonly listsTab: string;
  private readonly listsTtlMs: number;
  private readonly statusTtlMs: number;
  private readonly growBy: number;
  private readonly now: () => number;

  private lists: { value: SheetLists; readAt: number } | undefined;
  private statuses: { value: Map<string, string>; readAt: number } | undefined;
  /** Passes run one at a time so two never pick the same empty row. */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly api: SheetsApi,
    options: SheetSyncOptions = {},
  ) {
    this.leadsTab = options.leadsTab ?? LEADS_TAB;
    this.listsTab = options.listsTab ?? LISTS_TAB;
    this.listsTtlMs = options.listsTtlMs ?? 5 * 60_000;
    this.statusTtlMs = options.statusTtlMs ?? 15_000;
    this.growBy = options.growBy ?? 200;
    this.now = options.now ?? Date.now;
  }

  async loadLists(): Promise<SheetLists> {
    if (this.lists && this.now() - this.lists.readAt < this.listsTtlMs) {
      return this.lists.value;
    }
    const [rows] = await this.api.batchGet([a1(this.listsTab, "A1:Z")]);
    return this.remember(parseLists(rows ?? []));
  }

  upsertLeads(rows: SheetLeadRow[]): Promise<Map<string, SheetWriteResult>> {
    const run = this.tail.then(() => this.pass(rows));
    this.tail = run.catch(() => undefined);
    return run;
  }

  async upsertLead(row: SheetLeadRow): Promise<SheetWriteResult> {
    const results = await this.upsertLeads([row]);
    const [result] = results.values();
    if (!result) throw new Error("The sheet pass returned no result");
    return result;
  }

  async readStatuses(leadIds: string[]): Promise<Map<string, string | null>> {
    const wanted = [...new Set(leadIds.map((id) => id.trim()))];
    if (wanted.length === 0) return new Map();

    if (!this.statuses || this.now() - this.statuses.readAt >= this.statusTtlMs) {
      const [ids, cells] = await this.api.batchGet([
        a1(this.leadsTab, `${ID_COLUMN}2:${ID_COLUMN}`),
        a1(this.leadsTab, `${STATUS_COLUMN}2:${STATUS_COLUMN}`),
      ]);
      const found = new Map<string, string>();
      (ids ?? []).forEach((row, index) => {
        const id = String(row[0] ?? "").trim();
        // The first row with the ID wins, as it does when writing.
        if (id !== "" && !found.has(id)) {
          found.set(id, String(cells?.[index]?.[0] ?? "").trim());
        }
      });
      this.statuses = { value: found, readAt: this.now() };
    }
    const all = this.statuses.value;
    return new Map(wanted.map((id) => [id, all.get(id) ?? null]));
  }

  private remember(lists: SheetLists): SheetLists {
    this.lists = { value: lists, readAt: this.now() };
    return lists;
  }

  /** The two ranges of one row, with column M between them left alone. */
  private rowRanges(
    rowNumber: number,
    left: CellValue[],
    right: CellValue[],
  ): ValueRange[] {
    const at = (block: { first: string; last: string }) =>
      a1(this.leadsTab, `${block.first}${rowNumber}:${block.last}${rowNumber}`);
    return [
      { range: at(LEFT), values: [left] },
      { range: at(RIGHT), values: [right] },
    ];
  }

  private noteRange(rowNumber: number, text: string): ValueRange {
    return {
      range: a1(this.leadsTab, `${NOTES_COLUMN}${rowNumber}`),
      values: [[text]],
    };
  }

  private async pass(
    input: SheetLeadRow[],
  ): Promise<Map<string, SheetWriteResult>> {
    const results = new Map<string, SheetWriteResult>();
    if (input.length === 0) return results;

    // One read: both writable blocks of Leads, and the dropdown lists.
    const [leftRows, rightRows, listRows] = await this.api.batchGet([
      a1(this.leadsTab, `${LEFT.first}1:${LEFT.last}`),
      a1(this.leadsTab, `${RIGHT.first}1:${RIGHT.last}`),
      a1(this.listsTab, "A1:Z"),
    ]);
    checkHeaders(this.leadsTab, leftRows?.[0], rightRows?.[0]);
    const lists = this.remember(parseLists(listRows ?? []));
    const snapshot = buildSnapshot(leftRows ?? [], rightRows ?? []);

    // If a lead is given twice, its latest state is the one to write.
    const latest = new Map<string, SheetLeadRow>();
    for (const row of input) latest.set((row.leadId ?? "").trim(), row);

    const updates: Update[] = [];
    const creates: Create[] = [];
    const notes = new Map<number, Note>();
    const newcomers: { key: string; lead: PreparedRow; received: string }[] = [];

    // First the leads that already have a row.
    for (const [key, row] of latest) {
      const prepared = prepareRow(row, lists);
      if (!prepared.ok) {
        results.set(key, { outcome: "invalid", problems: prepared.problems });
        continue;
      }
      const lead = prepared.row;
      const existing = snapshot.byId.get(lead.leadId);
      const current = existing?.[0];
      if (!existing || !current) {
        newcomers.push({ key, lead, received: row.dateReceived });
        continue;
      }

      const status = String(current.right[R.status]).trim();
      if (isHumanOwnedStatus(status)) {
        // The team has taken this row over. It is theirs: write nothing.
        results.set(key, { outcome: "human_owned", status });
        continue;
      }
      const warnings = [...lead.warnings];
      if (existing.length > 1) {
        warnings.push(
          `Lead ID is on rows ${existing.map((r) => r.rowNumber).join(", ")}; only the first is kept up to date`,
        );
      }
      const changed =
        !sameCells(lead.left, current.left) ||
        !sameCells(lead.right, current.right);
      if (changed) {
        updates.push({
          key,
          lead,
          rowNumber: current.rowNumber,
          copies: existing.length,
        });
      }
      results.set(key, { outcome: "updated", changed, warnings });
    }

    // Then the leads without one. A row with the same phone means a repeat
    // lead: it gets a line in that row's Notes, never a second row.
    const phoneOwners = indexPhones(snapshot, updates);
    const createdPhones = new Map<string, string>();
    for (const { key, lead, received } of newcomers) {
      const owner =
        lead.phoneKey === null ? undefined : phoneOwners.get(lead.phoneKey);
      if (owner) {
        const humanOwned = isHumanOwnedStatus(owner.status);
        const pending = notes.get(owner.rowNumber);
        const text = pending?.text ?? owner.notes;
        const noteAdded = !humanOwned && !text.includes(lead.leadId);
        if (noteAdded) {
          const campaign = String(lead.left[L.campaign]);
          const line =
            `Repeat inquiry ${received}: ${String(lead.left[L.source])}` +
            `${campaign === "" ? "" : `, ${campaign}`} (${lead.leadId})`;
          notes.set(owner.rowNumber, {
            ownerId: owner.id,
            text: text.trim() === "" ? line : `${text.trimEnd()}\n${line}`,
            keys: [...(pending?.keys ?? []), key],
          });
        }
        results.set(key, {
          outcome: "duplicate",
          existingLeadId: owner.id || null,
          noteAdded,
          humanOwned,
        });
        continue;
      }
      const earlier =
        lead.phoneKey === null ? undefined : createdPhones.get(lead.phoneKey);
      if (earlier !== undefined) {
        results.set(key, {
          outcome: "duplicate",
          existingLeadId: earlier,
          noteAdded: false,
          humanOwned: false,
        });
        continue;
      }
      if (lead.phoneKey !== null) createdPhones.set(lead.phoneKey, lead.leadId);
      creates.push({ key, lead });
      results.set(key, { outcome: "created", warnings: [...lead.warnings] });
    }

    const firstNewRow = snapshot.lastUsedRow + 1;
    if (creates.length > 0) {
      const filterEndRow = await this.ensureRoom(
        snapshot.lastUsedRow,
        creates.length,
      );
      creates.forEach(({ key }, index) => {
        const result = results.get(key);
        if (
          filterEndRow !== null &&
          firstNewRow + index > filterEndRow &&
          result?.outcome === "created"
        ) {
          result.warnings.push(
            `The row is below the ${this.leadsTab} filter, which ends at row ${filterEndRow}; extend the filter to include it`,
          );
        }
      });
    }

    const data: ValueRange[] = [];
    for (const { rowNumber, lead } of updates) {
      data.push(...this.rowRanges(rowNumber, lead.left, lead.right));
    }
    creates.forEach(({ lead }, index) => {
      data.push(...this.rowRanges(firstNewRow + index, lead.left, lead.right));
    });
    for (const [rowNumber, note] of notes) {
      data.push(this.noteRange(rowNumber, note.text));
    }
    if (data.length === 0) return results;

    this.statuses = undefined;
    await this.api.batchUpdate(data);
    await this.verify(
      snapshot,
      updates,
      notes,
      firstNewRow + creates.length - 1,
      results,
    );
    return results;
  }

  /**
   * Makes sure `count` empty rows follow the last lead, and returns the last
   * row of the tab's filter afterwards (null when the tab has no filter).
   *
   * When the tab is full, rows are inserted right after the last lead. That
   * spot is inside the filter, so the new rows keep the formats and dropdowns
   * and the filter stretches to cover them.
   */
  private async ensureRoom(
    lastUsedRow: number,
    count: number,
  ): Promise<number | null> {
    const grid = await this.api.getGrid(this.leadsTab);
    const filterEnd = grid.filterEndRow;
    const insideFilter = filterEnd !== null && lastUsedRow < filterEnd;
    const limit = insideFilter
      ? Math.min(filterEnd, grid.rowCount)
      : grid.rowCount;

    const short = lastUsedRow + count - limit;
    if (short <= 0) return filterEnd;

    const added = short + this.growBy;
    await this.api.insertRows(
      grid.sheetId,
      lastUsedRow, // 0-based index of the row after the last lead
      added,
      lastUsedRow >= grid.rowCount, // nothing below to take formats from
    );
    return insideFilter ? filterEnd + added : filterEnd;
  }

  /**
   * Checks that the write landed where it was aimed, and repairs it if not.
   *
   * Someone can sort the sheet, or add or delete a row, in the moment between
   * this pass's read and its write. The write then hits whatever moved into
   * the old position. Three signs give that away:
   *   - an updated lead's ID is now on one row more than before;
   *   - a row that just received a repeat-inquiry note belongs to another lead;
   *   - a Lead ID that was in the sheet a moment ago is gone.
   * Rows that were overwritten are put back from the copy read moments
   * earlier, and the leads involved report a conflict so they are written
   * again, to their real rows, on the next pass.
   */
  private async verify(
    snapshot: Snapshot,
    updates: Update[],
    notes: Map<number, Note>,
    lastWrittenRow: number,
    results: Map<string, SheetWriteResult>,
  ): Promise<void> {
    const [idColumn] = await this.api.batchGet([
      a1(this.leadsTab, `${ID_COLUMN}2:${ID_COLUMN}`),
    ]);
    const idAt = (rowNumber: number) =>
      String(idColumn?.[rowNumber - 2]?.[0] ?? "").trim();
    const counts = new Map<string, number>();
    for (const row of idColumn ?? []) {
      const id = String(row[0] ?? "").trim();
      if (id !== "") counts.set(id, (counts.get(id) ?? 0) + 1);
    }

    const misplaced = updates.filter(
      (update) => (counts.get(update.lead.leadId) ?? 0) > update.copies,
    );
    const strayNotes = [...notes].filter(
      ([rowNumber, note]) => idAt(rowNumber) !== note.ownerId,
    );
    const lost = snapshot.rows.filter((row) => {
      const id = idOf(row);
      return id !== "" && !counts.has(id);
    });
    if (misplaced.length + strayNotes.length + lost.length === 0) return;

    const data: ValueRange[] = [];
    const blankLeft = new Array<CellValue>(LEFT.width).fill("");
    const blankRight = new Array<CellValue>(RIGHT.width).fill("");

    // Each misplaced update sits on a row that held something else: one of
    // the lost rows, or nothing.
    misplaced.forEach((update, index) => {
      const original = lost[index];
      data.push(
        ...this.rowRanges(
          update.rowNumber,
          original?.left ?? blankLeft,
          original?.right ?? blankRight,
        ),
      );
    });

    // Any other lost row goes back at the bottom. If its owner deleted it in
    // that same moment it reappears, which is better than losing a lead.
    const remaining = lost.slice(misplaced.length);
    if (remaining.length > 0) {
      const bottom = Math.max(
        snapshot.lastUsedRow,
        lastWrittenRow,
        (idColumn?.length ?? 0) + 1,
      );
      await this.ensureRoom(bottom, remaining.length);
      remaining.forEach((row, index) => {
        data.push(...this.rowRanges(bottom + 1 + index, row.left, row.right));
      });
    }

    // A stray note replaced another row's Notes. Give that row its own back.
    for (const [rowNumber] of strayNotes) {
      const victim = snapshot.byId.get(idAt(rowNumber))?.[0];
      data.push(
        this.noteRange(rowNumber, String(victim?.right[R.notes] ?? "")),
      );
    }

    await this.api.batchUpdate(data);

    const detail =
      "The sheet was rearranged while it was being written. " +
      `${lost.length} overwritten or missing row(s) were put back` +
      `${lost.length > 0 ? ` (${lost.map(idOf).join(", ")})` : ""}.`;
    for (const update of misplaced) {
      results.set(update.key, { outcome: "conflict", detail });
    }
    for (const [, note] of strayNotes) {
      for (const key of note.keys) {
        results.set(key, { outcome: "conflict", detail });
      }
    }
  }
}

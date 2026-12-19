import { parseEgyptianMobile } from "@/domain/phone";
import type { SheetLeadRow, SheetLists } from "@/ports/sheet-sync";
import type { CellValue } from "./api";
import { isoDateToSerial } from "./dates";
import {
  isUntouchableId,
  L,
  LEFT,
  LIST_HEADERS,
  R,
  RIGHT,
  SIM_ID_PREFIX,
} from "./layout";
import { canonical } from "./lists";

/** Longest text written to one cell. A cell holds 50,000 characters; notes never need that. */
const MAX_TEXT = 5_000;

/** A lead row checked against the Lists tab and laid out as the two blocks the bot writes. */
export interface PreparedRow {
  leadId: string;
  /** A:L, 12 values. */
  left: CellValue[];
  /** N:U, 8 values. */
  right: CellValue[];
  /** Dedupe key: kind and E.164 number. Null when the number is not a valid mobile. */
  phoneKey: string | null;
  /** Values that were left blank because they are not on the Lists tab. */
  warnings: string[];
}

export type PrepareResult =
  | { ok: true; row: PreparedRow }
  | { ok: false; problems: string[] };

const clean = (value: string | null | undefined) =>
  (value ?? "").replaceAll("\u0000", "").trim().slice(0, MAX_TEXT);

/** The dedupe key for a phone as it appears in a row with this Lead ID. */
export function phoneKey(
  leadId: string,
  phone: CellValue | null | undefined,
): string | null {
  const mobile = parseEgyptianMobile(
    typeof phone === "boolean" ? null : phone,
  );
  if (!mobile) return null;
  const kind = leadId.trim().toUpperCase().startsWith(SIM_ID_PREFIX)
    ? "sim"
    : "live";
  return `${kind}:${mobile.e164}`;
}

/**
 * Checks one lead against the sheet's rules and lays it out for writing.
 *
 * A missing Lead ID, date, phone, Source or Status stops the row: writing it
 * would put a broken lead in front of the team. Any other dropdown value that
 * is not on the Lists tab is left blank and reported, so the lead still shows.
 */
export function prepareRow(row: SheetLeadRow, lists: SheetLists): PrepareResult {
  const problems: string[] = [];
  const warnings: string[] = [];

  const leadId = clean(row.leadId);
  if (leadId === "") problems.push("Lead ID is empty");
  else if (isUntouchableId(leadId)) {
    problems.push(`Lead ID "${leadId}" uses a prefix the bot must not write`);
  }

  const dateReceived = isoDateToSerial(row.dateReceived ?? "");
  if (dateReceived === null) {
    problems.push("Date received must be a date written as YYYY-MM-DD");
  }

  const rawPhone = clean(row.phone);
  if (rawPhone === "") problems.push("Phone is empty");
  const mobile = parseEgyptianMobile(rawPhone);

  const required = (key: "source" | "status", value: string) => {
    const found = canonical(lists[key], value);
    if (found === undefined) {
      problems.push(
        `${LIST_HEADERS[key]} "${clean(value)}" is not on the Lists tab`,
      );
    }
    return found ?? "";
  };
  const optional = (key: keyof SheetLists, value: string | null) => {
    const text = clean(value);
    if (text === "") return "";
    const found = canonical(lists[key], text);
    if (found === undefined) {
      warnings.push(
        `${LIST_HEADERS[key]} "${text}" is not on the Lists tab; left blank`,
      );
    }
    return found ?? "";
  };
  const positive = (label: string, value: number | null): CellValue => {
    if (value === null) return "";
    if (!Number.isFinite(value) || value <= 0) {
      warnings.push(`${label} is not a positive number; left blank`);
      return "";
    }
    return value;
  };

  const source = required("source", row.source ?? "");
  const status = required("status", row.status ?? "");

  let lastContact: CellValue = "";
  if (row.lastContact !== null && clean(row.lastContact) !== "") {
    const serial = isoDateToSerial(row.lastContact);
    if (serial === null) warnings.push("Last contact is not a date; left blank");
    else lastContact = serial;
  }

  const left: CellValue[] = new Array<CellValue>(LEFT.width).fill("");
  left[L.leadId] = leadId;
  left[L.dateReceived] = dateReceived ?? "";
  left[L.name] = clean(row.name);
  // Text, never a number: the leading zero has to survive.
  left[L.phone] = mobile?.national ?? rawPhone;
  left[L.source] = source;
  left[L.campaign] = clean(row.campaign);
  left[L.buyOrRent] = optional("buyOrRent", row.buyOrRent);
  left[L.area] = optional("area", row.area);
  left[L.purpose] = optional("purpose", row.purpose);
  left[L.unitType] = optional("unitType", row.unitType);
  left[L.sizeSqm] = positive("Size (sqm)", row.sizeSqm);
  left[L.budgetEgp] = positive("Budget (EGP)", row.budgetEgp);

  const right: CellValue[] = new Array<CellValue>(RIGHT.width).fill("");
  right[R.paymentMethod] = optional("paymentMethod", row.paymentMethod);
  right[R.timeline] = optional("timeline", row.timeline);
  right[R.score] = optional("score", row.score);
  right[R.status] = status;
  right[R.assignedAgent] = optional("agent", row.assignedAgent);
  right[R.lastContact] = lastContact;
  right[R.nextAction] = clean(row.nextAction);
  right[R.notes] = clean(row.notes);

  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    row: {
      leadId,
      left,
      right,
      phoneKey: mobile ? phoneKey(leadId, mobile.national) : null,
      warnings,
    },
  };
}

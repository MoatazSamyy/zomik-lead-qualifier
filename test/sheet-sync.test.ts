import { beforeEach, describe, expect, it } from "vitest";
import type { SheetLeadRow } from "@/ports/sheet-sync";
import { SheetLayoutError, SheetsApiError } from "@/sheets/api";
import { GoogleSheetSync } from "@/sheets/google-sheet-sync";
import { type FakeSpreadsheet, teamSheet } from "./support/fake-spreadsheet";

/**
 * The sheet rules from the build brief, checked against an in-memory
 * spreadsheet laid out like the team's: a header, three DEMO- rows (rows 2
 * to 4), the array formula in M2, and the Lists tab.
 */

function lead(overrides: Partial<SheetLeadRow> = {}): SheetLeadRow {
  return {
    leadId: "SIM-00001",
    dateReceived: "2026-12-19",
    name: "Omar Hassan",
    phone: "+201000001001",
    source: "Facebook lead form",
    campaign: "New Cairo apartments",
    buyOrRent: null,
    area: null,
    purpose: null,
    unitType: null,
    sizeSqm: null,
    budgetEgp: null,
    paymentMethod: null,
    timeline: null,
    score: null,
    status: "New",
    assignedAgent: null,
    lastContact: null,
    nextAction: null,
    notes: null,
    ...overrides,
  };
}

const QUALIFIED: Partial<SheetLeadRow> = {
  buyOrRent: "Buy",
  area: "New Cairo",
  purpose: "Live",
  unitType: "Apartment",
  sizeSqm: 150,
  budgetEgp: 6_500_000,
  paymentMethod: "Installments",
  timeline: "1-3 months",
  score: "Hot",
  status: "Assigned",
  assignedAgent: "Ahmed",
  lastContact: "2026-12-19",
  nextAction: "First call",
  notes: "Wants three bedrooms near the ring road.",
};

/** 19 December 2026 as Google Sheets stores it. */
const DEC_19 = 46375;

let sheet: FakeSpreadsheet;
let sync: GoogleSheetSync;
let clock: number;

beforeEach(() => {
  sheet = teamSheet();
  clock = 0;
  sync = new GoogleSheetSync(sheet, { now: () => clock });
});

const demoRows = () =>
  ["DEMO-001", "DEMO-002", "DEMO-003"].map((id) => sheet.lead("Leads", id));

describe("creating a row", () => {
  it("adds the lead on the first empty row, in A:L and N:U", async () => {
    const result = await sync.upsertLead(lead(QUALIFIED));

    expect(result).toEqual({ outcome: "created", warnings: [] });
    expect(sheet.row("Leads", 5)).toEqual([
      "SIM-00001",
      DEC_19,
      "Omar Hassan",
      "01000001001",
      "Facebook lead form",
      "New Cairo apartments",
      "Buy",
      "New Cairo",
      "Live",
      "Apartment",
      150,
      6_500_000,
      "", // M: nothing stored, the formula fills it
      "Installments",
      "1-3 months",
      "Hot",
      "Assigned",
      "Ahmed",
      DEC_19,
      "First call",
      "Wants three bedrooms near the ring road.",
    ]);
  });

  it("writes the phone as text, so the leading zero survives", async () => {
    await sync.upsertLead(lead({ phone: "0100 000 1001" }));
    expect(sheet.cell("Leads", "D5")).toBe("01000001001");
  });

  it("writes the timeline as text, not as a date", async () => {
    await sync.upsertLead(lead({ timeline: "1-3 months" }));
    expect(sheet.cell("Leads", "O5")).toBe("1-3 months");
  });

  it("writes dates as real dates and numbers as numbers", async () => {
    await sync.upsertLead(lead(QUALIFIED));
    expect(sheet.cell("Leads", "B5")).toBe(DEC_19);
    expect(sheet.cell("Leads", "S5")).toBe(DEC_19);
    expect(sheet.cell("Leads", "K5")).toBe(150);
    expect(sheet.cell("Leads", "L5")).toBe(6_500_000);
  });

  it("sends one write with two ranges for the lead", async () => {
    await sync.upsertLead(lead());
    const writes = sheet.calls.filter((call) => call.method === "batchUpdate");
    expect(writes).toHaveLength(1);
    expect(writes[0].ranges).toEqual(["Leads!A5:L5", "Leads!N5:U5"]);
  });

  it("adds twenty leads as twenty rows in one write", async () => {
    const leads = Array.from({ length: 20 }, (_, i) =>
      lead({
        leadId: `SIM-${String(i + 1).padStart(5, "0")}`,
        phone: `0100000${1001 + i}`,
      }),
    );
    const results = await sync.upsertLeads(leads);

    expect([...results.values()].every((r) => r.outcome === "created")).toBe(true);
    expect(sheet.ids("Leads")).toHaveLength(23);
    expect(sheet.lastUsedRow("Leads")).toBe(24);
    expect(sheet.callsTo("batchUpdate")).toBe(1);
  });

  it("gives two passes started together two different rows", async () => {
    const [a, b] = await Promise.all([
      sync.upsertLead(lead({ leadId: "SIM-00001", phone: "01000001001" })),
      sync.upsertLead(lead({ leadId: "SIM-00002", phone: "01000001002" })),
    ]);
    expect([a.outcome, b.outcome]).toEqual(["created", "created"]);
    expect(sheet.rowsWithId("Leads", "SIM-00001")).toEqual([5]);
    expect(sheet.rowsWithId("Leads", "SIM-00002")).toEqual([6]);
  });
});

describe("column M", () => {
  it("is never written, whatever the bot does", async () => {
    await sync.upsertLead(lead(QUALIFIED));
    await sync.upsertLead(lead({ ...QUALIFIED, budgetEgp: 12_000_000 }));
    await sync.upsertLead(lead({ leadId: "SIM-00002" })); // repeat phone: a note
    sheet.onNextWrite(() => sheet.sortBy("Leads", "A", true));
    await sync.upsertLead(lead({ ...QUALIFIED, score: "Warm" })); // healed write

    expect(sheet.callsTo("batchUpdate")).toBeGreaterThanOrEqual(4);
    expect(sheet.wroteToColumn("Leads", "M")).toBe(false);
    // The formula is intact. It sits on DEMO-001's row, where the sort took
    // it (a sort moves the formula in real Sheets too), not where the bot
    // put anything.
    const [formulaRow] = sheet.rowsWithId("Leads", "DEMO-001");
    expect(sheet.formula("Leads", `M${formulaRow}`)).toMatch(/^=ARRAYFORMULA\(/);
  });

  it("is still the formula in M2 after ordinary creates and updates", async () => {
    await sync.upsertLeads([lead(QUALIFIED), lead({ leadId: "SIM-00002", phone: "01000001002" })]);
    await sync.upsertLead(lead({ ...QUALIFIED, score: "Warm" }));
    expect(sheet.formula("Leads", "M2")).toMatch(/^=ARRAYFORMULA\(/);
    expect(sheet.band("Leads", 2)).toBe("");
    expect(sheet.band("Leads", 4)).toBe("10M to 20M");
  });

  it("keeps calculating for the rows the bot adds and changes", async () => {
    await sync.upsertLeads([
      lead({ ...QUALIFIED, budgetEgp: 6_500_000 }),
      lead({
        leadId: "SIM-00002",
        phone: "01000001002",
        buyOrRent: "Rent",
        budgetEgp: 45_000,
      }),
      lead({ leadId: "SIM-00003", phone: "01000001003" }),
    ]);
    expect(sheet.band("Leads", 5)).toBe("6M to 10M");
    expect(sheet.band("Leads", 6)).toBe("Rent 30K to 60K");
    expect(sheet.band("Leads", 7)).toBe("");

    await sync.upsertLead(lead({ ...QUALIFIED, budgetEgp: 21_000_000 }));
    expect(sheet.band("Leads", 5)).toBe("20M+");
    expect(sheet.band("Leads", 4)).toBe("10M to 20M"); // a DEMO row, untouched
  });

  it("would show as broken here if anything were written to it", () => {
    // Guards the two tests above: this spreadsheet does notice a value in M.
    sheet.setCell("Leads", "M5", "6M to 10M");
    expect(sheet.band("Leads", 2)).toBe("#REF!");
  });
});

describe("updating by Lead ID", () => {
  beforeEach(async () => {
    await sync.upsertLeads([
      lead({ leadId: "SIM-00001", phone: "01000001001" }),
      lead({ leadId: "SIM-00002", phone: "01000001002" }),
      lead({ leadId: "SIM-00003", phone: "01000001003" }),
    ]);
  });

  it("finds the row by its ID after the sheet was sorted", async () => {
    sheet.sortBy("Leads", "A", true); // SIM-00002 moves from row 6 to row 3
    const others = ["SIM-00001", "SIM-00003"].map((id) => sheet.lead("Leads", id));
    const demo = demoRows();

    const result = await sync.upsertLead(
      lead({ ...QUALIFIED, leadId: "SIM-00002", phone: "01000001002" }),
    );

    expect(result).toEqual({ outcome: "updated", changed: true, warnings: [] });
    expect(sheet.rowsWithId("Leads", "SIM-00002")).toEqual([3]);
    expect(sheet.cell("Leads", "Q3")).toBe("Assigned");
    expect(sheet.cell("Leads", "R3")).toBe("Ahmed");
    expect(["SIM-00001", "SIM-00003"].map((id) => sheet.lead("Leads", id))).toEqual(others);
    expect(demoRows()).toEqual(demo);
  });

  it("does not create a second row for a lead it already wrote", async () => {
    await sync.upsertLead(lead({ ...QUALIFIED, leadId: "SIM-00002", phone: "01000001002" }));
    expect(sheet.rowsWithId("Leads", "SIM-00002")).toHaveLength(1);
    expect(sheet.ids("Leads")).toHaveLength(6);
  });

  it("writes nothing when the row already shows the same values", async () => {
    const before = sheet.callsTo("batchUpdate");
    const result = await sync.upsertLead(
      lead({ leadId: "SIM-00002", phone: "01000001002" }),
    );
    expect(result).toEqual({ outcome: "updated", changed: false, warnings: [] });
    expect(sheet.callsTo("batchUpdate")).toBe(before);
  });

  it("clears a cell when the value is gone", async () => {
    await sync.upsertLead(lead({ ...QUALIFIED, leadId: "SIM-00003", phone: "01000001003" }));
    await sync.upsertLead(
      lead({ ...QUALIFIED, leadId: "SIM-00003", phone: "01000001003", budgetEgp: null, notes: null }),
    );
    expect(sheet.cell("Leads", "L7")).toBe("");
    expect(sheet.cell("Leads", "U7")).toBe("");
    expect(sheet.cell("Leads", "K7")).toBe(150);
  });

  it("uses the latest state when a lead is passed twice in one pass", async () => {
    await sync.upsertLeads([
      lead({ leadId: "SIM-00001", status: "Bot chatting" }),
      lead({ leadId: "SIM-00001", status: "Qualified" }),
    ]);
    expect(sheet.cell("Leads", "Q5")).toBe("Qualified");
  });

  it("keeps only the first row up to date when an ID is on two rows, and says so", async () => {
    sheet.setRow("Leads", 8, sheet.row("Leads", 5));
    const result = await sync.upsertLead(lead({ status: "Bot chatting" }));
    expect(result).toMatchObject({ outcome: "updated", changed: true });
    expect(result.outcome === "updated" && result.warnings[0]).toMatch(/rows 5, 8/);
    expect(sheet.cell("Leads", "Q5")).toBe("Bot chatting");
    expect(sheet.cell("Leads", "Q8")).toBe("New");
  });
});

describe("the DEMO- rows", () => {
  it("are identical after creates, updates and repeat leads", async () => {
    const before = demoRows();
    await sync.upsertLeads([lead(), lead({ leadId: "SIM-00002", phone: "01000001002" })]);
    await sync.upsertLead(lead(QUALIFIED));
    await sync.upsertLead(lead({ leadId: "L-00001", phone: "0100 000 0001" }));
    expect(demoRows()).toEqual(before);
  });

  it("cannot be written even if a lead arrives with a DEMO- ID", async () => {
    const before = demoRows();
    const result = await sync.upsertLead(lead({ leadId: "DEMO-001", name: "Changed" }));
    expect(result.outcome).toBe("invalid");
    expect(demoRows()).toEqual(before);
    expect(sheet.callsTo("batchUpdate")).toBe(0);
  });
});

describe("statuses the team owns", () => {
  beforeEach(async () => {
    await sync.upsertLead(lead(QUALIFIED)); // row 5, Status Assigned
  });

  it.each(["Called", "Viewing", "Deal", "Lost"])(
    "leaves the row alone once its Status is %s",
    async (status) => {
      // What an agent does in the sheet after the call.
      sheet.setCell("Leads", "Q5", status);
      sheet.setCell("Leads", "R5", "Mai");
      sheet.setCell("Leads", "S5", 46380);
      sheet.setCell("Leads", "T5", "Send brochure");
      sheet.setCell("Leads", "U5", "Spoke to him, wants a viewing on Friday.");
      const theirs = sheet.row("Leads", 5);
      const writes = sheet.callsTo("batchUpdate");

      const result = await sync.upsertLead(
        lead({
          ...QUALIFIED,
          name: "Omar H.",
          budgetEgp: 9_000_000,
          score: "Cold",
          status: "Assigned",
          assignedAgent: "Ahmed",
          lastContact: "2026-12-25",
          nextAction: "Call: no WhatsApp reply",
          notes: "Bot note",
        }),
      );

      expect(result).toEqual({ outcome: "human_owned", status });
      expect(sheet.row("Leads", 5)).toEqual(theirs);
      expect(sheet.callsTo("batchUpdate")).toBe(writes);
    },
  );

  it.each(["New", "Bot chatting", "Qualified", "Assigned"])(
    "keeps writing while the Status is the bot's own %s",
    async (status) => {
      sheet.setCell("Leads", "Q5", status);
      const result = await sync.upsertLead(lead({ ...QUALIFIED, nextAction: "Nurture call" }));
      expect(result).toMatchObject({ outcome: "updated", changed: true });
      expect(sheet.cell("Leads", "T5")).toBe("Nurture call");
    },
  );

  it("treats a status the team added to the list later as theirs", async () => {
    sheet.setCell("Leads", "Q5", "Follow up");
    const result = await sync.upsertLead(lead({ ...QUALIFIED, notes: "Bot note" }));
    expect(result).toEqual({ outcome: "human_owned", status: "Follow up" });
    expect(sheet.cell("Leads", "U5")).toBe("Wants three bedrooms near the ring road.");
  });

  it("reads the status without regard to case or stray spaces", async () => {
    sheet.setCell("Leads", "Q5", "  called ");
    const result = await sync.upsertLead(lead({ ...QUALIFIED, notes: "Bot note" }));
    expect(result.outcome).toBe("human_owned");
  });

  it("does not take an emptied Status cell for a takeover", async () => {
    sheet.setCell("Leads", "Q5", "");
    const result = await sync.upsertLead(lead(QUALIFIED));
    expect(result).toMatchObject({ outcome: "updated", changed: true });
    expect(sheet.cell("Leads", "Q5")).toBe("Assigned");
  });

  it("finds the team's row after a sort and still leaves it alone", async () => {
    sheet.setCell("Leads", "Q5", "Called");
    sheet.sortBy("Leads", "A", true); // the lead is now on row 2
    const theirs = sheet.lead("Leads", "SIM-00001");
    const result = await sync.upsertLead(lead({ ...QUALIFIED, notes: "Bot note" }));
    expect(result.outcome).toBe("human_owned");
    expect(sheet.lead("Leads", "SIM-00001")).toEqual(theirs);
  });

  it("lets the bot close a junk lead as Lost once, then stays out", async () => {
    await sync.upsertLead(lead({ leadId: "SIM-00002", phone: "01000001002" }));
    const junk = lead({ leadId: "SIM-00002", phone: "01000001002", score: "Junk", status: "Lost" });

    expect(await sync.upsertLead(junk)).toMatchObject({ outcome: "updated", changed: true });
    expect(sheet.cell("Leads", "Q6")).toBe("Lost");
    expect(await sync.upsertLead({ ...junk, notes: "later" })).toEqual({
      outcome: "human_owned",
      status: "Lost",
    });
    expect(sheet.cell("Leads", "U6")).toBe("");
  });
});

describe("dedupe by phone", () => {
  beforeEach(async () => {
    await sync.upsertLead(
      lead({ leadId: "L-00001", phone: "+201000001001", notes: "First note." }),
    ); // row 5
  });

  it("adds a line to the existing row's Notes and no new row", async () => {
    const result = await sync.upsertLead(
      lead({
        leadId: "L-00002",
        phone: "0100 000 1001",
        dateReceived: "2026-12-21",
        source: "Website form",
        campaign: "Website",
      }),
    );

    expect(result).toEqual({
      outcome: "duplicate",
      existingLeadId: "L-00001",
      noteAdded: true,
      humanOwned: false,
    });
    expect(sheet.rowsWithId("Leads", "L-00002")).toEqual([]);
    expect(sheet.ids("Leads")).toHaveLength(4);
    expect(sheet.cell("Leads", "U5")).toBe(
      "First note.\nRepeat inquiry 2026-12-21: Website form, Website (L-00002)",
    );
    const write = sheet.calls.filter((call) => call.method === "batchUpdate").at(-1);
    expect(write?.ranges).toEqual(["Leads!U5"]);
  });

  it("adds that line once, however often the repeat is synced", async () => {
    const repeat = lead({ leadId: "L-00002", phone: "01000001001" });
    await sync.upsertLead(repeat);
    const notes = sheet.cell("Leads", "U5");
    const writes = sheet.callsTo("batchUpdate");

    const again = await sync.upsertLead(repeat);

    expect(again).toMatchObject({ outcome: "duplicate", noteAdded: false });
    expect(sheet.cell("Leads", "U5")).toBe(notes);
    expect(sheet.callsTo("batchUpdate")).toBe(writes);
  });

  it.each([
    ["with spaces", "0100 000 1001"],
    ["as a number that lost its zero", 1000001001],
    ["with the country code", "+20 100 000 1001"],
  ])("matches a number the sheet holds %s", async (_label, stored) => {
    sheet.setCell("Leads", "D5", stored);
    const result = await sync.upsertLead(lead({ leadId: "L-00002", phone: "01000001001" }));
    expect(result).toMatchObject({ outcome: "duplicate", existingLeadId: "L-00001" });
  });

  it("alerts through the result but does not touch a row the team owns", async () => {
    sheet.setCell("Leads", "Q5", "Viewing");
    const result = await sync.upsertLead(lead({ leadId: "L-00002", phone: "01000001001" }));
    expect(result).toEqual({
      outcome: "duplicate",
      existingLeadId: "L-00001",
      noteAdded: false,
      humanOwned: true,
    });
    expect(sheet.cell("Leads", "U5")).toBe("First note.");
  });

  it("never matches a DEMO- row's phone", async () => {
    const result = await sync.upsertLead(lead({ leadId: "L-00002", phone: "0100 000 0001" }));
    expect(result.outcome).toBe("created");
    expect(sheet.lead("Leads", "DEMO-001")?.at(-1)).toBe(""); // its Notes
  });

  it("keeps simulated and real leads apart", async () => {
    const result = await sync.upsertLead(lead({ leadId: "SIM-00001", phone: "01000001001" }));
    expect(result.outcome).toBe("created");
  });

  it("creates one row when two new leads in a pass share a phone", async () => {
    const results = await sync.upsertLeads([
      lead({ leadId: "L-00003", phone: "01000001003" }),
      lead({ leadId: "L-00004", phone: "+201000001003" }),
    ]);
    expect(results.get("L-00003")?.outcome).toBe("created");
    expect(results.get("L-00004")).toMatchObject({
      outcome: "duplicate",
      existingLeadId: "L-00003",
    });
    expect(sheet.rowsWithId("Leads", "L-00004")).toEqual([]);
  });

  it("creates a row for a lead whose phone is not a valid mobile", async () => {
    const results = await sync.upsertLeads([
      lead({ leadId: "L-00003", phone: "12345" }),
      lead({ leadId: "L-00004", phone: "12345" }),
    ]);
    expect([...results.values()].map((r) => r.outcome)).toEqual(["created", "created"]);
    expect(sheet.cell("Leads", "D6")).toBe("12345");
  });
});

describe("dropdown values", () => {
  it("come from the Lists tab, by header", async () => {
    const lists = await sync.loadLists();
    expect(lists.source).toEqual([
      "Facebook lead form",
      "Instagram lead form",
      "Website form",
    ]);
    expect(lists.status).toEqual([
      "New", "Bot chatting", "Qualified", "Assigned",
      "Called", "Viewing", "Deal", "Lost",
    ]);
    expect(lists.agent).toEqual(["Ahmed", "Mai", "Karim", "Mohamed", "Salma"]);
    expect(lists.timeline).toContain("1-3 months");
  });

  it("accept a value the moment it is added to the list", async () => {
    const inbound = lead({ source: "WhatsApp inbound" });
    expect((await sync.upsertLead(inbound)).outcome).toBe("invalid");

    sheet.setCell("Lists", "B5", "WhatsApp inbound");

    expect((await sync.upsertLead(inbound)).outcome).toBe("created");
    expect(sheet.cell("Leads", "E5")).toBe("WhatsApp inbound");
  });

  it("are found when the Lists columns are in another order", async () => {
    sheet.setCell("Lists", "B1", "Agent");
    sheet.setCell("Lists", "J1", "Source");
    const lists = await sync.loadLists();
    expect(lists.agent).toContain("Website form");
    expect(lists.source).toContain("Ahmed");
  });

  it("refuse a lead whose Source is not on the list, and write nothing", async () => {
    const result = await sync.upsertLead(lead({ source: "TikTok" }));
    expect(result).toEqual({
      outcome: "invalid",
      problems: ['Source "TikTok" is not on the Lists tab'],
    });
    expect(sheet.ids("Leads")).toHaveLength(3);
    expect(sheet.callsTo("batchUpdate")).toBe(0);
  });

  it("refuse a lead whose Status is not on the list", async () => {
    const result = await sync.upsertLead(lead({ status: "Handed off" }));
    expect(result.outcome).toBe("invalid");
  });

  it("leave an optional value blank when it is not on the list, and say so", async () => {
    const result = await sync.upsertLead(
      lead({ ...QUALIFIED, unitType: "Duplex", assignedAgent: "Nobody" }),
    );
    expect(result).toEqual({
      outcome: "created",
      warnings: [
        'Unit type "Duplex" is not on the Lists tab; left blank',
        'Agent "Nobody" is not on the Lists tab; left blank',
      ],
    });
    expect(sheet.cell("Leads", "J5")).toBe("");
    expect(sheet.cell("Leads", "R5")).toBe("");
    expect(sheet.cell("Leads", "H5")).toBe("New Cairo");
  });

  it("are written in the list's own spelling", async () => {
    await sync.upsertLead(
      lead({ ...QUALIFIED, area: " new cairo ", timeline: "1-3 MONTHS", status: "assigned" }),
    );
    expect(sheet.cell("Leads", "H5")).toBe("New Cairo");
    expect(sheet.cell("Leads", "O5")).toBe("1-3 months");
    expect(sheet.cell("Leads", "Q5")).toBe("Assigned");
  });

  it("are cached for loadLists and read again on every pass", async () => {
    await sync.loadLists();
    await sync.loadLists();
    expect(sheet.callsTo("batchGet")).toBe(1);

    clock += 5 * 60_000;
    await sync.loadLists();
    expect(sheet.callsTo("batchGet")).toBe(2);

    sheet.setCell("Lists", "J7", "Hana");
    await sync.upsertLead(lead());
    expect((await sync.loadLists()).agent).toContain("Hana");
  });
});

describe("a lead that cannot be written", () => {
  it.each([
    ["no Lead ID", { leadId: " " }, "Lead ID is empty"],
    ["no phone", { phone: "" }, "Phone is empty"],
    ["a bad date", { dateReceived: "19/12/2026" }, "Date received must be a date written as YYYY-MM-DD"],
    ["an impossible date", { dateReceived: "2026-02-30" }, "Date received must be a date written as YYYY-MM-DD"],
  ])("is reported and skipped: %s", async (_label, fields, problem) => {
    const result = await sync.upsertLead(lead(fields));
    expect(result).toEqual({ outcome: "invalid", problems: [problem] });
    expect(sheet.callsTo("batchUpdate")).toBe(0);
  });

  it("does not hold back the other leads in the pass", async () => {
    const results = await sync.upsertLeads([
      lead({ leadId: "SIM-00001", source: "TikTok" }),
      lead({ leadId: "SIM-00002", phone: "01000001002" }),
    ]);
    expect(results.get("SIM-00001")?.outcome).toBe("invalid");
    expect(results.get("SIM-00002")?.outcome).toBe("created");
    expect(sheet.rowsWithId("Leads", "SIM-00002")).toEqual([5]);
  });

  it("leaves a bad size or budget blank instead of writing it", async () => {
    const result = await sync.upsertLead(lead({ sizeSqm: -5, budgetEgp: Number.NaN }));
    expect(result.outcome === "created" && result.warnings).toEqual([
      "Size (sqm) is not a positive number; left blank",
      "Budget (EGP) is not a positive number; left blank",
    ]);
    expect(sheet.cell("Leads", "K5")).toBe("");
    expect(sheet.cell("Leads", "L5")).toBe("");
  });
});

describe("a sheet that was restructured", () => {
  it("stops before writing when a Leads column was renamed or moved", async () => {
    sheet.setCell("Leads", "H1", "Location");
    await expect(sync.upsertLead(lead())).rejects.toThrow(SheetLayoutError);
    await expect(sync.upsertLead(lead())).rejects.toThrow(
      /Column H of the Leads tab should be headed "Area" but is "Location"/,
    );
    expect(sheet.callsTo("batchUpdate")).toBe(0);
  });

  it("stops when the Lists tab has lost a list", async () => {
    sheet.setCell("Lists", "I1", "Stage");
    await expect(sync.upsertLead(lead())).rejects.toThrow(
      /The Lists tab has no column headed "Status"/,
    );
    expect(sheet.callsTo("batchUpdate")).toBe(0);
  });
});

describe("a full tab", () => {
  it("inserts rows after the last lead, inside the filter, then writes", async () => {
    sheet = teamSheet({ rowCount: 6 }); // rows 5 and 6 are the only free ones
    sync = new GoogleSheetSync(sheet, { growBy: 10 });
    const leads = Array.from({ length: 5 }, (_, i) =>
      lead({ leadId: `SIM-0000${i + 1}`, phone: `0100000100${i + 1}` }),
    );

    const results = await sync.upsertLeads(leads);

    expect([...results.values()]).toEqual(
      Array.from({ length: 5 }, () => ({ outcome: "created", warnings: [] })),
    );
    expect(sheet.calls.find((call) => call.method === "insertRows")?.ranges).toEqual([
      "0:4+13", // sheet 0, before the row at index 4 (row 5), 3 short + 10 spare
    ]);
    expect(sheet.rowsWithId("Leads", "SIM-00005")).toEqual([9]);
    const grid = await sheet.getGrid("Leads");
    expect(grid).toMatchObject({ rowCount: 19, filterEndRow: 19 });
  });

  it("does not insert rows while there is room", async () => {
    await sync.upsertLead(lead());
    expect(sheet.callsTo("insertRows")).toBe(0);
  });

  it("says so when a new row lands below the filter", async () => {
    sheet = teamSheet({ rowCount: 50, filterEndRow: 4 });
    sync = new GoogleSheetSync(sheet);
    const result = await sync.upsertLead(lead());
    expect(result).toEqual({
      outcome: "created",
      warnings: [
        "The row is below the Leads filter, which ends at row 4; extend the filter to include it",
      ],
    });
  });

  it("appends at the very end when the grid has no spare row at all", async () => {
    sheet = teamSheet({ rowCount: 4, filterEndRow: null });
    sync = new GoogleSheetSync(sheet, { growBy: 0 });
    const result = await sync.upsertLead(lead());
    expect(result).toEqual({ outcome: "created", warnings: [] });
    expect(sheet.rowsWithId("Leads", "SIM-00001")).toEqual([5]);
  });
});

describe("the sheet is rearranged between the read and the write", () => {
  const ALL = ["DEMO-001", "DEMO-002", "DEMO-003", "SIM-00001", "SIM-00002", "SIM-00003"];
  const everyRow = () => Object.fromEntries(ALL.map((id) => [id, sheet.lead("Leads", id)]));

  beforeEach(async () => {
    await sync.upsertLeads([
      lead({ leadId: "SIM-00001", phone: "01000001001" }),
      lead({ leadId: "SIM-00002", phone: "01000001002", notes: "Second lead's own note." }),
      lead({ leadId: "SIM-00003", phone: "01000001003" }),
    ]);
  });

  it("puts back the row a sort moved under an update, and reports a conflict", async () => {
    const before = everyRow();
    sheet.onNextWrite(() => sheet.sortBy("Leads", "A", true));

    const result = await sync.upsertLead(lead({ ...QUALIFIED, leadId: "SIM-00001" }));

    expect(result.outcome).toBe("conflict");
    expect(result.outcome === "conflict" && result.detail).toMatch(/DEMO-003/);
    expect(sheet.ids("Leads").sort()).toEqual(ALL); // each lead once, none lost
    expect(everyRow()).toEqual(before); // and every row as it was
  });

  it("writes the lead to its real row on the next pass", async () => {
    sheet.onNextWrite(() => sheet.sortBy("Leads", "A", true));
    await sync.upsertLead(lead({ ...QUALIFIED, leadId: "SIM-00001" }));

    const retry = await sync.upsertLead(lead({ ...QUALIFIED, leadId: "SIM-00001" }));

    expect(retry).toEqual({ outcome: "updated", changed: true, warnings: [] });
    expect(sheet.rowsWithId("Leads", "SIM-00001")).toHaveLength(1);
    expect(sheet.lead("Leads", "SIM-00001")?.[15]).toBe("Assigned");
  });

  it("repairs several misplaced updates from one pass", async () => {
    const before = everyRow();
    sheet.onNextWrite(() => sheet.sortBy("Leads", "A", true));

    const results = await sync.upsertLeads([
      lead({ ...QUALIFIED, leadId: "SIM-00001", phone: "01000001001" }),
      lead({ ...QUALIFIED, leadId: "SIM-00003", phone: "01000001003" }),
    ]);

    expect([...results.values()].map((r) => r.outcome)).toEqual(["conflict", "conflict"]);
    expect(sheet.ids("Leads").sort()).toEqual(ALL);
    expect(everyRow()).toEqual(before);
  });

  it("puts back a lead that a new row landed on after someone inserted a row", async () => {
    const before = everyRow();
    // A person inserts an empty row under the header: every lead moves down
    // one, so the "first empty row" the bot picked now holds SIM-00003.
    sheet.onNextWrite(() => void sheet.insertRows(0, 1, 1, false));

    const result = await sync.upsertLead(lead({ leadId: "SIM-00004", phone: "01000001004" }));

    expect(result.outcome).toBe("created");
    expect(sheet.ids("Leads").sort()).toEqual([...ALL, "SIM-00004"]);
    expect(everyRow()).toEqual(before);
  });

  it("gives a row its Notes back when a repeat-inquiry note landed on it", async () => {
    const before = everyRow();
    sheet.onNextWrite(() => sheet.sortBy("Leads", "A", true));

    // A repeat of SIM-00001's phone: the note is aimed at row 5, where the
    // sort has just put DEMO-003.
    const result = await sync.upsertLead(lead({ leadId: "SIM-00009", phone: "01000001001" }));

    expect(result.outcome).toBe("conflict");
    expect(everyRow()).toEqual(before);
  });

  it("is not fooled when nothing moved", async () => {
    const result = await sync.upsertLead(lead({ ...QUALIFIED, leadId: "SIM-00002", phone: "01000001002" }));
    expect(result.outcome).toBe("updated");
    expect(sheet.callsTo("batchUpdate")).toBe(2); // the setup write and this one
  });
});

describe("when Google cannot be reached", () => {
  it("fails the whole pass, writes nothing, and works again afterwards", async () => {
    sheet.failNext(new SheetsApiError("Google Sheets could not be reached.", 0, true));
    await expect(sync.upsertLead(lead())).rejects.toThrow(SheetsApiError);
    expect(sheet.ids("Leads")).toHaveLength(3);

    expect((await sync.upsertLead(lead())).outcome).toBe("created");
  });

  it("leaves the lead for a retry when the write itself fails", async () => {
    // The read and the grid check go through; the write fails.
    sheet.failNext(null, null, new SheetsApiError("Google Sheets answered 503", 503, true));
    await expect(sync.upsertLead(lead())).rejects.toThrow(/503/);
    expect(sheet.ids("Leads")).toHaveLength(3);

    expect((await sync.upsertLead(lead())).outcome).toBe("created");
    expect(sheet.rowsWithId("Leads", "SIM-00001")).toEqual([5]);
  });
});

describe("readStatuses", () => {
  beforeEach(async () => {
    await sync.upsertLeads([
      lead({ leadId: "SIM-00001", phone: "01000001001", status: "Bot chatting" }),
      lead({ leadId: "SIM-00002", phone: "01000001002", status: "Assigned" }),
    ]);
  });

  it("returns each lead's Status and null for a lead with no row", async () => {
    sheet.setCell("Leads", "Q6", "Called");
    const statuses = await sync.readStatuses(["SIM-00001", "SIM-00002", "SIM-00404"]);
    expect([...statuses]).toEqual([
      ["SIM-00001", "Bot chatting"],
      ["SIM-00002", "Called"],
      ["SIM-00404", null],
    ]);
  });

  it("finds the Status by Lead ID after a sort", async () => {
    sheet.setCell("Leads", "Q6", "Viewing");
    sheet.sortBy("Leads", "A", true);
    const statuses = await sync.readStatuses(["SIM-00002"]);
    expect(statuses.get("SIM-00002")).toBe("Viewing");
  });

  it("reads the sheet once for many leads and reuses that for 15 seconds", async () => {
    const reads = sheet.callsTo("batchGet");
    await sync.readStatuses(["SIM-00001"]);
    await sync.readStatuses(["SIM-00002"]);
    expect(sheet.callsTo("batchGet")).toBe(reads + 1);

    clock += 15_000;
    sheet.setCell("Leads", "Q5", "Called");
    expect((await sync.readStatuses(["SIM-00001"])).get("SIM-00001")).toBe("Called");
    expect(sheet.callsTo("batchGet")).toBe(reads + 2);
  });

  it("forgets what it read as soon as the bot writes", async () => {
    await sync.readStatuses(["SIM-00001"]);
    await sync.upsertLead(lead({ leadId: "SIM-00001", status: "Qualified" }));
    expect((await sync.readStatuses(["SIM-00001"])).get("SIM-00001")).toBe("Qualified");
  });

  it("asks nothing of Google for an empty list", async () => {
    const reads = sheet.callsTo("batchGet");
    expect((await sync.readStatuses([])).size).toBe(0);
    expect(sheet.callsTo("batchGet")).toBe(reads);
  });
});

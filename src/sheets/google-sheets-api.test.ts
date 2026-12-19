import { describe, expect, it } from "vitest";
import { SheetsApiError } from "./api";
import { GoogleSheetsApi, type GoogleSheetsApiOptions } from "./google-sheets-api";

/**
 * The requests this app sends to Google, checked against the v4 reference:
 * method, URL, query and body. No network: fetch is replaced.
 */

interface SentRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const googleError = (status: number, message: string) =>
  json({ error: { code: status, message, status: "X" } }, status);

function setup(
  responses: (Response | Error)[],
  options: Partial<GoogleSheetsApiOptions> = {},
) {
  const requests: SentRequest[] = [];
  const sleeps: number[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push({
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const next = responses.shift();
    if (next === undefined) throw new Error("The test ran out of responses");
    if (next instanceof Error) throw next;
    return next;
  };
  const api = new GoogleSheetsApi({
    spreadsheetId: "sheet-123",
    serviceAccountEmail: "bot@project.iam.gserviceaccount.com",
    authHeaders: async () => new Headers({ authorization: "Bearer test-token" }),
    fetch: fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
    ...options,
  });
  return { api, requests, sleeps };
}

describe("batchGet", () => {
  it("reads several ranges in one GET, unformatted, with dates as serial numbers", async () => {
    const { api, requests } = setup([
      json({
        spreadsheetId: "sheet-123",
        valueRanges: [
          { range: "Leads!A1:L1000", majorDimension: "ROWS", values: [["Lead ID"], ["L-00001", 46375]] },
          { range: "Lists!A1:Z1000", majorDimension: "ROWS" }, // an empty range has no values
        ],
      }),
    ]);

    const values = await api.batchGet(["Leads!A1:L", "Lists!A1:Z"]);

    expect(values).toEqual([[["Lead ID"], ["L-00001", 46375]], []]);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request.method).toBe("GET");
    expect(request.url.origin + request.url.pathname).toBe(
      "https://sheets.googleapis.com/v4/spreadsheets/sheet-123/values:batchGet",
    );
    expect(request.url.searchParams.getAll("ranges")).toEqual(["Leads!A1:L", "Lists!A1:Z"]);
    expect(request.url.searchParams.get("majorDimension")).toBe("ROWS");
    expect(request.url.searchParams.get("valueRenderOption")).toBe("UNFORMATTED_VALUE");
    expect(request.url.searchParams.get("dateTimeRenderOption")).toBe("SERIAL_NUMBER");
    expect(request.headers.get("authorization")).toBe("Bearer test-token");
    expect(request.body).toBeUndefined();
  });
});

describe("batchUpdate", () => {
  it("writes every range in one POST with valueInputOption RAW", async () => {
    const { api, requests } = setup([json({ totalUpdatedCells: 20 })]);

    await api.batchUpdate([
      { range: "Leads!A5:L5", values: [["L-00001", 46375, "Omar", "01001234567"]] },
      { range: "Leads!N5:U5", values: [["Cash", "1-3 months"]] },
    ]);

    const [request] = requests;
    expect(request.method).toBe("POST");
    expect(request.url.href).toBe(
      "https://sheets.googleapis.com/v4/spreadsheets/sheet-123/values:batchUpdate",
    );
    expect(request.headers.get("content-type")).toBe("application/json");
    expect(request.body).toEqual({
      // RAW: "01001234567" stays text, "=..." stays text, nothing is parsed.
      valueInputOption: "RAW",
      data: [
        { range: "Leads!A5:L5", majorDimension: "ROWS", values: [["L-00001", 46375, "Omar", "01001234567"]] },
        { range: "Leads!N5:U5", majorDimension: "ROWS", values: [["Cash", "1-3 months"]] },
      ],
    });
  });
});

describe("getGrid", () => {
  const spreadsheet = {
    sheets: [
      {
        // Google leaves sheetId out when it is 0, the first tab.
        properties: { title: "Leads", gridProperties: { rowCount: 1000 } },
        basicFilter: { range: { startRowIndex: 0, endRowIndex: 1000, endColumnIndex: 21 } },
      },
      { properties: { sheetId: 101, title: "Lists", gridProperties: { rowCount: 500 } } },
    ],
  };

  it("asks only for the size and filter of the tabs", async () => {
    const { api, requests } = setup([json(spreadsheet)]);
    await api.getGrid("Leads");
    const [request] = requests;
    expect(request.method).toBe("GET");
    expect(request.url.pathname).toBe("/v4/spreadsheets/sheet-123");
    expect(request.url.searchParams.get("fields")).toBe(
      "sheets.properties.sheetId,sheets.properties.title," +
        "sheets.properties.gridProperties.rowCount,sheets.basicFilter.range",
    );
  });

  it("returns the tab's ID, row count and the filter's last row", async () => {
    const { api } = setup([json(spreadsheet)]);
    expect(await api.getGrid("Leads")).toEqual({ sheetId: 0, rowCount: 1000, filterEndRow: 1000 });
  });

  it("returns no filter row for a tab without a filter", async () => {
    const { api } = setup([json(spreadsheet)]);
    expect(await api.getGrid("Lists")).toEqual({ sheetId: 101, rowCount: 500, filterEndRow: null });
  });

  it("fails clearly when the tab does not exist", async () => {
    const { api } = setup([json(spreadsheet)]);
    await expect(api.getGrid("Support")).rejects.toThrow('The spreadsheet has no tab named "Support".');
  });
});

describe("insertRows", () => {
  it("sends one insertDimension request for rows", async () => {
    const { api, requests } = setup([json({ replies: [{}] })]);

    await api.insertRows(0, 201, 50, false);

    const [request] = requests;
    expect(request.method).toBe("POST");
    expect(request.url.href).toBe("https://sheets.googleapis.com/v4/spreadsheets/sheet-123:batchUpdate");
    expect(request.body).toEqual({
      requests: [
        {
          insertDimension: {
            range: { sheetId: 0, dimension: "ROWS", startIndex: 201, endIndex: 251 },
            inheritFromBefore: false,
          },
        },
      ],
    });
  });
});

describe("getTitle", () => {
  it("reads the spreadsheet's name", async () => {
    const { api, requests } = setup([json({ properties: { title: "Sheet - TEST COPY" } })]);
    expect(await api.getTitle()).toBe("Sheet - TEST COPY");
    expect(requests[0].url.searchParams.get("fields")).toBe("properties.title");
  });
});

describe("retries", () => {
  it("waits and tries again on a rate limit", async () => {
    const { api, requests, sleeps } = setup([
      googleError(429, "Quota exceeded"),
      json({ valueRanges: [{ values: [["ok"]] }] }),
    ]);
    expect(await api.batchGet(["Leads!A1"])).toEqual([[["ok"]]]);
    expect(requests).toHaveLength(2);
    expect(sleeps).toEqual([1500]); // 1 s plus up to 1 s of jitter
  });

  it("backs off 1, 2, 4 seconds on server errors and network failures", async () => {
    const { api, sleeps } = setup([
      googleError(500, "Internal error"),
      new TypeError("fetch failed"),
      googleError(503, "Unavailable"),
      json({}),
    ]);
    await api.batchUpdate([{ range: "Leads!A5", values: [["x"]] }]);
    expect(sleeps).toEqual([1500, 2500, 4500]);
  });

  it("never waits longer than 32 seconds", async () => {
    const { api, sleeps } = setup(
      Array.from({ length: 8 }, () => googleError(503, "Unavailable")),
      { maxAttempts: 8 },
    );
    await expect(api.batchGet(["Leads!A1"])).rejects.toThrow(SheetsApiError);
    expect(sleeps).toEqual([1500, 2500, 4500, 8500, 16500, 32000, 32000]);
  });

  it("gives up after five tries and says the error can be retried later", async () => {
    const { api, requests } = setup(Array.from({ length: 5 }, () => googleError(429, "Quota exceeded")));
    const error = await api.batchGet(["Leads!A1"]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SheetsApiError);
    expect(error).toMatchObject({ status: 429, retryable: true });
    expect(requests).toHaveLength(5);
  });

  it("does not retry a request Google rejected as wrong", async () => {
    const { api, requests, sleeps } = setup([googleError(400, "Unable to parse range: Leeds!A1")]);
    const error = await api.batchGet(["Leeds!A1"]).catch((e: unknown) => e);
    expect(error).toMatchObject({
      status: 400,
      retryable: false,
      message: "Google Sheets answered 400: Unable to parse range: Leeds!A1",
    });
    expect(requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("reports a network failure without retrying forever", async () => {
    const { api, requests } = setup(Array.from({ length: 5 }, () => new TypeError("fetch failed")));
    const error = await api.batchGet(["Leads!A1"]).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 0, retryable: true });
    expect(requests).toHaveLength(5);
  });
});

describe("error messages", () => {
  it("tell the person to share the sheet when access is refused", async () => {
    const { api } = setup([googleError(403, "The caller does not have permission")]);
    await expect(api.batchGet(["Leads!A1"])).rejects.toThrow(
      "Share the sheet with bot@project.iam.gserviceaccount.com as Editor",
    );
  });

  it("point at the key when Google rejects it", async () => {
    const { api } = setup([googleError(401, "Invalid credentials")]);
    await expect(api.batchGet(["Leads!A1"])).rejects.toThrow("Check GOOGLE_SERVICE_ACCOUNT_JSON");
  });

  it("point at the sheet ID when the spreadsheet is not found", async () => {
    const { api } = setup([googleError(404, "Requested entity was not found.")]);
    await expect(api.batchGet(["Leads!A1"])).rejects.toThrow("Check SHEET_ID");
  });

  it("never carry a phone number, even if Google quotes one back", async () => {
    const { api } = setup([googleError(400, "Invalid value 01001234567 at data[0].values[0][3]")]);
    const error = await api
      .batchUpdate([{ range: "Leads!A5:L5", values: [["L-00001", 46375, "Omar", "01001234567"]] }])
      .catch((e: unknown) => e);
    expect(String((error as Error).message)).not.toContain("01001234567");
    expect(String((error as Error).message)).toContain("[number]");
  });

  it("survive an answer that is not JSON", async () => {
    const { api } = setup([new Response("<html>Bad Gateway</html>", { status: 502 }), json({})]);
    await expect(api.batchUpdate([{ range: "Leads!A5", values: [["x"]] }])).resolves.toBeUndefined();
  });
});

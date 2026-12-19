import { JWT } from "google-auth-library";
import { z } from "zod";
import type { ServiceAccount } from "@/config/env";
import {
  type CellValue,
  type SheetGrid,
  type SheetsApi,
  SheetsApiError,
  type ValueRange,
} from "./api";

/**
 * Google Sheets API v4 over HTTPS.
 *
 * Endpoints, parameters and scopes follow the reference at
 * developers.google.com/workspace/sheets/api/reference/rest (checked
 * December 2026):
 *   GET  /v4/spreadsheets/{id}/values:batchGet
 *   POST /v4/spreadsheets/{id}/values:batchUpdate
 *   GET  /v4/spreadsheets/{id}
 *   POST /v4/spreadsheets/{id}:batchUpdate   (insertDimension)
 */

const BASE_URL = "https://sheets.googleapis.com/v4/spreadsheets";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";

/** Google asks for truncated exponential backoff on 429 and 5xx; 32 s is its usual ceiling. */
const MAX_BACKOFF_MS = 32_000;

export interface GoogleSheetsApiOptions {
  spreadsheetId: string;
  /** Returns headers carrying a current access token. */
  authHeaders: () => Promise<Headers>;
  /** Named in the message when Google refuses access, so the fix is obvious. */
  serviceAccountEmail?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  /** Tries per request, the first included. Default 5. */
  maxAttempts?: number;
  /** Per try. Default 20 seconds. */
  timeoutMs?: number;
}

const cell = z.union([z.string(), z.number(), z.boolean()]);
const batchGetResponse = z.object({
  valueRanges: z
    .array(z.object({ values: z.array(z.array(cell)).optional() }))
    .optional(),
});
const spreadsheetResponse = z.object({
  sheets: z
    .array(
      z.object({
        properties: z.object({
          sheetId: z.number().optional(), // the first tab's ID is 0 and may be omitted
          title: z.string(),
          gridProperties: z.object({ rowCount: z.number() }).optional(),
        }),
        basicFilter: z
          .object({
            range: z.object({ endRowIndex: z.number().optional() }).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});
const errorResponse = z.object({
  error: z.object({ message: z.string().optional() }),
});

export class GoogleSheetsApi implements SheetsApi {
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly maxAttempts: number;
  private readonly timeoutMs: number;

  constructor(private readonly options: GoogleSheetsApiOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.sleep =
      options.sleep ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? Math.random;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  async batchGet(ranges: string[]): Promise<CellValue[][][]> {
    const query = new URLSearchParams({
      majorDimension: "ROWS",
      // Real numbers and date serials, not text formatted for display.
      valueRenderOption: "UNFORMATTED_VALUE",
      dateTimeRenderOption: "SERIAL_NUMBER",
    });
    for (const range of ranges) query.append("ranges", range);
    const body = await this.request(
      "GET",
      `${this.url()}/values:batchGet?${query.toString()}`,
    );
    const parsed = batchGetResponse.parse(body);
    // Google returns the ranges in the order asked; an empty range has no values.
    return ranges.map((_, index) => parsed.valueRanges?.[index]?.values ?? []);
  }

  async batchUpdate(data: ValueRange[]): Promise<void> {
    await this.request("POST", `${this.url()}/values:batchUpdate`, {
      // RAW: stored as given. USER_ENTERED would strip a phone's leading
      // zero and run any text that starts with "=" as a formula.
      valueInputOption: "RAW",
      data: data.map(({ range, values }) => ({
        range,
        majorDimension: "ROWS",
        values,
      })),
    });
  }

  async getGrid(tab: string): Promise<SheetGrid> {
    const fields = [
      "sheets.properties.sheetId",
      "sheets.properties.title",
      "sheets.properties.gridProperties.rowCount",
      "sheets.basicFilter.range",
    ].join(",");
    const body = await this.request(
      "GET",
      `${this.url()}?${new URLSearchParams({ fields }).toString()}`,
    );
    const sheet = spreadsheetResponse
      .parse(body)
      .sheets?.find((candidate) => candidate.properties.title === tab);
    if (!sheet?.properties.gridProperties) {
      throw new SheetsApiError(
        `The spreadsheet has no tab named "${tab}".`,
        404,
        false,
      );
    }
    return {
      sheetId: sheet.properties.sheetId ?? 0,
      rowCount: sheet.properties.gridProperties.rowCount,
      // endRowIndex is 0-based and exclusive, which equals the last row's number.
      filterEndRow: sheet.basicFilter?.range?.endRowIndex ?? null,
    };
  }

  /** The spreadsheet's name. The live tests use it to refuse the team's real sheet. */
  async getTitle(): Promise<string> {
    const body = await this.request(
      "GET",
      `${this.url()}?${new URLSearchParams({ fields: "properties.title" }).toString()}`,
    );
    return z
      .object({ properties: z.object({ title: z.string() }) })
      .parse(body).properties.title;
  }

  async insertRows(
    sheetId: number,
    startIndex: number,
    count: number,
    inheritFromBefore: boolean,
  ): Promise<void> {
    await this.request("POST", `${this.url()}:batchUpdate`, {
      requests: [
        {
          insertDimension: {
            range: {
              sheetId,
              dimension: "ROWS",
              startIndex,
              endIndex: startIndex + count,
            },
            inheritFromBefore,
          },
        },
      ],
    });
  }

  private url(): string {
    return `${BASE_URL}/${encodeURIComponent(this.options.spreadsheetId)}`;
  }

  private async request(
    method: "GET" | "POST",
    url: string,
    body?: unknown,
  ): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      const outcome = await this.attempt(method, url, body);
      if (!(outcome instanceof SheetsApiError)) return outcome.body;
      if (!outcome.retryable || attempt >= this.maxAttempts) throw outcome;
      const backoff = 2 ** (attempt - 1) * 1000 + this.random() * 1000;
      await this.sleep(Math.min(backoff, MAX_BACKOFF_MS));
    }
  }

  /** One try. Returns the parsed body, or the error to throw or retry. */
  private async attempt(
    method: "GET" | "POST",
    url: string,
    body: unknown,
  ): Promise<{ body: unknown } | SheetsApiError> {
    let response: Response;
    try {
      const headers = new Headers(await this.options.authHeaders());
      if (body !== undefined) headers.set("content-type", "application/json");
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      const reason = cause instanceof Error ? cause.name : "unknown error";
      return new SheetsApiError(
        `Google Sheets could not be reached (${reason}).`,
        0,
        true,
      );
    }

    const text = await response.text();
    let json: unknown;
    try {
      json = text === "" ? {} : JSON.parse(text);
    } catch {
      json = undefined;
    }
    if (response.ok && json !== undefined) return { body: json };

    const parsed = errorResponse.safeParse(json);
    // Google's message can quote what was sent. Keep it short and blank out
    // anything long enough to be a phone number.
    const detail = (parsed.success ? (parsed.data.error.message ?? "") : "")
      .slice(0, 300)
      .replace(/\d{7,}/g, "[number]");
    const retryable = response.status === 429 || response.status >= 500;
    return new SheetsApiError(
      this.explain(response.status, detail),
      response.status,
      retryable,
    );
  }

  private explain(status: number, detail: string): string {
    const who = this.options.serviceAccountEmail ?? "the service account";
    if (status === 401) {
      return "Google rejected the service account key. Check GOOGLE_SERVICE_ACCOUNT_JSON.";
    }
    if (status === 403) {
      return `Google refused access to the sheet. Share the sheet with ${who} as Editor, and check that the Google Sheets API is enabled in the Google Cloud project.`;
    }
    if (status === 404) {
      return "Google found no spreadsheet with this ID. Check SHEET_ID.";
    }
    if (status === 429) {
      return "Google Sheets rate limit reached (60 requests a minute for one service account).";
    }
    return `Google Sheets answered ${status}${detail === "" ? "" : `: ${detail}`}`;
  }
}

/** The sheet client for a service account key and spreadsheet ID. */
export function createGoogleSheetsApi(
  serviceAccount: ServiceAccount,
  spreadsheetId: string,
): GoogleSheetsApi {
  const client = new JWT({
    email: serviceAccount.clientEmail,
    key: serviceAccount.privateKey,
    scopes: [SCOPE],
  });
  return new GoogleSheetsApi({
    spreadsheetId,
    serviceAccountEmail: serviceAccount.clientEmail,
    // The library caches the access token and renews it shortly before it expires.
    authHeaders: () => client.getRequestHeaders(),
  });
}

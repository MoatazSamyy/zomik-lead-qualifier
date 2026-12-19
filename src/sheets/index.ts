import type { AppConfig } from "@/config/env";
import { GoogleSheetSync } from "./google-sheet-sync";
import { createGoogleSheetsApi } from "./google-sheets-api";

/**
 * The sheet sync for the configured spreadsheet. Demo and live mode use the
 * same one: the demo writes to the real sheet.
 */
export function createSheetSync(google: AppConfig["google"]): GoogleSheetSync {
  return new GoogleSheetSync(
    createGoogleSheetsApi(google.serviceAccount, google.sheetId),
  );
}

export { GoogleSheetSync } from "./google-sheet-sync";
export { RpcSheetQueue, runSheetSync } from "./sync-worker";
export type { SheetQueue, SheetSyncSummary } from "./sync-worker";

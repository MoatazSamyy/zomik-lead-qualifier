import { describe, expect, it } from "vitest";
import { EnvError, loadConfig } from "./env";

const SERVICE_ACCOUNT_KEY = {
  type: "service_account",
  project_id: "zomik-test",
  client_email: "sheets-bot@zomik-test.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nFAKEKEYBODY\n-----END PRIVATE KEY-----\n",
};

const demoEnv = {
  ADMIN_PASSWORD: "correct-horse-battery",
  SUPABASE_URL: "https://abcdefghijkl.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test_value",
  GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(SERVICE_ACCOUNT_KEY),
  SHEET_ID: "1lYiDQZzkYvCQn_VvgSMvOQR-wTVpHmAY8G7A0DZR75I",
};

const liveEnv = {
  ...demoEnv,
  APP_MODE: "live",
  ANTHROPIC_API_KEY: "sk-ant-test-value",
  META_APP_SECRET: "meta-app-secret",
  META_VERIFY_TOKEN: "meta-verify-token",
  META_PAGE_ACCESS_TOKEN: "meta-page-token",
  WHATSAPP_PHONE_NUMBER_ID: "123456789012345",
  WHATSAPP_ACCESS_TOKEN: "whatsapp-token",
  WHATSAPP_OPENER_TEMPLATE: "lead_opener_ar",
  WEBSITE_FORM_SECRET: "website-form-secret",
  AGENT_PHONES_JSON: JSON.stringify({ Ahmed: "+201001234567", Mai: "+201112345678" }),
};

function problemsOf(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof EnvError) return error.problems;
    throw error;
  }
  throw new Error("expected loadConfig to throw");
}

describe("loadConfig in demo mode", () => {
  it("loads with only the demo variables and fills the defaults", () => {
    const config = loadConfig(demoEnv);
    expect(config.mode).toBe("demo");
    expect(config.live).toBeNull();
    expect(config.anthropic).toEqual({
      apiKey: undefined,
      replyModel: "claude-opus-5-5",
      extractModel: "claude-haiku-5-5",
    });
    expect(config.supabase.url).toBe("https://abcdefghijkl.supabase.co");
    expect(config.google.sheetId).toBe(demoEnv.SHEET_ID);
  });

  it("lets the model names be overridden", () => {
    const config = loadConfig({
      ...demoEnv,
      MODEL_REPLY: "claude-sonnet-5-5",
      MODEL_EXTRACT: "claude-haiku-5-5",
    });
    expect(config.anthropic.replyModel).toBe("claude-sonnet-5-5");
  });

  it("treats blank values as unset", () => {
    const config = loadConfig({ ...demoEnv, APP_MODE: "  ", MODEL_REPLY: "" });
    expect(config.mode).toBe("demo");
    expect(config.anthropic.replyModel).toBe("claude-opus-5-5");
  });

  it("reports every missing variable in one error", () => {
    expect(problemsOf({})).toEqual([
      "ADMIN_PASSWORD is required",
      "SUPABASE_URL is required",
      "SUPABASE_SERVICE_ROLE_KEY is required",
      "GOOGLE_SERVICE_ACCOUNT_JSON is required",
      "SHEET_ID is required",
    ]);
  });

  it("rejects an unknown mode", () => {
    expect(problemsOf({ ...demoEnv, APP_MODE: "staging" })).toEqual([
      'APP_MODE must be "demo" or "live"',
    ]);
  });

  it("rejects a short admin password", () => {
    expect(problemsOf({ ...demoEnv, ADMIN_PASSWORD: "short" })).toEqual([
      "ADMIN_PASSWORD must be at least 12 characters",
    ]);
  });

  it("rejects a Supabase URL that is not a URL", () => {
    expect(problemsOf({ ...demoEnv, SUPABASE_URL: "abcdefghijkl" })).toEqual([
      "SUPABASE_URL must be a URL like https://your-project-ref.supabase.co",
    ]);
  });

  it("does not need the Anthropic key locally but does on Vercel", () => {
    expect(loadConfig(demoEnv).anthropic.apiKey).toBeUndefined();
    expect(problemsOf({ ...demoEnv, VERCEL: "1" })).toEqual([
      "ANTHROPIC_API_KEY is required on Vercel",
    ]);
    const onVercel = loadConfig({
      ...demoEnv,
      VERCEL: "1",
      ANTHROPIC_API_KEY: "sk-ant-test-value",
    });
    expect(onVercel.anthropic.apiKey).toBe("sk-ant-test-value");
  });
});

describe("GOOGLE_SERVICE_ACCOUNT_JSON", () => {
  it("accepts the key file as JSON", () => {
    const { serviceAccount } = loadConfig(demoEnv).google;
    expect(serviceAccount.clientEmail).toBe(SERVICE_ACCOUNT_KEY.client_email);
    expect(serviceAccount.privateKey).toBe(SERVICE_ACCOUNT_KEY.private_key);
  });

  it("accepts the key file pretty-printed over several lines", () => {
    const pretty = JSON.stringify(SERVICE_ACCOUNT_KEY, null, 2);
    const { serviceAccount } = loadConfig({
      ...demoEnv,
      GOOGLE_SERVICE_ACCOUNT_JSON: pretty,
    }).google;
    expect(serviceAccount.privateKey).toBe(SERVICE_ACCOUNT_KEY.private_key);
  });

  it("accepts base64 of the key file", () => {
    const base64 = Buffer.from(JSON.stringify(SERVICE_ACCOUNT_KEY)).toString("base64");
    const { serviceAccount } = loadConfig({
      ...demoEnv,
      GOOGLE_SERVICE_ACCOUNT_JSON: base64,
    }).google;
    expect(serviceAccount.clientEmail).toBe(SERVICE_ACCOUNT_KEY.client_email);
    expect(serviceAccount.privateKey).toBe(SERVICE_ACCOUNT_KEY.private_key);
  });

  it("turns literal \\n in the private key back into line breaks", () => {
    const doubled = JSON.stringify({
      ...SERVICE_ACCOUNT_KEY,
      private_key: SERVICE_ACCOUNT_KEY.private_key.replace(/\n/g, "\\n"),
    });
    const { serviceAccount } = loadConfig({
      ...demoEnv,
      GOOGLE_SERVICE_ACCOUNT_JSON: doubled,
    }).google;
    expect(serviceAccount.privateKey).toBe(SERVICE_ACCOUNT_KEY.private_key);
  });

  it("rejects text that is neither JSON nor base64 JSON", () => {
    expect(
      problemsOf({ ...demoEnv, GOOGLE_SERVICE_ACCOUNT_JSON: "not-a-key-file" }),
    ).toEqual([
      "GOOGLE_SERVICE_ACCOUNT_JSON must be the service account key file as JSON, or base64 of that file",
    ]);
  });

  it("rejects JSON without the key fields", () => {
    expect(
      problemsOf({
        ...demoEnv,
        GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ type: "service_account" }),
      }),
    ).toEqual(["GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key"]);
  });
});

describe("SHEET_ID", () => {
  it("accepts the whole sheet URL and keeps the ID", () => {
    const config = loadConfig({
      ...demoEnv,
      SHEET_ID: `https://docs.google.com/spreadsheets/d/${demoEnv.SHEET_ID}/edit?gid=0#gid=0`,
    });
    expect(config.google.sheetId).toBe(demoEnv.SHEET_ID);
  });

  it("rejects a value that cannot be a spreadsheet ID", () => {
    expect(problemsOf({ ...demoEnv, SHEET_ID: "my sheet" })).toEqual([
      "SHEET_ID must be the spreadsheet ID from the sheet's URL",
    ]);
  });
});

describe("loadConfig in live mode", () => {
  it("loads the live settings", () => {
    const config = loadConfig(liveEnv);
    expect(config.mode).toBe("live");
    expect(config.live).toEqual({
      meta: {
        appSecret: "meta-app-secret",
        verifyToken: "meta-verify-token",
        pageAccessToken: "meta-page-token",
      },
      whatsapp: {
        phoneNumberId: "123456789012345",
        accessToken: "whatsapp-token",
        openerTemplate: "lead_opener_ar",
      },
      websiteFormSecret: "website-form-secret",
      agentPhones: { Ahmed: "+201001234567", Mai: "+201112345678" },
    });
  });

  it("names every live variable that is missing", () => {
    expect(problemsOf({ ...demoEnv, APP_MODE: "live" })).toEqual([
      "META_APP_SECRET is required when APP_MODE=live",
      "META_VERIFY_TOKEN is required when APP_MODE=live",
      "META_PAGE_ACCESS_TOKEN is required when APP_MODE=live",
      "WHATSAPP_PHONE_NUMBER_ID is required when APP_MODE=live",
      "WHATSAPP_ACCESS_TOKEN is required when APP_MODE=live",
      "WHATSAPP_OPENER_TEMPLATE is required when APP_MODE=live",
      "WEBSITE_FORM_SECRET is required when APP_MODE=live",
      "AGENT_PHONES_JSON is required when APP_MODE=live",
    ]);
  });

  it("does not ask for live variables in demo mode", () => {
    expect(loadConfig({ ...liveEnv, APP_MODE: "demo" }).live).toBeNull();
  });

  it("rejects agent phones that are not in international format", () => {
    expect(
      problemsOf({
        ...liveEnv,
        AGENT_PHONES_JSON: JSON.stringify({ Ahmed: "01001234567" }),
      }),
    ).toEqual([
      'AGENT_PHONES_JSON must be a JSON object of agent name to phone in international format, like {"Ahmed":"+201001234567"}',
    ]);
  });
});

describe("EnvError", () => {
  it("never puts a variable's value in the message", () => {
    const secrets = {
      ...liveEnv,
      ADMIN_PASSWORD: "tiny-pw",
      SUPABASE_URL: "secret-not-a-url",
      GOOGLE_SERVICE_ACCOUNT_JSON: "secret-not-json",
      SHEET_ID: "secret sheet",
      AGENT_PHONES_JSON: "secret-phones",
    };
    let message = "";
    try {
      loadConfig(secrets);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("Invalid environment:");
    for (const value of [
      "tiny-pw",
      "secret-not-a-url",
      "secret-not-json",
      "secret sheet",
      "secret-phones",
    ]) {
      expect(message).not.toContain(value);
    }
  });
});

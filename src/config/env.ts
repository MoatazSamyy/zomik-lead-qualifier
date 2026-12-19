import { z } from "zod";

export const APP_MODES = ["demo", "live"] as const;
export type AppMode = (typeof APP_MODES)[number];

export const MIN_ADMIN_PASSWORD_LENGTH = 12;

export interface ServiceAccount {
  clientEmail: string;
  privateKey: string;
}

export interface LiveConfig {
  meta: { appSecret: string; verifyToken: string; pageAccessToken: string };
  whatsapp: {
    phoneNumberId: string;
    accessToken: string;
    openerTemplate: string;
  };
  websiteFormSecret: string;
  /** Agent name, exactly as in the sheet's Lists tab, to E.164 phone. */
  agentPhones: Record<string, string>;
}

export interface AppConfig {
  mode: AppMode;
  adminPassword: string;
  anthropic: {
    /** Undefined on a machine signed in with `ant auth login`; the SDK finds that sign-in itself. */
    apiKey: string | undefined;
    replyModel: string;
    extractModel: string;
  };
  supabase: { url: string; serviceRoleKey: string };
  google: { serviceAccount: ServiceAccount; sheetId: string };
  /** Present only when mode is "live". */
  live: LiveConfig | null;
}

/** Thrown with every problem at once. Messages name variables, never their values. */
export class EnvError extends Error {
  constructor(readonly problems: string[]) {
    super(
      `Invalid environment:\n${problems.map((p) => `- ${p}`).join("\n")}`,
    );
    this.name = "EnvError";
  }
}

const LIVE_KEYS = [
  "META_APP_SECRET",
  "META_VERIFY_TOKEN",
  "META_PAGE_ACCESS_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "WHATSAPP_ACCESS_TOKEN",
  "WHATSAPP_OPENER_TEMPLATE",
  "WEBSITE_FORM_SECRET",
  "AGENT_PHONES_JSON",
] as const;

const ENV_KEYS = [
  "APP_MODE",
  "ADMIN_PASSWORD",
  "ANTHROPIC_API_KEY",
  "MODEL_REPLY",
  "MODEL_EXTRACT",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "GOOGLE_SERVICE_ACCOUNT_JSON",
  "SHEET_ID",
  ...LIVE_KEYS,
] as const;

type EnvKey = (typeof ENV_KEYS)[number];

/** Parses a JSON object given either as JSON text or as base64 of that text. */
function parseJsonObject(raw: string): unknown {
  for (const candidate of [raw, Buffer.from(raw, "base64").toString("utf8")]) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (typeof value === "object" && value !== null) return value;
    } catch {
      // Not JSON in this form; try the next one.
    }
  }
  return undefined;
}

const serviceAccountKeySchema = z.object({
  client_email: z.email(),
  private_key: z.string().min(1),
});

/**
 * Reads a service account key given as the key file's JSON or as base64 of
 * it. Returns "unreadable" when it is neither, "incomplete" when the JSON
 * lacks client_email or private_key.
 */
export function parseServiceAccount(
  raw: string,
): ServiceAccount | "unreadable" | "incomplete" {
  const json = parseJsonObject(raw.trim());
  if (json === undefined) return "unreadable";
  const key = serviceAccountKeySchema.safeParse(json);
  if (!key.success) return "incomplete";
  return {
    clientEmail: key.data.client_email,
    // A key pasted with doubled backslashes arrives with literal "\n".
    privateKey: key.data.private_key.replace(/\\n/g, "\n"),
  };
}

/** The spreadsheet ID from an ID or a whole sheet URL. Null when it is neither. */
export function parseSheetId(raw: string): string | null {
  const id = /\/d\/([A-Za-z0-9_-]+)/.exec(raw)?.[1] ?? raw.trim();
  return /^[A-Za-z0-9_-]{20,}$/.test(id) ? id : null;
}

const agentPhonesSchema = z.record(
  z.string().min(1),
  z.string().regex(/^\+[1-9]\d{7,14}$/),
);

const required = () => z.string({ error: "is required" });

const envSchema = z.object({
  APP_MODE: z
    .enum(APP_MODES, { error: 'must be "demo" or "live"' })
    .default("demo"),
  ADMIN_PASSWORD: required().min(MIN_ADMIN_PASSWORD_LENGTH, {
    error: `must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`,
  }),
  ANTHROPIC_API_KEY: z.string().optional(),
  MODEL_REPLY: z.string().default("claude-opus-5-5"),
  MODEL_EXTRACT: z.string().default("claude-haiku-5-5"),
  SUPABASE_URL: z.url({
    protocol: /^https?$/,
    error: (issue) =>
      issue.input === undefined
        ? "is required"
        : "must be a URL like https://your-project-ref.supabase.co",
  }),
  SUPABASE_SERVICE_ROLE_KEY: required(),
  GOOGLE_SERVICE_ACCOUNT_JSON: required().transform(
    (raw, ctx): ServiceAccount => {
      const account = parseServiceAccount(raw);
      if (typeof account === "string") {
        ctx.issues.push({
          code: "custom",
          message:
            account === "unreadable"
              ? "must be the service account key file as JSON, or base64 of that file"
              : "is missing client_email or private_key",
          input: raw,
        });
        return z.NEVER;
      }
      return account;
    },
  ),
  SHEET_ID: required().transform((raw, ctx): string => {
    // The whole sheet URL is accepted too; people paste it.
    const id = parseSheetId(raw);
    if (id === null) {
      ctx.issues.push({
        code: "custom",
        message: "must be the spreadsheet ID from the sheet's URL",
        input: raw,
      });
      return z.NEVER;
    }
    return id;
  }),
  META_APP_SECRET: z.string().optional(),
  META_VERIFY_TOKEN: z.string().optional(),
  META_PAGE_ACCESS_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  WHATSAPP_OPENER_TEMPLATE: z.string().optional(),
  WEBSITE_FORM_SECRET: z.string().optional(),
  AGENT_PHONES_JSON: z
    .string()
    .transform((raw, ctx): Record<string, string> => {
      const phones = agentPhonesSchema.safeParse(parseJsonObject(raw));
      if (!phones.success) {
        ctx.issues.push({
          code: "custom",
          message:
            'must be a JSON object of agent name to phone in international format, like {"Ahmed":"+201001234567"}',
          input: raw,
        });
        return z.NEVER;
      }
      return phones.data;
    })
    .optional(),
});

/** Keeps the variables this app reads and treats blank values as unset. */
function pickEnv(
  source: Record<string, string | undefined>,
): Partial<Record<EnvKey, string>> {
  const picked: Partial<Record<EnvKey, string>> = {};
  for (const key of ENV_KEYS) {
    const value = source[key]?.trim();
    if (value) picked[key] = value;
  }
  return picked;
}

/**
 * Validates the environment and returns typed config.
 * Throws EnvError listing every problem, so one run shows all that is missing.
 */
export function loadConfig(
  source: Record<string, string | undefined> = process.env,
): AppConfig {
  const input = pickEnv(source);
  const parsed = envSchema.safeParse(input);
  const problems: string[] = [];

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.push(`${String(issue.path[0] ?? "environment")} ${issue.message}`);
    }
  }
  if (input.APP_MODE === "live") {
    for (const key of LIVE_KEYS) {
      if (input[key] === undefined) {
        problems.push(`${key} is required when APP_MODE=live`);
      }
    }
  }
  // A Vercel deployment has no local sign-in to fall back on.
  if (source.VERCEL && input.ANTHROPIC_API_KEY === undefined) {
    problems.push("ANTHROPIC_API_KEY is required on Vercel");
  }
  if (!parsed.success || problems.length > 0) throw new EnvError(problems);

  const env = parsed.data;
  return {
    mode: env.APP_MODE,
    adminPassword: env.ADMIN_PASSWORD,
    anthropic: {
      apiKey: env.ANTHROPIC_API_KEY,
      replyModel: env.MODEL_REPLY,
      extractModel: env.MODEL_EXTRACT,
    },
    supabase: {
      url: env.SUPABASE_URL,
      serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    },
    google: {
      serviceAccount: env.GOOGLE_SERVICE_ACCOUNT_JSON,
      sheetId: env.SHEET_ID,
    },
    live:
      env.APP_MODE === "live"
        ? {
            // The live check above guarantees these are set.
            meta: {
              appSecret: env.META_APP_SECRET!,
              verifyToken: env.META_VERIFY_TOKEN!,
              pageAccessToken: env.META_PAGE_ACCESS_TOKEN!,
            },
            whatsapp: {
              phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID!,
              accessToken: env.WHATSAPP_ACCESS_TOKEN!,
              openerTemplate: env.WHATSAPP_OPENER_TEMPLATE!,
            },
            websiteFormSecret: env.WEBSITE_FORM_SECRET!,
            agentPhones: env.AGENT_PHONES_JSON!,
          }
        : null,
  };
}

let cached: AppConfig | undefined;

/**
 * The app's config, validated on first use.
 * It is not validated at import time, so `next build` works without secrets.
 */
export function getConfig(): AppConfig {
  cached ??= loadConfig();
  return cached;
}

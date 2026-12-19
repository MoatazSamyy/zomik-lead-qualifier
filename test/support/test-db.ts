import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS_DIR = path.join(process.cwd(), "supabase", "migrations");

/**
 * What a hosted Supabase project already has before any migration runs: the
 * three API roles, and default grants that hand them everything created in
 * the public schema. The migrations must be correct on top of this.
 */
const SUPABASE_BASELINE = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public
    grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public
    grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public
    grant all on functions to anon, authenticated, service_role;
`;

export const TABLES = [
  "agents",
  "leads",
  "conversations",
  "messages",
  "events",
  "webhook_events",
  "alerts",
  "jobs",
  "app_locks",
] as const;

/** An in-memory Postgres with every migration applied, in file-name order. */
export async function createTestDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SUPABASE_BASELINE);
  for (const file of readdirSync(MIGRATIONS_DIR).sort()) {
    if (!file.endsWith(".sql")) continue;
    await db.exec(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
  }
  return db;
}

/** Empties every table and restarts the Lead ID counters. */
export async function resetData(db: PGlite): Promise<void> {
  await db.exec(`
    truncate ${TABLES.map((t) => `public.${t}`).join(", ")} restart identity cascade;
    alter sequence public.lead_code_live_seq restart;
    alter sequence public.lead_code_sim_seq restart;
    alter sequence public.agent_assignment_seq restart;
  `);
}

/** Runs fn as one of the Supabase API roles, then switches back. */
export async function asRole<T>(
  db: PGlite,
  role: "anon" | "authenticated" | "service_role",
  fn: () => Promise<T>,
): Promise<T> {
  await db.exec(`set role ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
  }
}

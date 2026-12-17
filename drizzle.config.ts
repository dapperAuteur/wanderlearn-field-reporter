import type { Config } from "drizzle-kit";
import { config as loadEnv } from "dotenv";

// `npm run db:migrate:prod` sets DRIZZLE_AMBIENT_ENV=1: the target then comes only from the
// shell or the CI job (.github/workflows/migrate-production.yml maps the NEON_DIRECT_URL secret
// onto STORAGE_DATABASE_URL_UNPOOLED), never from an env file, so a forgotten export fails
// instead of migrating whatever `.env.local` points at. See docs/01-operations.md.
const ambientOnly = process.env.DRIZZLE_AMBIENT_ENV === "1";

// drizzle-kit runs outside the Next.js runtime, so it only sees what `dotenv`
// loads. Load `.env.local` first (Next's machine-local convention), then `.env`.
if (!ambientOnly) {
  loadEnv({ path: ".env.local", quiet: true });
  loadEnv({ quiet: true });
}

// Migrations run over the direct (unpooled) connection — DDL through a Neon
// transaction pooler is unreliable — and fall back to the pooled URL. The Neon
// Vercel-Marketplace integration injects both as STORAGE_-prefixed vars.
// `drizzle-kit generate` diffs the schema offline and never connects, so the
// `?? ""` keeps it runnable before a database has been provisioned.
function migrationUrl(): string {
  if (ambientOnly) {
    const direct = process.env.STORAGE_DATABASE_URL_UNPOOLED;
    if (!direct) {
      throw new Error(
        "db:migrate:prod reads STORAGE_DATABASE_URL_UNPOOLED from the environment only. " +
          "Export the Neon direct string first; see docs/01-operations.md, Production migrations.",
      );
    }
    return direct;
  }
  return (
    process.env.STORAGE_DATABASE_URL_UNPOOLED ??
    process.env.STORAGE_DATABASE_URL ??
    ""
  );
}

export default {
  schema: "./src/db/schema.ts",
  out: "./src/db/migrations",
  dialect: "postgresql",
  dbCredentials: {
    url: migrationUrl(),
  },
} satisfies Config;

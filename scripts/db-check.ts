/**
 * Sanity-check the database: `npx tsx scripts/db-check.ts`
 * Prints the Postgres version, confirms pgvector is installed, and lists tables.
 */
import { config } from "dotenv";
import { neon } from "@neondatabase/serverless";

config({ path: ".env.local", quiet: true });

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is missing (expected in .env.local)");
  const sql = neon(url);

  const [{ version }] = (await sql`select version()`) as { version: string }[];
  console.log(`Postgres: ${version}`);

  const ext = (await sql`select extversion from pg_extension where extname = 'vector'`) as {
    extversion: string;
  }[];
  if (ext.length === 0) {
    console.error("vector extension: NOT INSTALLED");
    process.exitCode = 1;
  } else {
    console.log(`vector extension: installed (v${ext[0].extversion})`);
  }

  const tables = (await sql`
    select table_schema, table_name from information_schema.tables
    where table_type = 'BASE TABLE' and table_schema in ('public', 'drizzle')
    order by table_schema, table_name`) as { table_schema: string; table_name: string }[];
  console.log(`Tables (${tables.length}):`);
  for (const t of tables) console.log(`  ${t.table_schema}.${t.table_name}`);
}

main().catch((err: unknown) => {
  // Print only the message; never dump the connection string.
  console.error("db-check failed:", err instanceof Error ? err.message : "unknown error");
  process.exit(1);
});

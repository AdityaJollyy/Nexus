import { neon } from "@neondatabase/serverless";
import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import { env } from "@/lib/env";
import * as schema from "./schema";

export type Db = NeonHttpDatabase<typeof schema>;

let instance: Db | undefined;

/** Lazily created so importing this module never touches env at build time. */
export function getDb(): Db {
  instance ??= drizzle({ client: neon(env.DATABASE_URL), schema });
  return instance;
}

export { schema };

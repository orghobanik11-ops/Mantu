import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";

export function createDatabase(databaseUrl: string) {
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const sql: NeonQueryFunction<false, false> = neon(databaseUrl);
  const db = drizzle(sql);
  return { sql, db };
}

export async function checkDatabase(databaseUrl: string) {
  const { sql } = createDatabase(databaseUrl);
  const rows = await sql`select current_database() as database, current_user as role, now() as checked_at`;
  return rows[0];
}

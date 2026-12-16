import "server-only";
import { neon } from "@neondatabase/serverless";

const connectionString = process.env.DATABASE_URL_READONLY;

if (!connectionString) {
  throw new Error(
    "DATABASE_URL_READONLY is not set. Add it to web/.env.local (local) or Vercel Environment Variables (prod)."
  );
}

export const sql = neon(connectionString);
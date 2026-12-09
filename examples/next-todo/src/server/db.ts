import "server-only";
import { getDb } from "@/kit/db";
import { env } from "./env";
import { schema } from "./schema";

export const db = getDb({ url: env.DATABASE_URL, schema });

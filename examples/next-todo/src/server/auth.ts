import "server-only";
import { createAuth } from "@/kit/auth";
import { db } from "./db";
import { env } from "./env";

export const auth = createAuth({ db, secret: env.BETTER_AUTH_SECRET, baseURL: env.BETTER_AUTH_URL });

import "server-only";
import { z } from "zod";
import { createEnv } from "@/kit/validation";

export const env = createEnv(
  z.object({
    DATABASE_URL: z.url(),
    BETTER_AUTH_SECRET: z.string().min(32, "32자 이상이어야 합니다"),
    BETTER_AUTH_URL: z.url(),
  }),
);

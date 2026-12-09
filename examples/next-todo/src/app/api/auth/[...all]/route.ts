import { authRouteHandlers } from "@/kit/auth/next";
import { auth } from "@/server/auth";

export const { GET, POST } = authRouteHandlers(auth);

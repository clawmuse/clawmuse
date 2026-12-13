import { z } from "zod";

export const routeSchema = z
  .object({
    store: z.literal("claude-cli"),
    configDir: z.string().min(1).optional(),
    binary: z.string().min(1).optional(),
  })
  .strict();

export const inputSchema = z
  .object({
    route: routeSchema,
    accountKey: z.string().min(1).optional(),
  })
  .strict();

export type Route = z.infer<typeof routeSchema>;
export type UsageInput = z.infer<typeof inputSchema>;

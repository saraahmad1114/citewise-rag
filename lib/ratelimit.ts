// Per-IP and daily limits, counted in Postgres so they hold across serverless instances.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export type Limit = { name: string; limit: number; windowSeconds: number };

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

export const CHAT_PER_IP: Limit = { name: "chat:ip", limit: num(process.env.RATE_LIMIT_PER_IP, 20), windowSeconds: 600 };
export const CHAT_DAILY: Limit = { name: "chat:day", limit: num(process.env.DAILY_CHAT_LIMIT, 300), windowSeconds: 86_400 };
export const ESCALATE_PER_IP: Limit = { name: "escalate:ip", limit: 5, windowSeconds: 3600 };

/** First address in x-forwarded-for (set by Vercel), else x-real-ip. */
export function clientIp(headers: Headers): string {
  const fwd = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return fwd || headers.get("x-real-ip")?.trim() || "unknown";
}

/** RATE_LIMIT_PREFIX keeps CI eval runs from using up the live site's counters. */
export function limitKey(limit: Limit, ip?: string): string {
  const name = `${process.env.RATE_LIMIT_PREFIX ?? ""}${limit.name}`;
  if (ip === undefined) return name;
  return `${name}:${createHash("sha256").update(ip).digest("hex").slice(0, 32)}`;
}

/** True if the request may go ahead. Fails open (and logs) if the counter can't be reached. */
export async function allow(supabase: SupabaseClient, limit: Limit, ip?: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("hit_rate_limit", {
    p_key: limitKey(limit, ip),
    p_limit: limit.limit,
    p_window_seconds: limit.windowSeconds,
  });
  if (error) {
    console.error("rate limit check failed", error.message);
    return true;
  }
  return data === true;
}

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/** Service-role client for route handlers. Call inside a handler, never at module load. */
export function serverClient(): SupabaseClient {
  return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  });
}

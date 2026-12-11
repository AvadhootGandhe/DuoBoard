import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

let supabaseClient: ReturnType<typeof createClient> | null = null;
if (supabaseUrl && supabaseAnonKey && !supabaseAnonKey.startsWith("sb_secret_")) {
  try {
    const parsedUrl = new URL(supabaseUrl);
    if (parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:") {
      supabaseClient = createClient(supabaseUrl, supabaseAnonKey);
    }
  } catch {
    supabaseClient = null;
  }
}

export const isSupabaseConfigured = Boolean(supabaseClient);
export const supabase = supabaseClient;

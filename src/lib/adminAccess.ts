import { useEffect, useState } from "react";
import { supabase } from "./supabase";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;

/**
 * Whether to show admin links. Asks the server, which holds the only allowlist
 * (ADMIN_LINE_IDS), so there is no second copy to keep in step in the frontend.
 * UI only: every admin endpoint checks again. Any failure means "not admin".
 */
export function useIsAdmin(): boolean {
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    if (!supabase || !SUPABASE_URL) return;
    let alive = true;
    const check = async (token: string) => {
      try {
        const res = await fetch(`${SUPABASE_URL}/functions/v1/qa-admin`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "check" }),
        });
        const out = res.ok ? await res.json() : null;
        if (alive) setIsAdmin(out?.admin === true);
      } catch {
        /* offline — leave the links hidden */
      }
    };
    // The dashboard can mount before the LINE sign-in has produced a session, so
    // wait for one. INITIAL_SESSION covers the case where it already exists.
    let checkedUser: string | null = null;
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      const id = session?.user.id ?? null;
      if (id === checkedUser) return;
      checkedUser = id;
      if (session) void check(session.access_token);
      else setIsAdmin(false);
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);
  return isAdmin;
}

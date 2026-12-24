import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { supportAdmin } from "./support";

export interface AdminStatus {
  isAdmin: boolean;
  /** Support conversations nobody has answered yet. */
  waiting: number;
}

const NOT_ADMIN: AdminStatus = { isAdmin: false, waiting: 0 };

/**
 * Whether to show admin links. Asks the server, which holds the only allowlist
 * (ADMIN_LINE_IDS), so there is no second copy to keep in step in the frontend.
 * UI only: every admin endpoint checks again. Any failure means "not admin".
 */
export function useAdminStatus(): AdminStatus {
  const [status, setStatus] = useState(NOT_ADMIN);
  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    // The dashboard can mount before the LINE sign-in has produced a session, so
    // wait for one. INITIAL_SESSION covers the case where it already exists.
    let checkedUser: string | null = null;
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      const id = session?.user.id ?? null;
      if (id === checkedUser) return;
      checkedUser = id;
      if (!session) return setStatus(NOT_ADMIN);
      supportAdmin<{ admin: boolean; waiting: number }>({ action: "check" }, session.access_token)
        .then((r) => alive && setStatus({ isAdmin: r.admin === true, waiting: r.waiting ?? 0 }))
        .catch(() => alive && setStatus(NOT_ADMIN));
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);
  return status;
}

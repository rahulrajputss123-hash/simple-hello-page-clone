import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Session } from "@supabase/supabase-js";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { getDeviceId } from "@/lib/ads";
import { ensureProfile } from "@/lib/coinquest.functions";
import { safeStorage } from "@/lib/safe-storage";

export type Profile = Tables<"profiles">;

type AuthValue = {
  session: Session | null;
  loading: boolean;
  profile: Profile | null;
  profileLoading: boolean;
  isAdmin: boolean;
  roles: Array<"admin" | "finance" | "support" | "user">;
};

/** Exported so preview routes can mount real screens with a mock session. */
export const AuthContext = createContext<AuthValue>({
  session: null,
  loading: true,
  profile: null,
  profileLoading: false,
  isAdmin: false,
  roles: [],
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();

  useEffect(() => {
    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      setSession(next);
      setLoading(false);
      if (event === "SIGNED_IN" || event === "USER_UPDATED") {
        // Invalidate profile and roles on auth changes
        queryClient.invalidateQueries({ queryKey: ["profile"] });
        queryClient.invalidateQueries({ queryKey: ["roles"] });
      }
      if (event === "SIGNED_OUT") queryClient.clear();
    });
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    return () => sub.subscription.unsubscribe();
  }, [queryClient]);

  const userId = session?.user.id;

  const profileQuery = useQuery({
    queryKey: ["profile", userId],
    enabled: Boolean(userId),
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("*").eq("id", userId!).maybeSingle();
      if (data) return data;
      // First sign-in: create the profile row (wallet, referral code, device id).
      const referralCode =
        typeof window !== "undefined"
          ? (safeStorage.getItem("coinquest.ref") ?? undefined)
          : undefined;
      const taskReferralCode =
        typeof window !== "undefined"
          ? (safeStorage.getItem("coinquest.tref") ?? undefined)
          : undefined;
      
      // Get IP address for VPN check (best effort)
      let ipAddress: string | undefined;
      try {
        const response = await fetch("https://api.ipify.org?format=json");
        const ipData = await response.json();
        ipAddress = ipData.ip;
      } catch {
        // Ignore errors, IP is optional
      }
      
      return (await ensureProfile({
        data: { 
          deviceId: getDeviceId(), 
          ...(referralCode ? { referralCode } : {}),
          ...(taskReferralCode ? { taskReferralCode } : {}),
          ...(ipAddress ? { ipAddress } : {}),
        },
      })) as Profile;
    },
  });

  const rolesQuery = useQuery({
    queryKey: ["roles", userId],
    enabled: Boolean(userId),
    queryFn: async () => {
      const { data } = await supabase.from("user_roles").select("role").eq("user_id", userId!);
      return data ?? [];
    },
  });

  const rolesList = (rolesQuery.data ?? []).map((r) => r.role as "admin" | "finance" | "support" | "user");

  return (
    <AuthContext.Provider
      value={{
        session,
        loading,
        profile: profileQuery.data ?? null,
        profileLoading: profileQuery.isLoading,
        isAdmin: rolesList.includes("admin"),
        roles: rolesList,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}

export async function signOutEverywhere(queryClient: ReturnType<typeof useQueryClient>) {
  await queryClient.cancelQueries();
  queryClient.clear();
  await supabase.auth.signOut();
}

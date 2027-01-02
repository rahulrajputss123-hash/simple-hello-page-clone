/**
 * Surveys Home Feed Server Functions
 * 
 * Fetch surveys for display on the home page (no quest context).
 */

import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { withServerTiming } from "@/lib/server-timing-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ttlCache } from "@/lib/ttl-cache.server";

const getSurveyPricing = ttlCache(300_000, async () => {
  const [{ data: exchangeRate }, { data: providers }] = await Promise.all([
    supabaseAdmin.from("app_settings").select("value").eq("key", "exchange_rate").maybeSingle(),
    supabaseAdmin
      .from("sdk_offerwall_providers")
      .select("slug, reward_multiplier")
      .in("slug", ["cpxresearch", "theoremreach", "timewall", "rapidoreach"]),
  ]);
  return { exchangeRate, providers };
});

/**
 * Fetch surveys for home page display.
 * Includes all enabled networks, converted to coins with exchange rate.
 */
export const fetchSurveysList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(
    withServerTiming("fetchSurveysList", async ({ context }) => {
      const { getRequest } = await import("@tanstack/react-start/server");
      const { detectIpFromRequest, detectCountryFromRequest } = await import("../offers/geo.server");
      const { fetchSurveyFeed: fetchSurveyFeedImpl, getSurveySettings } = await import(
        "./survey-feed.server"
      );

      // Check if surveys section is enabled
      const settings = await getSurveySettings();
      if (!settings.sectionEnabled) {
        return {
          surveys: [],
          networks: [],
        };
      }

      // Extract IP and country
      const request = getRequest();
      const ip = detectIpFromRequest();
      const countryCode = detectCountryFromRequest();
      const userAgent = request?.headers?.get("user-agent") || "Mozilla/5.0";
      // Vercel geo header (URL-encoded). RapidoReach needs the city; others ignore it.
      const rawCity = request?.headers?.get("x-vercel-ip-city") ?? "";
      let city: string | undefined;
      try {
        city = rawCity ? decodeURIComponent(rawCity).trim() || undefined : undefined;
      } catch {
        city = undefined;
      }

      if (!ip || !countryCode) {
        return {
          surveys: [],
          networks: [
            {
              network: "system",
              ok: false,
              count: 0,
              reason: "Unable to determine location",
            },
          ],
        };
      }

      // Get exchange rate and provider settings
      // Cached 5 min per instance (admin-edited, identical for every user).
      const { exchangeRate, providers } = await getSurveyPricing();

      // 1000 coins = $1 (app_settings "exchange_rate" can override).
      const rate = Number(exchangeRate?.value ?? 1000);
      const multiplierBySlug = new Map(
        (providers ?? []).map((p: any) => [p.slug, p.reward_multiplier ?? 0.8]),
      );

      // Fetch user survey profile
      const { data: profileData } = await supabaseAdmin
        .from("user_survey_profiles")
        .select("birth_date, gender, postal_code, country_code, updated_at")
        .eq("user_id", context.userId)
        .maybeSingle();

      const profile = profileData
        ? {
            birthDate: profileData.birth_date,
            age: profileData.birth_date
              ? (() => {
                  const birth = new Date(profileData.birth_date);
                  const today = new Date();
                  let age = today.getFullYear() - birth.getFullYear();
                  const monthDiff = today.getMonth() - birth.getMonth();
                  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
                    age--;
                  }
                  return age;
                })()
              : 0,
            gender: profileData.gender as "male" | "female",
            postalCode: profileData.postal_code || undefined,
            countryCode: profileData.country_code,
            updatedAt: profileData.updated_at,
          }
        : null;

      // Determine which networks to fetch based on settings
      const allowedNetworks: ("cpxresearch" | "theoremreach" | "timewall" | "rapidoreach")[] = [];
      if (settings.cpxEnabled) allowedNetworks.push("cpxresearch");
      if (settings.theoremreachEnabled) allowedNetworks.push("theoremreach");
      if (settings.timewallEnabled) allowedNetworks.push("timewall");
      if (settings.rapidoreachEnabled) allowedNetworks.push("rapidoreach");

      // Fetch surveys
      const result = await fetchSurveyFeedImpl({
        userId: context.userId,
        sessionId: "home", // Not tied to a quest session
        ip,
        countryCode,
        userAgent,
        city,
        allowedNetworks,
        profile,
      });

      // Separate CPX and TheoremReach surveys, convert to coins
      const cpxSurveys = result.surveys
        .filter((s) => s.network === "cpxresearch")
        .map((s) => {
          const multiplier = multiplierBySlug.get("cpxresearch") ?? 0.8;
          const coins = Math.round(s.payoutUsd * rate * multiplier);
          return {
            id: s.id,
            network: s.network,
            title: `${s.loi} min survey`,
            payoutCoins: coins,
            payoutUsd: s.payoutUsd,
            loi: s.loi,
            rating: s.rating,
            conversionRate: s.conversionRate,
            entryLink: s.entryLink,
          };
        });

      const theoremreachSurveys = result.surveys
        .filter((s) => s.network === "theoremreach")
        .map((s) => {
          // s.payoutUsd already includes the provider multiplier (CPI x multiplier).
          const coins = Math.round(s.payoutUsd * rate);
          return {
            id: s.id,
            network: s.network,
            title: `${s.loi} min survey`,
            payoutCoins: coins,
            payoutUsd: s.payoutUsd,
            loi: s.loi,
            rating: s.rating,
            conversionRate: s.conversionRate,
            entryLink: s.entryLink,
          };
        });

      const rapidoreachSurveys = result.surveys
        .filter((s) => s.network === "rapidoreach")
        .map((s) => {
          const multiplier = multiplierBySlug.get("rapidoreach") ?? 0.8;
          return {
            id: s.id,
            network: s.network,
            title: `${s.loi} min survey`,
            // s.payoutUsd already includes the provider multiplier (CPI x multiplier)
            payoutCoins: Math.round(s.payoutUsd * rate),
            payoutUsd: s.payoutUsd,
            loi: s.loi,
            rating: s.rating,
            conversionRate: s.conversionRate,
            entryLink: s.entryLink,
            _multiplier: multiplier,
          };
        })
        .map(({ _multiplier, ...card }) => card);
      // TimeWall Survey API: s.payoutUsd already includes the provider multiplier.
      const timewallSurveys = result.surveys
        .filter((s) => s.network === "timewall")
        .map((s) => ({
          id: s.id,
          network: s.network,
          title: s.title,
          payoutCoins: Math.round(s.payoutUsd * rate),
          payoutUsd: s.payoutUsd,
          loi: s.loi,
          rating: s.rating,
          conversionRate: s.conversionRate,
          entryLink: s.entryLink,
          ...(s.isProfile ? { isProfile: true } : {}),
        }));

      // Mix surveys based on performance score
      // Score = (conversion × 0.6) + (rating × 20 × 0.3) + (payout × 10 × 0.1)
      const allSurveys = [...cpxSurveys, ...theoremreachSurveys, ...rapidoreachSurveys, ...timewallSurveys];
      
      allSurveys.sort((a, b) => {
        const scoreA = 
          (a.conversionRate || 0) * 0.6 + 
          (a.rating || 0) * 20 * 0.3 + 
          (a.payoutUsd || 0) * 10 * 0.1;
        
        const scoreB = 
          (b.conversionRate || 0) * 0.6 + 
          (b.rating || 0) * 20 * 0.3 + 
          (b.payoutUsd || 0) * 10 * 0.1;
        
        return scoreB - scoreA; // Highest score first
      });

      // The "complete your profile" card goes first: with payout 0 the sort put it at the very end.
      allSurveys.sort((a, b) => Number("isProfile" in b) - Number("isProfile" in a));

      return {
        surveys: allSurveys,
        networks: result.networks,
      };
    }),
  );

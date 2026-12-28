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

      const rate = Number(exchangeRate?.value ?? 100);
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
          const multiplier = multiplierBySlug.get("theoremreach") ?? 0.8;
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
      // Mix surveys based on performance score
      // Score = (conversion × 0.6) + (rating × 20 × 0.3) + (payout × 10 × 0.1)
      const allSurveys = [...cpxSurveys, ...theoremreachSurveys, ...rapidoreachSurveys];
      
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

      // Insert Timewall cards at position 5 (0-indexed = 4)
      const surveysWithTimewall = [...allSurveys];
      
      if (settings.timewallEnabled && allSurveys.length >= 4) {
        const { data: timewallProvider } = await supabaseAdmin
          .from("sdk_offerwall_providers")
          .select("app_id")
          .eq("slug", "timewall")
          .maybeSingle();

        if (timewallProvider?.app_id) {
          const timewallUrl = `https://timewall.io/users/login?oid=${timewallProvider.app_id}&uid=${encodeURIComponent(context.userId)}`;
          
          // Create 6 Timewall cards with varied coins, time, and ratings
          const timewallCards = [
            {
              id: "timewall-wall-1",
              network: "timewall" as const,
              title: "Timewall Surveys",
              payoutCoins: 80,
              payoutUsd: 0.80,
              loi: 8,
              rating: 4.5,
              conversionRate: 0.75,
              entryLink: timewallUrl,
            },
            {
              id: "timewall-wall-2",
              network: "timewall" as const,
              title: "Timewall Surveys",
              payoutCoins: 120,
              payoutUsd: 1.20,
              loi: 12,
              rating: 4.2,
              conversionRate: 0.68,
              entryLink: timewallUrl,
            },
            {
              id: "timewall-wall-3",
              network: "timewall" as const,
              title: "Timewall Surveys",
              payoutCoins: 50,
              payoutUsd: 0.50,
              loi: 5,
              rating: 4.7,
              conversionRate: 0.82,
              entryLink: timewallUrl,
            },
            {
              id: "timewall-wall-4",
              network: "timewall" as const,
              title: "Timewall Surveys",
              payoutCoins: 200,
              payoutUsd: 2.00,
              loi: 20,
              rating: 4.0,
              conversionRate: 0.60,
              entryLink: timewallUrl,
            },
            {
              id: "timewall-wall-5",
              network: "timewall" as const,
              title: "Timewall Surveys",
              payoutCoins: 150,
              payoutUsd: 1.50,
              loi: 15,
              rating: 4.3,
              conversionRate: 0.70,
              entryLink: timewallUrl,
            },
            {
              id: "timewall-wall-6",
              network: "timewall" as const,
              title: "Timewall Surveys",
              payoutCoins: 100,
              payoutUsd: 1.00,
              loi: 10,
              rating: 4.6,
              conversionRate: 0.78,
              entryLink: timewallUrl,
            },
          ];
          
          // Insert at position 5 (after 4th survey)
          surveysWithTimewall.splice(4, 0, ...timewallCards);
        }
      }

      return {
        surveys: surveysWithTimewall,
        networks: result.networks,
      };
    }),
  );

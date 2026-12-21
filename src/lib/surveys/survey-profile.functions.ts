/**
 * Survey Profile Server Functions
 * 
 * Handle demographic profile data for survey targeting.
 */

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { withServerTiming } from "@/lib/server-timing-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { validatePostalCode } from "./postal-code";

const surveyProfileSchema = z.object({
  birthDate: z.string().refine((date) => {
    const d = new Date(date);
    if (isNaN(d.getTime())) {
      return false;
    }
    const now = new Date();
    let age = now.getFullYear() - d.getFullYear();
    const monthDiff = now.getMonth() - d.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < d.getDate())) {
      age--;
    }
    return age >= 13 && age <= 100;
  }, "Age must be between 13 and 100 years"),
  gender: z.enum(["male", "female"]),
  postalCode: z.string().trim().min(1).max(20).optional(),
  countryCode: z
    .string()
    .trim()
    .length(2)
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, "Must be ISO 3166-1 alpha-2 code"),
});

export type SurveyProfile = z.infer<typeof surveyProfileSchema>;

/**
 * Calculate age from birth date.
 */
function calculateAge(birthDate: Date): number {
  const today = new Date();
  let age = today.getFullYear() - birthDate.getFullYear();
  const monthDiff = today.getMonth() - birthDate.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
    age--;
  }
  return age;
}

/**
 * Get the user's survey profile (if it exists).
 */
export const getSurveyProfile = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(
    withServerTiming("getSurveyProfile", async ({ context }) => {
      const { data, error } = await supabaseAdmin
        .from("user_survey_profiles")
        .select("birth_date, gender, postal_code, country_code, updated_at")
        .eq("user_id", context.userId)
        .maybeSingle();

      if (error) throw error;
      if (!data) return null;

      const birthDate = data.birth_date ? new Date(data.birth_date) : null;

      return {
        birthDate: data.birth_date,
        age: birthDate ? calculateAge(birthDate) : null,
        gender: data.gender as "male" | "female",
        postalCode: data.postal_code || undefined,
        countryCode: data.country_code,
        updatedAt: data.updated_at,
      };
    }),
  );

/**
 * Save or update the user's survey profile.
 */
export const saveSurveyProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => {
    try {
      return surveyProfileSchema.parse(input);
    } catch (error) {
      if (error instanceof z.ZodError) {
        const firstError = error.errors[0];
        const field = firstError.path.join(".");
        const message = firstError.message;
        throw new Error(`${field}: ${message}`);
      }
      throw error;
    }
  })
  .handler(
    withServerTiming("saveSurveyProfile", async ({ data, context }) => {
      // Validate postal code format if provided
      if (data.postalCode && !validatePostalCode(data.postalCode, data.countryCode)) {
        throw new Error(`Invalid postal code format for ${data.countryCode}`);
      }

      // Upsert profile
      const { error } = await supabaseAdmin
        .from("user_survey_profiles")
        .upsert(
          {
            user_id: context.userId,
            birth_date: data.birthDate,
            gender: data.gender,
            postal_code: data.postalCode || null,
            country_code: data.countryCode,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id" },
        );

      if (error) throw error;

      return { success: true };
    }),
  );

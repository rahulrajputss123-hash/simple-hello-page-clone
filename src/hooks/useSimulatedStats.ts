/**
 * Simulated growing stats for community and reviews
 * Similar to LiveEarningsFeed, provides incrementing numbers
 * that grow daily with configurable rates
 */

import { useEffect, useState } from "react";

type StatType = "community" | "reviews";

interface StatConfig {
  baseValue: number; // Starting value (e.g., 50000)
  dailyMinIncrement: number; // Minimum daily increase (e.g., 700)
  dailyMaxIncrement: number; // Maximum daily increase (e.g., 1000)
  updateIntervalMs: number; // How often to update (in milliseconds)
}

const STAT_CONFIGS: Record<StatType, StatConfig> = {
  community: {
    baseValue: 50000,
    dailyMinIncrement: 700,
    dailyMaxIncrement: 1000,
    updateIntervalMs: 90 * 1000, // ~90 seconds (to get 700-1000 per day)
  },
  reviews: {
    baseValue: 1200,
    dailyMinIncrement: 6,
    dailyMaxIncrement: 10,
    updateIntervalMs: 3 * 60 * 60 * 1000, // ~3 hours (to get 6-10 per day)
  },
};

/**
 * Get the increment per update based on daily targets
 */
function getIncrementPerUpdate(config: StatConfig): number {
  const updatesPerDay = (24 * 60 * 60 * 1000) / config.updateIntervalMs;
  const dailyIncrement =
    config.dailyMinIncrement +
    Math.random() * (config.dailyMaxIncrement - config.dailyMinIncrement);
  return Math.max(1, Math.round(dailyIncrement / updatesPerDay));
}

/**
 * Calculate current value based on days elapsed since launch
 * This ensures consistent growth even if localStorage is cleared
 */
function getBaseValueForToday(config: StatConfig): number {
  const LAUNCH_DATE = new Date("2026-12-01").getTime(); // App launch date (December 1, 2026)
  const now = Date.now();
  const daysElapsed = Math.floor((now - LAUNCH_DATE) / (24 * 60 * 60 * 1000));

  // Average daily growth
  const avgDailyGrowth = (config.dailyMinIncrement + config.dailyMaxIncrement) / 2;
  return Math.floor(config.baseValue + daysElapsed * avgDailyGrowth);
}

/**
 * Load or initialize stat from localStorage
 */
function loadStat(type: StatType): number {
  if (typeof window === "undefined") return STAT_CONFIGS[type].baseValue;

  try {
    const key = `simulated_stat_${type}`;
    const stored = localStorage.getItem(key);

    if (stored) {
      const data = JSON.parse(stored);
      const lastUpdate = new Date(data.lastUpdate).getTime();
      const now = Date.now();

      // If last update was today, return stored value
      const todayStart = new Date().setHours(0, 0, 0, 0);
      if (lastUpdate >= todayStart) {
        return data.value;
      }
    }

    // Initialize with today's base value
    const baseValue = getBaseValueForToday(STAT_CONFIGS[type]);
    saveStat(type, baseValue);
    return baseValue;
  } catch (err) {
    console.error(`[useSimulatedStats] Failed to load ${type}:`, err);
    return getBaseValueForToday(STAT_CONFIGS[type]);
  }
}

/**
 * Save stat to localStorage
 */
function saveStat(type: StatType, value: number): void {
  if (typeof window === "undefined") return;

  try {
    const key = `simulated_stat_${type}`;
    localStorage.setItem(
      key,
      JSON.stringify({
        value,
        lastUpdate: new Date().toISOString(),
      })
    );
  } catch (err) {
    console.error(`[useSimulatedStats] Failed to save ${type}:`, err);
  }
}

/**
 * Hook to get and auto-increment simulated stat
 * Returns the current value that updates live
 */
export function useSimulatedStat(type: StatType): number {
  const [value, setValue] = useState(() => loadStat(type));

  useEffect(() => {
    const config = STAT_CONFIGS[type];

    const interval = setInterval(() => {
      setValue((prev) => {
        const increment = getIncrementPerUpdate(config);
        const newValue = prev + increment;
        saveStat(type, newValue);
        return newValue;
      });
    }, config.updateIntervalMs);

    return () => clearInterval(interval);
  }, [type]);

  return value;
}

/**
 * Hook for community stat (50,000+ Live Community)
 */
export function useSimulatedCommunity(): number {
  return useSimulatedStat("community");
}

/**
 * Hook for reviews stat (1,200+ reviews)
 */
export function useSimulatedReviews(): number {
  return useSimulatedStat("reviews");
}

-- Add country-tier quest rewards
-- Admins can set different rewards for tier-1 countries vs all other countries

-- Add tier-1 countries list (ISO-3166 alpha-2 codes, upper-case)
ALTER TABLE quests 
ADD COLUMN tier1_countries text[] DEFAULT '{}' NOT NULL;

-- Add tier-1 reward amount (null means use base reward_amount)
ALTER TABLE quests 
ADD COLUMN tier1_reward_amount numeric(10,2) DEFAULT NULL;

-- Add check constraint: if tier1_reward_amount is set, tier1_countries cannot be empty
ALTER TABLE quests 
ADD CONSTRAINT quest_tier1_countries_required 
CHECK (
  tier1_reward_amount IS NULL OR 
  (tier1_reward_amount IS NOT NULL AND array_length(tier1_countries, 1) > 0)
);

-- Add check constraint: tier1_reward_amount must be non-negative if set
ALTER TABLE quests 
ADD CONSTRAINT quest_tier1_reward_non_negative 
CHECK (tier1_reward_amount IS NULL OR tier1_reward_amount >= 0);

-- Comment the new columns
COMMENT ON COLUMN quests.tier1_countries IS 'List of ISO-3166 alpha-2 country codes (upper-case) that receive tier1_reward_amount';
COMMENT ON COLUMN quests.tier1_reward_amount IS 'Reward amount for tier-1 countries. NULL means use reward_amount for all countries';

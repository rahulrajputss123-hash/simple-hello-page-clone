/**
 * Part 2B Analysis Script: Multi-Event Offers and High-Value Claims
 * 
 * This script analyzes:
 * 1. Active offers with multiple events by provider
 * 2. Sample first-event payout vs total offer payout
 * 3. Provider postback event ID support
 * 4. High-value claims with low postback payout (potential over-credits)
 * 
 * READ-ONLY: No database modifications
 */

import { config } from 'dotenv';
import { createClient } from '@supabase/supabase-js';

// Load environment variables
config();

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

interface OfferRow {
  id: string;
  external_offer_id: string;
  title: string;
  reward_amount: number;
  network_payout: number;
  raw_payload: any;
  provider_slug: string;
}

interface ClaimRow {
  id: string;
  user_id: string;
  created_at: string;
  reward_amount: number;
  postback_payout: number | null;
  provider_slug: string;
  offer_id: string;
  offer_title: string;
}

async function analyzeMultiEventOffers() {
  console.log('='.repeat(80));
  console.log('PART 2B: MULTI-EVENT OFFER ANALYSIS');
  console.log('='.repeat(80));
  console.log('');

  const providers = ['torox', 'gemiad', 'revtoo', 'affike', 'adswedmedia', 'adbluemedia'];

  for (const providerSlug of providers) {
    console.log(`\n${'─'.repeat(80)}`);
    console.log(`PROVIDER: ${providerSlug.toUpperCase()}`);
    console.log('─'.repeat(80));

    // Get all active offers for this provider
    const { data: offers, error } = await supabase
      .from('offers')
      .select('id, external_offer_id, title, reward_amount, network_payout, raw_payload, offer_providers!inner(slug)')
      .eq('offer_providers.slug', providerSlug)
      .eq('is_active', true);

    if (error) {
      console.error(`Error fetching ${providerSlug} offers:`, error.message);
      continue;
    }

    if (!offers || offers.length === 0) {
      console.log(`No active offers found for ${providerSlug}`);
      continue;
    }

    // Analyze multi-event offers
    const multiEventOffers: OfferRow[] = [];
    const singleEventOffers: OfferRow[] = [];

    for (const offer of offers) {
      const rawData = offer.raw_payload || {};
      const events = Array.isArray(rawData.events) ? rawData.events : [];
      
      const offerRow: OfferRow = {
        id: offer.id,
        external_offer_id: offer.external_offer_id,
        title: offer.title,
        reward_amount: offer.reward_amount,
        network_payout: offer.network_payout,
        raw_payload: rawData,
        provider_slug: providerSlug,
      };

      if (events.length > 1) {
        multiEventOffers.push(offerRow);
      } else {
        singleEventOffers.push(offerRow);
      }
    }

    console.log(`\nTotal active offers: ${offers.length}`);
    console.log(`Single-event offers: ${singleEventOffers.length}`);
    console.log(`Multi-event offers: ${multiEventOffers.length} (${((multiEventOffers.length / offers.length) * 100).toFixed(1)}%)`);

    if (multiEventOffers.length > 0) {
      console.log(`\n📊 SAMPLE MULTI-EVENT OFFERS (up to 10):`);
      
      const samples = multiEventOffers.slice(0, 10);
      
      for (const offer of samples) {
        const events = offer.raw_payload.events || [];
        const firstEventPayout = events[0]?.payout || events[0]?.amount || 0;
        const totalPayout = offer.network_payout;
        const percentageOfTotal = totalPayout > 0 ? ((firstEventPayout / totalPayout) * 100).toFixed(1) : '0';

        console.log(`\n  Offer: ${offer.title.slice(0, 50)}${offer.title.length > 50 ? '...' : ''}`);
        console.log(`    External ID: ${offer.external_offer_id}`);
        console.log(`    Events: ${events.length}`);
        console.log(`    Total network payout: $${totalPayout.toFixed(2)}`);
        console.log(`    Total user reward: $${offer.reward_amount.toFixed(2)}`);
        console.log(`    First event payout: $${Number(firstEventPayout).toFixed(6)} (${percentageOfTotal}% of total)`);
        
        if (events.length > 0 && events.length <= 5) {
          console.log(`    Event breakdown:`);
          events.forEach((evt: any, idx: number) => {
            const eventName = evt.eventName || evt.action?.en || evt.name || `Event ${idx + 1}`;
            const eventPayout = evt.payout || evt.amount || 0;
            console.log(`      ${idx + 1}. ${eventName}: $${Number(eventPayout).toFixed(6)}`);
          });
        }
      }

      // Check for event ID in raw data
      console.log(`\n🔍 EVENT ID FIELD CHECK:`);
      const hasEventId = multiEventOffers.some(offer => {
        const events = offer.raw_payload.events || [];
        return events.some((evt: any) => 
          evt.eventId !== undefined || 
          evt.event_id !== undefined || 
          evt.id !== undefined
        );
      });
      console.log(`  Events have ID field: ${hasEventId ? '✓ YES' : '✗ NO'}`);
      
      if (hasEventId && multiEventOffers.length > 0) {
        const sampleEvent = multiEventOffers[0].raw_payload.events?.[0];
        const eventIdField = sampleEvent?.eventId ? 'eventId' : 
                            sampleEvent?.event_id ? 'event_id' : 
                            sampleEvent?.id ? 'id' : 'unknown';
        console.log(`  Event ID field name: "${eventIdField}"`);
      }
    } else {
      console.log(`\n✓ No multi-event offers found for ${providerSlug}`);
    }
  }
}

async function analyzeHighValueClaims() {
  console.log(`\n\n${'='.repeat(80)}`);
  console.log('HIGH-VALUE CLAIMS WITH LOW POSTBACK PAYOUT (Last 60 days)');
  console.log('='.repeat(80));

  const sixtyDaysAgo = new Date();
  sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60);

  // Get high-value approved claims
  const { data: claims, error: claimsError } = await supabase
    .from('offer_claims')
    .select(`
      id,
      user_id,
      created_at,
      reward_amount,
      provider_slug,
      offer_id,
      offers!inner(title)
    `)
    .eq('status', 'approved')
    .gt('reward_amount', 5.0)
    .gte('created_at', sixtyDaysAgo.toISOString())
    .order('reward_amount', { ascending: false });

  if (claimsError) {
    console.error('Error fetching claims:', claimsError.message);
    return;
  }

  if (!claims || claims.length === 0) {
    console.log('\n✓ No high-value claims (>$5) found in last 60 days');
    return;
  }

  console.log(`\nTotal claims >$5 in last 60 days: ${claims.length}`);

  // For each claim, try to find postback payout in automation_logs
  console.log(`\nFetching automation logs for postback payout data...`);
  
  const suspiciousClaims: Array<{
    claim: any;
    postbackPayout: number;
  }> = [];

  for (const claim of claims) {
    // Look for automation_logs with this claim's reference_id
    const { data: logs, error: logsError } = await supabase
      .from('automation_logs')
      .select('context')
      .eq('reference_id', claim.id)
      .in('event_type', ['sdk_postback', 'wallet_credit'])
      .order('created_at', { ascending: true })
      .limit(5);

    if (logsError || !logs || logs.length === 0) {
      continue;
    }

    // Extract postback payout from context
    let postbackPayout: number | null = null;
    for (const log of logs) {
      const context = log.context as any;
      if (context?.networkPayout !== undefined) {
        postbackPayout = Number(context.networkPayout);
        break;
      }
      if (context?.payout !== undefined) {
        postbackPayout = Number(context.payout);
        break;
      }
    }

    if (postbackPayout !== null && postbackPayout < claim.reward_amount * 0.5) {
      suspiciousClaims.push({
        claim,
        postbackPayout,
      });
    }
  }

  console.log(`Claims with postback <50% of reward: ${suspiciousClaims.length}`);

  if (suspiciousClaims.length > 0) {
    console.log(`\n🚨 SUSPICIOUS CLAIMS:`);
    
    let totalOverpayment = 0;
    
    for (const { claim, postbackPayout } of suspiciousClaims) {
      const percentage = ((postbackPayout / claim.reward_amount) * 100).toFixed(1);
      const overpayment = claim.reward_amount - postbackPayout;
      totalOverpayment += overpayment;

      // @ts-ignore
      const offerTitle = claim.offers?.title || 'Unknown offer';

      console.log(`\n  Claim ID: ${claim.id}`);
      console.log(`    User ID: ${claim.user_id.slice(0, 8)}...`);
      console.log(`    Provider: ${claim.provider_slug || 'unknown'}`);
      console.log(`    Offer: ${offerTitle.slice(0, 60)}${offerTitle.length > 60 ? '...' : ''}`);
      console.log(`    Credited: $${claim.reward_amount.toFixed(2)}`);
      console.log(`    Postback payout: $${postbackPayout.toFixed(6)}`);
      console.log(`    Postback %: ${percentage}% of credited amount`);
      console.log(`    Potential overpayment: $${overpayment.toFixed(2)}`);
      console.log(`    Date: ${new Date(claim.created_at).toISOString().split('T')[0]}`);
    }

    console.log(`\n📊 SUMMARY:`);
    console.log(`  Total suspicious claims: ${suspiciousClaims.length}`);
    console.log(`  Total potential overpayment: $${totalOverpayment.toFixed(2)}`);
    console.log(`  Average overpayment per claim: $${(totalOverpayment / suspiciousClaims.length).toFixed(2)}`);

    // Group by provider
    const byProvider: Record<string, number> = {};
    suspiciousClaims.forEach(({ claim }) => {
      const provider = claim.provider_slug || 'unknown';
      byProvider[provider] = (byProvider[provider] || 0) + 1;
    });

    console.log(`\n  By provider:`);
    Object.entries(byProvider).forEach(([provider, count]) => {
      console.log(`    ${provider}: ${count} claims`);
    });
  } else {
    console.log(`\n✓ No suspicious claims found (all postback payouts ≥50% of credited amount)`);
  }
}

async function main() {
  try {
    await analyzeMultiEventOffers();
    await analyzeHighValueClaims();
    
    console.log(`\n${'='.repeat(80)}`);
    console.log('ANALYSIS COMPLETE');
    console.log('='.repeat(80));
    console.log('');
  } catch (error) {
    console.error('Analysis failed:', error);
    process.exit(1);
  }
}

main();

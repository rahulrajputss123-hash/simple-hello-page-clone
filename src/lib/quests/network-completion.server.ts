/**
 * Network quest: record one provider completion with a per-provider sequence number.
 *
 * quests.max_per_network (NULL or 1 = each provider counts once, N = up to N times per session)
 * is enforced here and by the unique index
 *   quest_network_completions_provider_seq_uniq ON (session_id, provider_id, provider_seq) WHERE kind = 'network'
 * so concurrent postbacks can never exceed the limit: two writers that compute the same
 * provider_seq collide on the index, the loser recomputes from the table and either gets the next
 * free sequence or sees it is over the limit.
 *
 * Kept free of other server imports so it can be unit-tested with a fake db.
 */

/** Minimal shape of the supabase-js calls used below (kept loose on purpose). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type NetworkCompletionDb = { from: (table: string) => any };

export interface NetworkCompletionInput {
  sessionId: string;
  providerId: string;
  conversionId: string;
  usd: number;
  /** quests.max_per_network. NULL/undefined/<1 means 1. */
  maxPerProvider: number | null | undefined;
}

export type NetworkCompletionResult =
  | { status: "inserted"; stepIndex: number; providerSeq: number }
  /** The provider already counted `maxPerProvider` times in this session. */
  | { status: "provider_limit"; providerSeq: number; maxPerProvider: number }
  | { status: "failed"; error: { code?: string; message?: string } | null };

export function effectiveMaxPerProvider(value: number | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

interface DbError {
  code?: string;
  message?: string;
}

const MAX_ATTEMPTS = 5;

export async function insertNetworkCompletion(
  db: NetworkCompletionDb,
  input: NetworkCompletionInput,
  opts: { sleep?: (ms: number) => Promise<void> } = {},
): Promise<NetworkCompletionResult> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const max = effectiveMaxPerProvider(input.maxPerProvider);
  /**
   * Set when the provider_seq column does not exist yet (code deployed before the migration).
   * The old unique index (session_id, provider_id) then enforces "once per provider" on its own.
   */
  let legacySchema = false;
  let lastError: DbError | null = null;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { data: existing } = await db
      .from("quest_network_completions")
      .select("provider_id, step_index")
      .eq("session_id", input.sessionId)
      .eq("kind", "network");
    const rows = (existing ?? []) as Array<{ provider_id: string }>;
    const stepIndex = rows.length + 1;
    const providerSeq = rows.filter((r) => r.provider_id === input.providerId).length + 1;

    if (providerSeq > max) {
      return { status: "provider_limit", providerSeq, maxPerProvider: max };
    }

    const row: Record<string, unknown> = {
      session_id: input.sessionId,
      provider_id: input.providerId,
      conversion_id: input.conversionId,
      step_index: stepIndex,
      kind: "network",
      amount_usd: input.usd,
    };
    if (!legacySchema) row["provider_seq"] = providerSeq;

    const { data: inserted, error } = await db
      .from("quest_network_completions")
      .insert(row)
      .select()
      .maybeSingle();

    if (!error && inserted) return { status: "inserted", stepIndex, providerSeq };

    lastError = (error as DbError | null) ?? null;
    const code = lastError?.code;
    const message = lastError?.message ?? "";

    // provider_seq column missing: retry once without it (old schema, one per provider).
    if (!legacySchema && (code === "PGRST204" || code === "42703") && message.includes("provider_seq")) {
      legacySchema = true;
      attempt -= 1;
      continue;
    }

    // Old unique index (session_id, provider_id): this provider already counted.
    if (code === "23505" && (message.includes("network_uniq") || message.includes("session_provider"))) {
      return { status: "provider_limit", providerSeq, maxPerProvider: 1 };
    }

    // provider_seq / step_index collision with a concurrent postback: recompute and retry.
    if (code === "23505") {
      await sleep(50 * (attempt + 1));
      continue;
    }

    break; // any other error
  }

  return { status: "failed", error: lastError };
}

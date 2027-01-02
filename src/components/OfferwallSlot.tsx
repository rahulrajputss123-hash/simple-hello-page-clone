import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ExternalLink, Layers } from "lucide-react";
import { memo, useCallback, useState, useRef } from "react";
import { OfferwallFrame } from "@/components/OfferwallFrame";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { getOfferwallMeSignedUrl, getRapidoReachWallUrl, getTheoremReachSignedUrl, getToroxWallUrl, listSdkOfferwallProviders } from "@/lib/sdk-offerwall.functions";
import { startActiveTimeGrace } from "@/lib/quests.functions";

function buildOfferwallUrl(slug: string, appId: string, userId: string): string | null {
  // SAFETY: Quest tokens must NEVER be used in normal offerwall clicks
  // Quest tokens (format: "q_" + random chars) are only for quest-specific network opens
  // Survey task tokens (format: "st_" + random chars) are only for survey task opens
  if (userId.startsWith("q_") || userId.startsWith("st_")) {
    console.error(`[offerwall] Quest/survey token blocked in normal offerwall URL: ${userId.slice(0, 10)}...`);
    return null;
  }

  if (slug === "mooffers") {
    return `https://wall.mooffers.com/offerwall/${appId}?uid=${encodeURIComponent(userId)}`;
  }
  if (slug === "affike") {
    return `https://affike.com/offerwall/${appId}/${encodeURIComponent(userId)}`;
  }
  if (slug === "revtoo") {
    return `https://revtoo.com/offerwall/${appId}/${encodeURIComponent(userId)}`;
  }
  if (slug === "offerwallme") {
    // Return placeholder - actual signed URL is fetched on click via server function
    return "signed-url-required";
  }
  if (slug === "theoremreach") {
    // Return placeholder - actual signed URL is fetched on click via server function
    return "signed-url-required";
  }
  if (slug === "torox") {
    // Return placeholder - actual signed URL is fetched on click via server function
    return "signed-url-required";
  }
  if (slug === "rapidoreach") {
    // The UID checksum needs the server-only App Key, so the URL is fetched on click.
    return "signed-url-required";
  }
  if (slug === "playtime") {
    return `https://web.playtimeads.com/index.php?app_id=${encodeURIComponent(appId)}&user_id=${encodeURIComponent(userId)}`;
  }
  if (slug === "taskwall") {
    return `https://wall.taskwall.ai/task/${encodeURIComponent(appId)}?uid=${encodeURIComponent(userId)}`;
  }
  if (slug === "gemiad") {
    return `https://gemiwall.com/${appId}/${encodeURIComponent(userId)}`;
  }
  if (slug === "timewall") {
    return `https://timewall.io/users/login?oid=${appId}&uid=${encodeURIComponent(userId)}`;
  }
  if (slug === "cpxresearch") {
    return `https://offers.cpx-research.com/index.php?app_id=${appId}&ext_user_id=${encodeURIComponent(userId)}`;
  }
  if (slug === "adswedmedia") {
    return `https://adswedmedia.com/offer/${appId}/${encodeURIComponent(userId)}`;
  }
  if (slug === "bitcotasks") {
    return `https://bitcotasks.com/offerwall/${appId}/${encodeURIComponent(userId)}`;
  }
  if (slug === "cpalead") {
    return `https://www.cpalead.com/wall/${appId}?subid=${encodeURIComponent(userId)}&subid2=wall`;
  }
  return null;
}

const OfferwallCard = memo(function OfferwallCard({
  provider,
  url,
  slug,
  onImageError,
  activeTimeQuestKey,
}: {
  provider: { id: string; name: string; tagline: string; logoUrl: string | null; openMode?: "new_tab" | "iframe" };
  url: string | null;
  slug: string;
  onImageError: (id: string) => void;
  activeTimeQuestKey?: string | null;
}) {
  const [broken, setBroken] = useState(false);
  const [loading, setLoading] = useState(false);
  const fetchOfferwallMeUrl = useServerFn(getOfferwallMeSignedUrl);
  const fetchTheoremReachUrl = useServerFn(getTheoremReachSignedUrl);
  const fetchToroxUrl = useServerFn(getToroxWallUrl);
  const fetchRapidoReachUrl = useServerFn(getRapidoReachWallUrl);
  const startGrace = useServerFn(startActiveTimeGrace);

  const handleError = useCallback(() => {
    setBroken(true);
    onImageError(provider.id);
  }, [provider.id, onImageError]);

  const inApp = provider.openMode === "iframe";
  // null = closed (no iframe in the page). The counter ignores a link that arrives after Close.
  const [frame, setFrame] = useState<{ url: string | null } | null>(null);
  const frameRequest = useRef(0);
  const closeFrame = useCallback(() => {
    frameRequest.current += 1;
    setFrame(null);
  }, []);

  const handleSignedUrlClick = useCallback(async (providerSlug: string) => {
    if (loading) return;
    setLoading(true);

    // Start active time grace period if active time quest is running
    if (activeTimeQuestKey) {
      void startGrace({
        data: {
          questKey: activeTimeQuestKey,
          offerId: provider.id,
        },
      }).catch((err) => {
        console.warn("[active-time] Failed to start grace period:", err);
      });
    }

    // Open blank tab synchronously to avoid popup blockers (new-tab mode only)
    const tab = inApp ? null : window.open("", "_blank");
    const request = ++frameRequest.current;
    if (inApp) setFrame({ url: null });
    
    try {
      let signedUrl: string;
      if (providerSlug === "offerwallme") {
        signedUrl = await fetchOfferwallMeUrl({});
      } else if (providerSlug === "theoremreach") {
        signedUrl = await fetchTheoremReachUrl({});
      } else if (providerSlug === "torox") {
        signedUrl = await fetchToroxUrl({});
      } else if (providerSlug === "rapidoreach") {
        signedUrl = await fetchRapidoReachUrl({});
      } else {
        throw new Error("Unknown signed URL provider");
      }
      
      if (inApp) {
        if (request === frameRequest.current) setFrame({ url: signedUrl });
      } else if (tab) {
        tab.location.href = signedUrl;
      }
    } catch (err) {
      if (tab) tab.close();
      if (inApp) closeFrame();
      toast.error(err instanceof Error ? err.message : `Failed to open ${providerSlug}`);
    } finally {
      setLoading(false);
    }
  }, [fetchOfferwallMeUrl, fetchTheoremReachUrl, fetchToroxUrl, fetchRapidoReachUrl, loading, activeTimeQuestKey, startGrace, provider.id, inApp, closeFrame]);

  const openInApp = () => {
    if (activeTimeQuestKey) {
      void startGrace({ data: { questKey: activeTimeQuestKey, offerId: provider.id } }).catch((err) => {
        console.warn("[active-time] Failed to start grace period:", err);
      });
    }
    setFrame({ url });
  };

  return (
    <article
      className="surface-card flex flex-col overflow-hidden !p-0 shadow-soft transition-[transform,box-shadow] duration-200 active:scale-[0.98]"
      style={{ contentVisibility: "auto", containIntrinsicSize: "0 200px" }}
    >
      <div className="relative aspect-[16/9] w-full overflow-hidden bg-background-alt">
        {provider.logoUrl && !broken ? (
          <img
            src={provider.logoUrl}
            alt={`${provider.name} banner`}
            loading="lazy"
            decoding="async"
            onError={handleError}
            className="size-full object-cover"
          />
        ) : (
          <span className="grid size-full place-items-center bg-jade-gradient text-primary-foreground">
            <Layers className="size-7" />
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-2 p-3">
        <div>
          <p className="font-semibold leading-tight">{provider.name}</p>
          <p className="text-xs text-muted-foreground">{provider.tagline}</p>
        </div>
        {url ? (
          slug === "offerwallme" || slug === "theoremreach" || slug === "torox" || slug === "rapidoreach" ? (
            <Button 
              size="sm" 
              variant="jade" 
              className="mt-auto gap-1"
              onClick={() => handleSignedUrlClick(slug)}
              disabled={loading}
            >
              {loading ? "Opening…" : "Open"} <ExternalLink className="size-3.5" />
            </Button>
          ) : inApp ? (
            <Button size="sm" variant="jade" className="mt-auto gap-1" onClick={openInApp}>
              Open <ExternalLink className="size-3.5" />
            </Button>
          ) : (
            <Button size="sm" variant="jade" className="mt-auto gap-1" asChild>
              <a href={url} target="_blank" rel="noopener noreferrer">
                Open <ExternalLink className="size-3.5" />
              </a>
            </Button>
          )
        ) : (
          <Button size="sm" variant="outline" className="mt-auto gap-1" disabled>
            Mobile app only <ExternalLink className="size-3.5" />
          </Button>
        )}
      </div>
      {frame && <OfferwallFrame title={provider.name} url={frame.url} onClose={closeFrame} />}
    </article>
  );
});

export function OfferwallSlot({
  limit,
  placement,
  activeTimeQuestKey,
}: {
  limit?: number;
  /** "home": the card count the admin set for Home / Offers (the rest is on /offerwall). */
  placement?: "home";
  activeTimeQuestKey?: string | null;
}) {
  const { session } = useAuth();
  const fetchProviders = useServerFn(listSdkOfferwallProviders);

  const providers = useQuery({
    queryKey: ["sdk-offerwall-public", placement ?? limit ?? "all"],
    queryFn: () => fetchProviders({ data: placement ? { placement } : limit ? { limit } : {} }),
    // Provider list is admin-configured and does not change within a session.
    staleTime: 10 * 60 * 1000,
    gcTime: 20 * 60 * 1000,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
  });

  const handleImageError = useCallback((_id: string) => {
    // Noop - error state is per-card now
  }, []);

  if (providers.isLoading) {
    return <p className="text-sm text-muted-foreground">Loading offerwalls…</p>;
  }

  if (!providers.data?.length) {
    return (
      <p className="text-sm text-muted-foreground">
        No offerwall networks are active yet. Check back soon.
      </p>
    );
  }

  return (
    <div className="stagger-children grid grid-cols-2 gap-3">
      {providers.data.map((provider) => {
        const url =
          provider.integrationType === "web_sdk" && provider.appId && session?.user.id
            ? buildOfferwallUrl(provider.slug, provider.appId, session.user.id)
            : null;

        return (
          <OfferwallCard
            key={provider.id}
            provider={provider}
            url={url}
            slug={provider.slug}
            onImageError={handleImageError}
            activeTimeQuestKey={activeTimeQuestKey}
          />
        );
      })}
    </div>
  );
}

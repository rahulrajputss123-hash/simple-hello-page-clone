import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ExternalLink, Loader2, X } from "lucide-react";

/**
 * Full-screen in-app wall. Mount it only after the user taps a wall: unmounting removes the iframe.
 * `url` null = the link is still being fetched.
 */
export function OfferwallFrame({ title, url, onClose }: { title: string; url: string | null; onClose: () => void }) {
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onInteractOutside={(e) => e.preventDefault()}
          className="fixed inset-0 z-[60] flex h-[100dvh] flex-col bg-background"
          data-testid="offerwall-frame"
        >
          <div
            className="flex items-center gap-2 border-b border-border px-3 py-2"
            style={{ paddingTop: "max(0.5rem, env(safe-area-inset-top))" }}
          >
            <DialogPrimitive.Close
              aria-label="Close"
              className="grid size-9 shrink-0 place-items-center rounded-full bg-background-alt"
            >
              <X className="size-5" />
            </DialogPrimitive.Close>
            <DialogPrimitive.Title className="min-w-0 flex-1 truncate text-sm font-bold">{title}</DialogPrimitive.Title>
            {url && (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/30 px-3 py-1.5 text-xs font-semibold text-primary"
              >
                Browser mein kholo <ExternalLink className="size-3.5" />
              </a>
            )}
          </div>
          {url ? (
            <iframe
              src={url}
              title={title}
              className="w-full flex-1 border-0"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-top-navigation-by-user-activation"
              referrerPolicy="strict-origin-when-cross-origin"
              allow="clipboard-write"
            />
          ) : (
            <div className="grid flex-1 place-items-center">
              <Loader2 className="size-7 animate-spin text-primary" />
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

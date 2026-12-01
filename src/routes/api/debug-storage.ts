/**
 * Debug endpoint to test storage access
 * Remove after debugging
 * 
 * Access: GET /api/debug-storage
 */

import { createAPIFileRoute } from "@tanstack/react-start/api";
import { debugStorageAccess } from "@/lib/debug-storage";

export const Route = createAPIFileRoute("/api/debug-storage")({
  GET: async () => {
    const logs = await debugStorageAccess();
    
    return new Response(logs, {
      headers: {
        "Content-Type": "text/plain",
      },
    });
  },
});

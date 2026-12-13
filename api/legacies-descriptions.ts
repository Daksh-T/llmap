import { cacheControlForPayload, getLegaciesPayload, toDescriptionsPayload } from "./legacies";

export default {
  async fetch(req = new Request("http://localhost/api/legacies-descriptions")) {
    const url = new URL(req.url);
    if ([...url.searchParams.keys()].length > 0) {
      return Response.json(
        { error: "Query parameters are not supported on this endpoint." },
        {
          status: 400,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    try {
      const payload = await getLegaciesPayload(url.origin);
      return Response.json(toDescriptionsPayload(payload), {
        headers: {
          "Cache-Control": cacheControlForPayload(payload),
        },
      });
    } catch (error) {
      return Response.json(
        {
          error: "Failed to fetch Locating Legacies data.",
          detail: error instanceof Error ? error.message : "Unknown error",
        },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }
  },
};

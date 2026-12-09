// Image search sources. Each returns candidates in the same shape.

export interface FoundImage {
  source: "brave" | "openverse";
  /** The full-size image file. */
  imageUrl: string;
  /** A smaller copy for the results grid. */
  thumbnailUrl: string | null;
  /** The web page the image appears on. */
  pageUrl: string | null;
  title: string | null;
  width: number | null;
  height: number | null;
}

/** Something that searches for images; tests use a fake. */
export interface ImageSource {
  name: FoundImage["source"];
  /** Entry categories this source is used for; all of them when absent. */
  categories?: readonly string[];
  search(query: string): Promise<FoundImage[]>;
}

const USER_AGENT = "campaign-image-finder/0.1 (local app)";
const TIMEOUT_MS = 15_000;

const positive = (n: unknown): number | null => (typeof n === "number" && n > 0 ? Math.round(n) : null);

/** Brave Search API, image endpoint. Needs an API key with image search in its plan. */
export class BraveImageSource implements ImageSource {
  readonly name = "brave" as const;
  private readonly apiKey: string;
  private readonly count: number;

  constructor(apiKey: string, count = 20) {
    this.apiKey = apiKey;
    this.count = count;
  }

  async search(query: string): Promise<FoundImage[]> {
    const url = new URL("https://api.search.brave.com/res/v1/images/search");
    url.searchParams.set("q", query);
    url.searchParams.set("count", String(this.count));
    url.searchParams.set("safesearch", "strict");
    const response = await fetch(url, {
      headers: { Accept: "application/json", "X-Subscription-Token": this.apiKey, "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      // Brave's error body has a code like RATE_LIMITED or SUBSCRIPTION_TOKEN_INVALID; never echo the request.
      const body = (await response.json().catch(() => null)) as { error?: { code?: string; detail?: string } } | null;
      throw new Error(`Brave search failed (${response.status}${body?.error?.code ? ` ${body.error.code}` : ""}).`);
    }
    const data = (await response.json()) as {
      results?: {
        title?: string;
        url?: string;
        thumbnail?: { src?: string };
        properties?: { url?: string; width?: number; height?: number };
      }[];
    };
    return (data.results ?? []).flatMap((r) => {
      const imageUrl = r.properties?.url ?? r.thumbnail?.src;
      if (!imageUrl) return [];
      return [
        {
          source: "brave" as const,
          imageUrl,
          thumbnailUrl: r.thumbnail?.src ?? null,
          pageUrl: r.url ?? null,
          title: r.title ?? null,
          width: positive(r.properties?.width),
          height: positive(r.properties?.height),
        },
      ];
    });
  }
}

/**
 * Openverse: openly licensed images, free and without an API key at low volume.
 * Limited to artwork (illustrations and digitized art, no photos), and only
 * used for scenes and items: it has little fantasy character art, so for
 * portraits and creatures it would mostly add clutter.
 */
export class OpenverseImageSource implements ImageSource {
  readonly name = "openverse" as const;
  readonly categories = ["scene", "item"] as const;
  private readonly count: number;

  constructor(count = 20) {
    this.count = count;
  }

  async search(query: string): Promise<FoundImage[]> {
    const url = new URL("https://api.openverse.org/v1/images/");
    url.searchParams.set("q", query);
    url.searchParams.set("page_size", String(this.count));
    url.searchParams.set("category", "illustration,digitized_artwork");
    const response = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Openverse search failed (${response.status}).`);
    const data = (await response.json()) as {
      results?: { url?: string; thumbnail?: string; foreign_landing_url?: string; title?: string; width?: number; height?: number }[];
    };
    return (data.results ?? []).flatMap((r) =>
      r.url
        ? [
            {
              source: "openverse" as const,
              imageUrl: r.url,
              thumbnailUrl: r.thumbnail ?? null,
              pageUrl: r.foreign_landing_url ?? null,
              title: r.title ?? null,
              width: positive(r.width),
              height: positive(r.height),
            },
          ]
        : [],
    );
  }
}

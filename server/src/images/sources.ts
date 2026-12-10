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

const CATEGORIES = ["portrait", "creature", "scene", "battlemap", "item"] as const;

/** Where Openverse is used when it's switched on without a list: it has little fantasy character art. */
export const OPENVERSE_DEFAULT_CATEGORIES: readonly string[] = ["scene", "item"];

/**
 * Reads the OPENVERSE setting: "off" or unset (the default), "on" for the
 * default categories, "all" for every category, or a comma-separated list
 * such as "scene,item,battlemap". Returns the categories, or null when off.
 */
export function openverseCategories(setting: string | undefined): readonly string[] | null {
  const value = (setting ?? "").trim().toLowerCase();
  if (value === "" || value === "off") return null;
  if (value === "on") return OPENVERSE_DEFAULT_CATEGORIES;
  if (value === "all") return CATEGORIES;
  const list = value.split(",").map((c) => c.trim()).filter(Boolean);
  const unknown = list.filter((c) => !(CATEGORIES as readonly string[]).includes(c));
  if (unknown.length > 0 || list.length === 0) {
    throw new Error(`OPENVERSE should be off, on, all, or a list of ${CATEGORIES.join(", ")}; got "${setting}".`);
  }
  return list;
}

/**
 * Openverse: openly licensed images, free and without an API key at low volume.
 * Limited to artwork (illustrations and digitized art, no photos). Off by
 * default because its results were mostly clutter; see openverseCategories.
 */
export class OpenverseImageSource implements ImageSource {
  readonly name = "openverse" as const;
  readonly categories: readonly string[];
  private readonly count: number;

  constructor(categories: readonly string[] = OPENVERSE_DEFAULT_CATEGORIES, count = 20) {
    this.categories = categories;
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

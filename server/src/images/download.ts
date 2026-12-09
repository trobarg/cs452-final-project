import { lookup } from "node:dns/promises";
import net from "node:net";

/** Image types the app stores. SVG is left out on purpose: it can contain scripts. */
export const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

export class DownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DownloadError";
  }
}

/** True for addresses that aren't on the public internet (this machine, the local network, and so on). */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) || // link-local, including cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) // benchmarking
    );
  }
  const lower = ip.toLowerCase();
  if (lower.startsWith("::ffff:")) return isPrivateAddress(lower.slice(7)); // IPv4-mapped
  return lower === "::" || lower === "::1" || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || /^ff/.test(lower);
}

/** Resolves a URL's host and refuses it if any address it maps to is private. */
async function assertPublic(url: URL): Promise<void> {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new DownloadError("Only web (http/https) addresses can be downloaded.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0) throw new DownloadError(`Couldn't find the server ${url.hostname}.`);
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new DownloadError("That image is on a private or local network address, so it wasn't downloaded.");
  }
}

/**
 * Downloads an image from the web, defensively. The URL comes from search
 * results, so it's treated as untrusted:
 * - only http(s), and never a private or local address (checked again on every redirect)
 * - only real image types (by the server's Content-Type), no SVG
 * - a size limit, enforced while reading, and a timeout
 */
export async function downloadImage(
  rawUrl: string,
  options: { maxBytes?: number; timeoutMs?: number; maxRedirects?: number } = {},
): Promise<{ bytes: Buffer; mimeType: string; extension: string }> {
  const maxBytes = options.maxBytes ?? 15 * 1024 * 1024;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new DownloadError("That isn't a valid image address.");
  }

  for (let hop = 0; hop <= (options.maxRedirects ?? 3); hop++) {
    await assertPublic(url);
    const response = await fetch(url, {
      redirect: "manual",
      headers: { Accept: Object.keys(IMAGE_TYPES).join(", "), "User-Agent": "campaign-image-finder/0.1 (local app)" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new DownloadError("The image's server sent a redirect without an address.");
      url = new URL(location, url);
      continue;
    }
    if (!response.ok) throw new DownloadError(`The image's server refused the download (${response.status}).`);

    const mimeType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const extension = IMAGE_TYPES[mimeType];
    if (!extension) throw new DownloadError(`That address returned ${mimeType || "something"} rather than a supported image.`);
    const declared = Number(response.headers.get("content-length") ?? 0);
    if (declared > maxBytes) throw new DownloadError("That image is too large to download.");

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > maxBytes) throw new DownloadError("That image is too large to download.");
      chunks.push(Buffer.from(chunk));
    }
    if (size === 0) throw new DownloadError("The image's server sent an empty file.");
    return { bytes: Buffer.concat(chunks), mimeType, extension };
  }
  throw new DownloadError("The image's server redirected too many times.");
}

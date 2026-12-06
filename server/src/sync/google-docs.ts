// Fetching docs from Google: Drive for cheap metadata, Docs for structured content.

export const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";

/** The one capability sync needs from Google: an authorized GET. GoogleAuth provides it. */
export interface GoogleApi {
  get<T>(url: string): Promise<T>;
}

export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  /** Increases on every change to the file. Drive returns it as a string. */
  version: string;
  trashed: boolean;
}

// Only the parts of the Docs API response that sync reads.
export interface DocsTextStyle {
  strikethrough?: boolean;
}
export interface DocsParagraphElement {
  textRun?: { content?: string; textStyle?: DocsTextStyle };
  person?: { personProperties?: { name?: string; email?: string } };
  richLink?: { richLinkProperties?: { title?: string } };
}
export interface DocsParagraph {
  elements?: DocsParagraphElement[];
  paragraphStyle?: { namedStyleType?: string };
}
export interface DocsStructuralElement {
  paragraph?: DocsParagraph;
  table?: { tableRows?: { tableCells?: { content?: DocsStructuralElement[] }[] }[] };
}
export interface DocsTab {
  tabProperties?: { title?: string };
  documentTab?: { body?: { content?: DocsStructuralElement[] } };
  childTabs?: DocsTab[];
}
export interface DocsDocument {
  documentId?: string;
  title?: string;
  revisionId?: string;
  tabs?: DocsTab[];
}

/** The doc was deleted, trashed, isn't a Google Doc, or this account can't read it. */
export class DocUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocUnavailableError";
  }
}

/** Accepts a Google Docs URL or a bare document id. Returns null if it's neither. */
export function parseDocId(input: string): string | null {
  const trimmed = input.trim();
  const fromUrl = /\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,})/.exec(trimmed);
  if (fromUrl) return fromUrl[1]!;
  return /^[A-Za-z0-9_-]{20,}$/.test(trimmed) ? trimmed : null;
}

export async function fetchDocMeta(api: GoogleApi, fileId: string): Promise<DriveFileMeta> {
  const fields = "id,name,mimeType,modifiedTime,version,trashed";
  const meta = await translateErrors(() =>
    api.get<DriveFileMeta>(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=${fields}`),
  );
  if (meta.trashed) throw new DocUnavailableError("The doc is in the Google Drive trash.");
  if (meta.mimeType !== GOOGLE_DOC_MIME) throw new DocUnavailableError("That file isn't a Google Doc.");
  return meta;
}

export async function fetchDocContent(api: GoogleApi, fileId: string): Promise<DocsDocument> {
  return translateErrors(() =>
    api.get<DocsDocument>(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(fileId)}?includeTabsContent=true`),
  );
}

async function translateErrors<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    const status = (err as { response?: { status?: number }; status?: number }).response?.status
      ?? (err as { status?: number }).status;
    if (status === 404) throw new DocUnavailableError("Google can't find the doc. It may have been deleted.");
    if (status === 403) throw new DocUnavailableError("The connected Google account doesn't have access to the doc.");
    throw err;
  }
}

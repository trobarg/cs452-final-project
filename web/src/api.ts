export type Category = "portrait" | "creature" | "scene" | "battlemap" | "item";
export type EntityStatus = "new" | "active" | "dismissed";

/** The outcome of Cmd+Z or Cmd+Shift+Z (server/src/undo/undo.ts). */
export interface UndoResult {
  /** done; nothing (the list was empty); stale (changed since, so it was dropped). */
  status: "done" | "nothing" | "stale";
  label: string | null;
  canUndo: string | null;
  canRedo: string | null;
}
export type EntityView = "default" | "orphaned" | "dismissed" | "all";

export interface Campaign {
  id: number;
  name: string;
  export_folder: string | null;
  /** How often an open app auto-syncs the campaign's active docs. */
  auto_sync_minutes: number;
  created_at: string;
}

export interface GoogleStatus {
  configured: boolean;
  connected: boolean;
  account: string | null;
}

export interface Health {
  ok: boolean;
  schemaVersion: number;
  extractionEnabled: boolean;
  imageSources: string[];
}

export interface ImageCandidate {
  id: number;
  request_id: number;
  source: "brave" | "openverse" | "generated";
  image_url: string;
  thumbnail_url: string | null;
  page_url: string | null;
  title: string | null;
  width: number | null;
  height: number | null;
  rank: number;
  decision: "pending" | "kept" | "rejected";
}

export interface KeptImage {
  id: number;
  entity_id: number;
  candidate_id: number | null;
  file_path: string;
  mime_type: string;
  width: number | null;
  height: number | null;
  created_at: string;
  exported_path: string | null;
  /** Where Foundry sees the exported copy, relative to its Data folder. */
  foundry_path: string | null;
}

export interface ImageSearchRun {
  id: number;
  description_snapshot: string;
  queries: string[];
  created_at: string;
  candidates: ImageCandidate[];
  warnings?: string[];
}

export interface EntityImages {
  images: KeptImage[];
  searches: ImageSearchRun[];
}

export interface CampaignSettings extends Campaign {
  /** Foundry's default data folder, when it exists on this machine. */
  suggestedFolder: string | null;
}

export interface ExportResult {
  folder: string;
  copied: number;
  unchanged: number;
  failed: { imageId: number; error: string }[];
}

export interface ImportReport {
  updated: { id: number; name: string; before: string; after: string }[];
  unchanged: number;
  skipped: { id: number; name: string; reason: string }[];
  problems: { line: number; reason: string }[];
  checkedForEdits: boolean;
}

export interface EntityRef {
  id: number;
  name: string;
  category: Category;
}

export interface CampaignOverview {
  progress: { category: Category; total: number; reviewed: number; described: number; withImages: number; exported: number }[];
  attention: {
    unreviewed: number;
    duplicates: (EntityRef & { other: EntityRef })[];
    orphaned: EntityRef[];
    readyForImages: EntityRef[];
  };
  docs: OverviewDoc[];
  recent: (EntityRef & { created_at: string })[];
}

/** Everything the overview shows about one doc in the campaign. */
export interface OverviewDoc {
  id: number;
  google_file_id: string;
  title: string | null;
  state: "active" | "paused" | "unavailable";
  /** When the doc was added to the campaign. */
  created_at: string;
  last_synced_at: string | null;
  last_updated_at: string | null;
  /** Google's last-modified time, as of the last time the app read the doc's content. */
  last_modified_time: string | null;
  last_error: string | null;
  paragraphs: number;
  pending: number;
  /** Entries (not dismissed) the doc mentions, and how many no other doc mentions. */
  entries: number;
  entries_only_here: number;
  last_sync: {
    status: "succeeded" | "skipped" | "failed";
    finished_at: string;
    chunks_added: number;
    chunks_removed: number;
    entities_created: number;
  } | null;
}

export interface BatchStatus {
  id: number;
  total: number;
  done: number;
  failed: number;
  skipped: number;
  running: boolean;
  current: string | null;
  errors: string[];
}

export interface EntityListItem {
  id: number;
  category: Category;
  name: string;
  status: EntityStatus;
  origin: "extracted" | "manual";
  group_id: number | null;
  group_source: "none" | "suggested" | "manual";
  possible_duplicate_of: number | null;
  has_description: number;
  live_mention_count: number;
  is_orphaned: number;
  first_appearance: string | null;
  image_count: number;
  created_at: string;
  alias_text: string | null;
  /** 1 when the entry has an unsaved description (a draft). */
  has_draft: number;
  /** Present on search results: where the search text was found. */
  match?: SearchMatch;
}

export interface SearchMatch {
  field: "name" | "alias" | "description" | "notes" | "version" | "link" | "mention";
  snippet: string;
}

export interface GroupInfo {
  id: number;
  label: string;
  category: Category;
  origin: "suggested" | "manual";
}

export interface EntityList {
  entities: EntityListItem[];
  groups: GroupInfo[];
  viewCounts: Record<EntityView, number>;
}

export interface MentionDetail {
  id: number;
  surface_text: string;
  appearance_notes: string;
  text: string;
  heading_path: string;
  document_title: string | null;
  removed: number;
}

/** One entry in the multi-selection view. */
export interface EntitySummary extends EntityListItem {
  description: string;
  draft: string | null;
  notes: string[];
  /** Up to four kept images, oldest first. */
  image_ids: number[];
}

export interface EntityDetail extends EntityListItem {
  campaign_id: number;
  description: string;
  /** An unsaved description: typed earlier, or staged from a CSV import. */
  draft: string | null;
  updated_at: string;
  aliases: string[];
  mentions: MentionDetail[];
  group: (GroupInfo & { members: { id: number; name: string }[] }) | null;
  possibleDuplicate: { id: number; name: string; category: Category } | null;
  linked: { link_id: number; id: number; name: string; category: Category; via_group: number; origin: string }[];
}

export interface EntityChanges {
  name?: string;
  description?: string;
  category?: Category;
  status?: "active" | "dismissed";
}

export interface EntitySearchResult {
  id: number;
  name: string;
  category: Category;
  status: EntityStatus;
  group_id: number | null;
}

export interface GroupDetail extends GroupInfo {
  campaign_id: number;
  members: {
    id: number;
    name: string;
    status: EntityStatus;
    description: string;
    group_source: "none" | "suggested" | "manual";
    live_mention_count: number;
    is_orphaned: number;
    image_count: number;
    draft: string | null;
    notes: string[];
  }[];
  links: {
    link_id: number;
    origin: "suggested" | "manual";
    other_kind: "entity" | "group";
    other_id: number;
    other_name: string;
    other_category: Category;
  }[];
}

/** `matches` is only present while searching. */
export type TabCounts = Record<Category, { total: number; unreviewed: number; matches?: number }>;

export interface DocumentSummary {
  id: number;
  campaign_id: number;
  google_file_id: string;
  title: string | null;
  state: "active" | "paused" | "removed" | "unavailable";
  /** The last time the app was in sync with the doc: a successful check, whether or not it found changes. */
  last_synced_at: string | null;
  /** The last time a sync brought in updates (paragraphs added or removed). */
  last_updated_at: string | null;
  last_error: string | null;
  live_chunks: number;
  pending_extraction: number;
}

export interface SyncResult {
  documentId: number;
  status: "succeeded" | "skipped" | "failed";
  chunksAdded: number;
  chunksRemoved: number;
  chunksUnchanged: number;
  entitiesCreated: number;
  error: string | null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(body?.error ?? body?.message ?? `Request failed (${response.status})`);
  }
  return body as T;
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
  health: () => request<Health>("/api/health"),
  listCampaigns: () => request<Campaign[]>("/api/campaigns"),
  createCampaign: (name: string) => post<Campaign>("/api/campaigns", { name }),

  googleStatus: () => request<GoogleStatus>("/api/google/status"),
  googleConnect: () => post<{ url: string }>("/api/google/connect"),
  googleDisconnect: () => post<GoogleStatus>("/api/google/disconnect"),

  tabCounts: (campaignId: number, query = "") =>
    request<TabCounts>(`/api/campaigns/${campaignId}/tab-counts?q=${encodeURIComponent(query)}`),
  listEntities: (campaignId: number, category: Category, view: EntityView, query = "") =>
    request<EntityList>(
      `/api/campaigns/${campaignId}/entities?category=${category}&view=${view}&q=${encodeURIComponent(query)}`,
    ),
  getEntity: (entityId: number) => request<EntityDetail>(`/api/entities/${entityId}`),
  updateEntity: (entityId: number, changes: EntityChanges) =>
    request<EntityDetail>(`/api/entities/${entityId}`, { method: "PATCH", body: JSON.stringify(changes) }),

  searchEntities: (campaignId: number, query: string) =>
    request<EntitySearchResult[]>(`/api/campaigns/${campaignId}/entity-search?q=${encodeURIComponent(query)}`),
  notDuplicate: (entityId: number) => post<EntityDetail>(`/api/entities/${entityId}/not-duplicate`),
  /** Merges `entityId` into `targetId`; the target survives and is returned. */
  mergeEntity: (entityId: number, targetId: number) => post<EntityDetail>(`/api/entities/${entityId}/merge`, { targetId }),
  moveMentions: (entityId: number, mentionIds: number[], target: { newName: string } | { targetId: number }) =>
    post<{ source: EntityDetail; target: EntityDetail }>(`/api/entities/${entityId}/move-mentions`, { mentionIds, ...target }),

  createEntity: (campaignId: number, name: string, category: Category) =>
    post<EntityDetail>(`/api/campaigns/${campaignId}/entities`, { name, category }),
  deleteEntity: (entityId: number) => request<null>(`/api/entities/${entityId}`, { method: "DELETE" }),
  groupWith: (entityId: number, otherId: number) => post<EntityDetail>(`/api/entities/${entityId}/group`, { otherId }),
  ungroup: (entityId: number) => post<EntityDetail>(`/api/entities/${entityId}/ungroup`),
  updateGroup: (groupId: number, changes: { label?: string; category?: Category }) =>
    request<GroupInfo>(`/api/groups/${groupId}`, { method: "PATCH", body: JSON.stringify(changes) }),
  link: (input: { sceneId: number; battlemapId: number; sceneWholeGroup?: boolean; battlemapWholeGroup?: boolean }) =>
    post<{ id: number }>("/api/links", input),
  unlink: (linkId: number) => request<null>(`/api/links/${linkId}`, { method: "DELETE" }),
  // Accepting sync's suggestions, which makes them as good as made by hand.
  keepGroupMembership: (entityId: number) => post<EntityDetail>(`/api/entities/${entityId}/keep-group`),
  keepGroup: (groupId: number) => post<GroupDetail>(`/api/groups/${groupId}/keep`),
  keepLink: (linkId: number) => post<null>(`/api/links/${linkId}/keep`),

  getGroup: (groupId: number) => request<GroupDetail>(`/api/groups/${groupId}`),
  createGroup: (campaignId: number, label: string, category: Category) =>
    post<GroupDetail>(`/api/campaigns/${campaignId}/groups`, { label, category }),
  deleteGroup: (groupId: number) => request<null>(`/api/groups/${groupId}`, { method: "DELETE" }),
  addToGroup: (groupId: number, entityId: number) => post<GroupDetail>(`/api/groups/${groupId}/members`, { entityId }),

  addAlias: (entityId: number, alias: string) => post<EntityDetail>(`/api/entities/${entityId}/aliases`, { alias }),
  removeAlias: (entityId: number, alias: string) => post<EntityDetail>(`/api/entities/${entityId}/aliases/remove`, { alias }),
  removeMentions: (entityId: number, mentionIds: number[]) =>
    post<EntityDetail>(`/api/entities/${entityId}/remove-mentions`, { mentionIds }),

  entityImages: (entityId: number) => request<EntityImages>(`/api/entities/${entityId}/images`),
  /**
   * Without queries, the server has Claude write them from the description:
   * `description` is the text in the description box, whether or not it's saved.
   */
  imageSearch: (entityId: number, description: string, queries?: string[]) =>
    post<ImageSearchRun>(`/api/entities/${entityId}/image-search`, queries ? { description, queries } : { description }),
  /** Undo and redo of edits in the campaign (the server keeps the history). */
  undo: (campaignId: number) => post<UndoResult>(`/api/campaigns/${campaignId}/undo`),
  redo: (campaignId: number) => post<UndoResult>(`/api/campaigns/${campaignId}/redo`),
  /** Marks the given entries reviewed; only ones that are still new change. */
  markReviewed: (campaignId: number, entityIds: number[]) =>
    post<{ updated: number }>(`/api/campaigns/${campaignId}/mark-reviewed`, { entityIds }),
  /** Dismisses the given entries, or restores the dismissed ones among them (one undo step). */
  setStatusMany: (campaignId: number, entityIds: number[], action: "dismiss" | "restore") =>
    post<{ updated: number }>(`/api/campaigns/${campaignId}/${action}`, { entityIds }),
  /** A short summary of each entry, for a selection of several. */
  entitySummaries: (campaignId: number, entityIds: number[]) =>
    post<EntitySummary[]>(`/api/campaigns/${campaignId}/entity-summaries`, { entityIds }),
  keepCandidate: (candidateId: number) =>
    post<{ image: KeptImage; usedPreview: boolean }>(`/api/candidates/${candidateId}/keep`),
  decideCandidate: (candidateId: number, decision: "rejected" | "pending") =>
    post<ImageCandidate>(`/api/candidates/${candidateId}/decision`, { decision }),
  deleteImage: (imageId: number) => request<null>(`/api/images/${imageId}`, { method: "DELETE" }),
  imageFileUrl: (imageId: number) => `/api/images/${imageId}/file`,
  /** By default an entry's draft is used and the doc's notes aren't (server/src/images/images.ts). */
  startBatchSearch: (campaignId: number, entityIds: number[], options: { useDrafts: boolean; useDocNotes: boolean }) =>
    post<BatchStatus>(`/api/campaigns/${campaignId}/image-search-batch`, { entityIds, ...options }),
  batchStatus: (batchId: number) => request<BatchStatus>(`/api/image-search-batch/${batchId}`),

  campaignSettings: (campaignId: number) => request<CampaignSettings>(`/api/campaigns/${campaignId}/settings`),
  updateCampaign: (campaignId: number, changes: { name?: string; exportFolder?: string | null; autoSyncMinutes?: number }) =>
    request<CampaignSettings>(`/api/campaigns/${campaignId}`, { method: "PATCH", body: JSON.stringify(changes) }),
  deleteCampaign: (campaignId: number) => request<null>(`/api/campaigns/${campaignId}`, { method: "DELETE" }),
  exportCampaign: (campaignId: number) => post<ExportResult>(`/api/campaigns/${campaignId}/export`),
  exportEntity: (entityId: number) => post<ExportResult>(`/api/entities/${entityId}/export`),
  overview: (campaignId: number) => request<CampaignOverview>(`/api/campaigns/${campaignId}/overview`),

  /** A link that downloads the tab's descriptions as CSV (same view and search as the list). */
  descriptionsCsvUrl: (campaignId: number, category: Category, view: EntityView, query: string) =>
    `/api/campaigns/${campaignId}/descriptions.csv?category=${category}&view=${view}&q=${encodeURIComponent(query)}`,
  /**
   * Without `apply`, only previews what the file would change. Applying either
   * saves the descriptions or, with `stage`, keeps them as drafts to review.
   */
  importDescriptions: (campaignId: number, csv: string, apply: boolean, stage = false) =>
    post<ImportReport>(
      `/api/campaigns/${campaignId}/descriptions/import${apply ? `?apply=true${stage ? "&stage=true" : ""}` : ""}`,
      { csv },
    ),
  /** Keeps an unsaved description; text matching the saved one clears the draft. */
  setDraft: (entityId: number, text: string) =>
    request<{ draft: string | null }>(`/api/entities/${entityId}/draft`, { method: "PUT", body: JSON.stringify({ text }) }),
  discardDraft: (entityId: number) => request<null>(`/api/entities/${entityId}/draft`, { method: "DELETE" }),

  listDocuments: (campaignId: number) => request<DocumentSummary[]>(`/api/campaigns/${campaignId}/documents`),
  addDocument: (campaignId: number, url: string) =>
    post<{ document: DocumentSummary; sync: SyncResult }>(`/api/campaigns/${campaignId}/documents`, { url }),
  /** Syncs the active docs; with `includePaused`, the paused ones too, which stay paused. */
  syncCampaign: (campaignId: number, includePaused = false) =>
    post<SyncResult[]>(`/api/campaigns/${campaignId}/sync`, { includePaused }),
  pauseDocument: (documentId: number) => post<DocumentSummary>(`/api/documents/${documentId}/pause`),
  /** Resumes auto-sync (the doc turns active) and syncs it right away. */
  resumeDocument: (documentId: number) =>
    post<{ document: DocumentSummary; sync: SyncResult }>(`/api/documents/${documentId}/resume`),
  removeDocument: (documentId: number, deleteUntouched: boolean) =>
    post<{ chunksRemoved: number; entitiesDeleted: number }>(`/api/documents/${documentId}/remove`, { deleteUntouched }),
};

export interface Campaign {
  id: number;
  name: string;
  export_folder: string | null;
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

export const api = {
  health: () => request<Health>("/api/health"),
  listCampaigns: () => request<Campaign[]>("/api/campaigns"),
  createCampaign: (name: string) =>
    request<Campaign>("/api/campaigns", { method: "POST", body: JSON.stringify({ name }) }),
  googleStatus: () => request<GoogleStatus>("/api/google/status"),
  googleConnect: () => request<{ url: string }>("/api/google/connect", { method: "POST" }),
  googleDisconnect: () => request<GoogleStatus>("/api/google/disconnect", { method: "POST" }),
};

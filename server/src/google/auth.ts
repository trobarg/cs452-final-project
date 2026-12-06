import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { CodeChallengeMethod, OAuth2Client, type Credentials } from "google-auth-library";

/** Read-only access: doc content, and file details (title, modified time) for change checks. */
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/documents.readonly",
  "https://www.googleapis.com/auth/drive.metadata.readonly",
];

/** How long a started sign-in stays valid. */
const SIGN_IN_TTL_MS = 10 * 60 * 1000;

export class GoogleNotConnectedError extends Error {
  constructor(message = "Google isn't connected. Use \"Connect Google\" to sign in.") {
    super(message);
    this.name = "GoogleNotConnectedError";
  }
}

export interface GoogleStatus {
  /** The OAuth client file exists in credentials/. */
  configured: boolean;
  /** A saved sign-in exists. */
  connected: boolean;
  /** Email of the signed-in Google account, if known. */
  account: string | null;
}

interface SavedToken {
  credentials: Credentials;
  account: string | null;
}

interface ClientFile {
  installed?: { client_id?: string; client_secret?: string };
}

export interface GoogleAuthOptions {
  /** Path to the downloaded OAuth client JSON (Desktop app type). */
  clientFile: string;
  /** Where the sign-in (refresh token) is saved. Must not be committed. */
  tokenFile: string;
  /** Loopback address Google redirects back to after sign-in. */
  redirectUri: string;
}

/**
 * Google sign-in for a local, single-user app: the OAuth "installed app" flow
 * with a loopback redirect, PKCE and a state check, and the token saved to a
 * local file readable only by the current user.
 */
export class GoogleAuth {
  private readonly options: GoogleAuthOptions;
  private readonly pending = new Map<string, { verifier: string; expiresAt: number }>();
  private client: OAuth2Client | null = null;
  private saved: SavedToken | null = null;

  constructor(options: GoogleAuthOptions) {
    this.options = options;
    if (existsSync(options.tokenFile)) {
      try {
        this.saved = JSON.parse(readFileSync(options.tokenFile, "utf8")) as SavedToken;
      } catch {
        // A corrupt token file just means signing in again.
        this.saved = null;
      }
    }
  }

  status(): GoogleStatus {
    return {
      configured: existsSync(this.options.clientFile),
      connected: Boolean(this.saved?.credentials.refresh_token),
      account: this.saved?.account ?? null,
    };
  }

  /** Begins sign-in and returns the Google URL to open in the browser. */
  async startSignIn(): Promise<string> {
    const client = this.newClient();
    const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
    const state = randomBytes(24).toString("base64url");
    this.prunePending();
    this.pending.set(state, { verifier: codeVerifier, expiresAt: Date.now() + SIGN_IN_TTL_MS });
    return client.generateAuthUrl({
      access_type: "offline", // ask for a refresh token
      prompt: "consent", // ...every time, so re-connecting always yields one
      scope: GOOGLE_SCOPES,
      state,
      code_challenge_method: CodeChallengeMethod.S256,
      code_challenge: codeChallenge ?? "",
    });
  }

  /** Completes sign-in from Google's redirect back to the app. */
  async finishSignIn(code: string, state: string): Promise<GoogleStatus> {
    this.prunePending();
    const pending = this.pending.get(state);
    if (!pending) {
      throw new Error("This sign-in link has expired or wasn't started by this app. Please try connecting again.");
    }
    this.pending.delete(state);

    const client = this.newClient();
    const { tokens } = await client.getToken({ code, codeVerifier: pending.verifier });
    if (!tokens.refresh_token) {
      throw new Error("Google didn't return a refresh token. Please try connecting again.");
    }
    this.save({ credentials: tokens, account: null });
    this.client = null;

    // Look up which account signed in, so the UI can show it. Not fatal if it fails.
    try {
      const about = await this.get<{ user?: { emailAddress?: string } }>(
        "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
      );
      this.save({ credentials: this.saved!.credentials, account: about.user?.emailAddress ?? null });
    } catch {
      // Leave account unknown.
    }
    return this.status();
  }

  /** Forgets the saved sign-in. */
  signOut(): void {
    this.saved = null;
    this.client = null;
    rmSync(this.options.tokenFile, { force: true });
  }

  /**
   * GET a Google API URL as the signed-in user. If Google says the sign-in is
   * no longer valid (e.g. the 7-day limit for apps in testing mode), the saved
   * sign-in is cleared and GoogleNotConnectedError is thrown.
   */
  async get<T>(url: string): Promise<T> {
    const client = this.authorizedClient();
    try {
      const response = await client.request<T>({ url });
      return response.data;
    } catch (err) {
      if (isInvalidGrant(err)) {
        this.signOut();
        throw new GoogleNotConnectedError("Your Google sign-in expired. Use \"Connect Google\" to sign in again.");
      }
      throw err;
    }
  }

  private authorizedClient(): OAuth2Client {
    if (!this.saved?.credentials.refresh_token) throw new GoogleNotConnectedError();
    if (!this.client) {
      const client = this.newClient();
      client.setCredentials(this.saved.credentials);
      // Persist refreshed access tokens. Refreshes usually omit refresh_token, so merge.
      client.on("tokens", (tokens) => {
        if (!this.saved) return;
        this.save({ ...this.saved, credentials: { ...this.saved.credentials, ...tokens } });
      });
      this.client = client;
    }
    return this.client;
  }

  private newClient(): OAuth2Client {
    if (!existsSync(this.options.clientFile)) {
      throw new Error("Google isn't set up: credentials/google-oauth-client.json is missing.");
    }
    const file = JSON.parse(readFileSync(this.options.clientFile, "utf8")) as ClientFile;
    const clientId = file.installed?.client_id;
    const clientSecret = file.installed?.client_secret;
    if (!clientId || !clientSecret) {
      throw new Error("credentials/google-oauth-client.json isn't a Desktop app OAuth client.");
    }
    return new OAuth2Client({ clientId, clientSecret, redirectUri: this.options.redirectUri });
  }

  private save(token: SavedToken): void {
    this.saved = token;
    writeFileSync(this.options.tokenFile, JSON.stringify(token), { mode: 0o600 });
  }

  private prunePending(): void {
    const now = Date.now();
    for (const [state, entry] of this.pending) {
      if (entry.expiresAt < now) this.pending.delete(state);
    }
  }
}

function isInvalidGrant(err: unknown): boolean {
  const data = (err as { response?: { data?: { error?: string } } })?.response?.data;
  return data?.error === "invalid_grant" || (err instanceof Error && err.message.includes("invalid_grant"));
}

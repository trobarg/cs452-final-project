import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { GOOGLE_SCOPES, GoogleAuth, GoogleNotConnectedError } from "../src/google/auth.ts";
import { buildApp } from "../src/app.ts";
import { openDatabase } from "../src/db.ts";

const migrationsDir = path.resolve(import.meta.dirname, "..", "migrations");
const redirectUri = "http://127.0.0.1:3001/api/google/callback";

let dir: string;
let clientFile: string;
let tokenFile: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "cif-google-"));
  clientFile = path.join(dir, "client.json");
  tokenFile = path.join(dir, "token.json");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function writeFakeClient() {
  // Fake values: these tests never contact Google.
  writeFileSync(clientFile, JSON.stringify({ installed: { client_id: "test-client.apps.example", client_secret: "test-secret" } }));
}

function writeSavedToken() {
  writeFileSync(tokenFile, JSON.stringify({ credentials: { refresh_token: "r", access_token: "a" }, account: "gm@example.com" }));
}

describe("GoogleAuth", () => {
  test("reports not configured and not connected when no files exist", () => {
    const auth = new GoogleAuth({ clientFile, tokenFile, redirectUri });
    assert.deepEqual(auth.status(), { configured: false, connected: false, account: null });
  });

  test("reports a saved sign-in, and signing out deletes it", () => {
    writeFakeClient();
    writeSavedToken();
    const auth = new GoogleAuth({ clientFile, tokenFile, redirectUri });
    assert.deepEqual(auth.status(), { configured: true, connected: true, account: "gm@example.com" });
    auth.signOut();
    assert.equal(auth.status().connected, false);
    assert.throws(() => statSync(tokenFile), /ENOENT/);
  });

  test("the sign-in URL asks for offline, read-only access with PKCE and a random state", async () => {
    writeFakeClient();
    const auth = new GoogleAuth({ clientFile, tokenFile, redirectUri });
    const first = new URL(await auth.startSignIn());
    const second = new URL(await auth.startSignIn());
    const p = first.searchParams;

    assert.equal(first.hostname, "accounts.google.com");
    assert.equal(p.get("redirect_uri"), redirectUri);
    assert.equal(p.get("access_type"), "offline");
    assert.equal(p.get("code_challenge_method"), "S256");
    assert.ok(p.get("code_challenge"));
    assert.deepEqual(p.get("scope")?.split(" ").sort(), [...GOOGLE_SCOPES].sort());
    assert.ok((p.get("state") ?? "").length >= 32);
    assert.notEqual(p.get("state"), second.searchParams.get("state"));
  });

  test("finishing a sign-in that this app didn't start is refused without calling Google", async () => {
    writeFakeClient();
    const auth = new GoogleAuth({ clientFile, tokenFile, redirectUri });
    await assert.rejects(auth.finishSignIn("some-code", "made-up-state"), /expired or wasn't started/);
  });

  test("API calls without a sign-in fail with GoogleNotConnectedError", async () => {
    writeFakeClient();
    const auth = new GoogleAuth({ clientFile, tokenFile, redirectUri });
    await assert.rejects(auth.get("https://www.googleapis.com/drive/v3/about"), GoogleNotConnectedError);
  });
});

describe("Google routes", () => {
  test("the callback page reports a bad state and escapes Google's error text", async () => {
    writeFakeClient();
    const db = openDatabase(":memory:", migrationsDir);
    const app = buildApp(db, { logger: false, google: new GoogleAuth({ clientFile, tokenFile, redirectUri }) });

    const bad = await app.inject({ method: "GET", url: "/api/google/callback?code=x&state=nope" });
    assert.equal(bad.statusCode, 400);
    assert.match(bad.body, /Sign-in failed/);

    const cancelled = await app.inject({ method: "GET", url: "/api/google/callback?error=%3Cscript%3E" });
    assert.match(cancelled.body, /&#60;script&#62;/);
    assert.doesNotMatch(cancelled.body, /<script>/);

    await app.close();
    db.close();
  });
});

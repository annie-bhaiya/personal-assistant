import { OAuth2Client } from "google-auth-library";
import { accountProviders, config } from "./config.js";
import { account, db, seal, unseal } from "./store.js";
export function provider(email: string) {
  const service = accountProviders.get(email);
  if (!service) throw new Error("Account not allowlisted");
  return service;
}
export function googleClient() {
  return new OAuth2Client(
    config.GOOGLE_CLIENT_ID,
    config.GOOGLE_CLIENT_SECRET,
    `${config.PUBLIC_BASE_URL}/oauth/google/callback`,
  );
}
const msBase = `https://login.microsoftonline.com/${config.MICROSOFT_TENANT}/oauth2/v2.0`;
export const msScopes =
  "offline_access openid email User.Read " +
  (config.AGENT_REPLY_DRAFTS === "1" ? "Mail.ReadWrite" : "Mail.Read");
export function authUrl(email: string, state: string) {
  if (provider(email) === "google") {
    if (!config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET)
      throw new Error("Configure Google OAuth credentials first");
    return googleClient().generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      login_hint: email,
      state,
      scope: [
        "openid",
        "email",
        "https://www.googleapis.com/auth/gmail.readonly",
        ...(config.AGENT_REPLY_DRAFTS === "1"
          ? ["https://www.googleapis.com/auth/gmail.compose"]
          : []),
        "https://www.googleapis.com/auth/calendar.events",
        "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
        "https://www.googleapis.com/auth/calendar.app.created",
      ],
    });
  }
  if (!config.MICROSOFT_CLIENT_ID || !config.MICROSOFT_CLIENT_SECRET)
    throw new Error("Configure Microsoft OAuth credentials first");
  return `${msBase}/authorize?${new URLSearchParams({ client_id: config.MICROSOFT_CLIENT_ID, response_type: "code", redirect_uri: `${config.PUBLIC_BASE_URL}/oauth/microsoft/callback`, response_mode: "query", scope: msScopes, state, login_hint: email })}`;
}
async function msToken(params: Record<string, string>) {
  const r = await fetch(`${msBase}/token`, {
    method: "POST",
    body: new URLSearchParams({
      client_id: config.MICROSOFT_CLIENT_ID,
      client_secret: config.MICROSOFT_CLIENT_SECRET,
      ...params,
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw new Error(`Microsoft token exchange failed (${r.status})`);
  return r.json() as Promise<any>;
}
export async function connect(email: string, code: string) {
  let tokens: any;
  if (provider(email) === "google") {
    const client = googleClient();
    tokens = (await client.getToken(code)).tokens;
    client.setCredentials(tokens);
    const identity = await client.verifyIdToken({
      idToken: tokens.id_token!,
      audience: config.GOOGLE_CLIENT_ID,
    });
    if (
      identity.getPayload()?.email?.toLowerCase() !== email ||
      !identity.getPayload()?.email_verified
    )
      throw new Error("Wrong Google account selected");
  } else {
    tokens = await msToken({
      grant_type: "authorization_code",
      code,
      redirect_uri: `${config.PUBLIC_BASE_URL}/oauth/microsoft/callback`,
      scope: msScopes,
    });
    tokens.expiry_date = Date.now() + tokens.expires_in * 1000;
    const r = await fetch("https://graph.microsoft.com/v1.0/me", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) throw new Error("Microsoft identity lookup failed");
    const me: any = await r.json();
    if (
      ![me.mail, me.userPrincipalName].some((v) => v?.toLowerCase() === email)
    )
      throw new Error("Wrong Microsoft account selected");
  }
  const old = account(email);
  if (!tokens.refresh_token && old)
    tokens.refresh_token = unseal(old.tokens).refresh_token;
  if (!tokens.refresh_token)
    throw new Error("Offline access was not granted; reconnect with consent");
  db.prepare(
    "INSERT INTO accounts(email,tokens) VALUES(?,?) ON CONFLICT(email) DO UPDATE SET tokens=excluded.tokens",
  ).run(email, seal(tokens));
}
export class ApiError extends Error {
  constructor(public status: number) {
    super(`Provider request failed (${status})`);
  }
}
export async function api(
  email: string,
  path: string,
  init: RequestInit = {},
  raw = false,
): Promise<any> {
  const service = provider(email);
  const row = account(email);
  if (!row) throw new Error("Account not connected");
  let tokens = unseal(row.tokens);
  let access: string;
  if (service === "google") {
    const client = googleClient();
    client.setCredentials(tokens);
    client.on("tokens", (fresh) => {
      tokens = { ...tokens, ...fresh };
      db.prepare("UPDATE accounts SET tokens=? WHERE email=? AND tokens=?").run(
        seal(tokens),
        email,
        row.tokens,
      );
    });
    access = (await client.getAccessToken()).token!;
  } else {
    if (tokens.expiry_date < Date.now() + 60000) {
      const fresh = await msToken({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
      });
      tokens = {
        ...tokens,
        ...fresh,
        expiry_date: Date.now() + fresh.expires_in * 1000,
      };
      db.prepare("UPDATE accounts SET tokens=? WHERE email=?").run(
        seal(tokens),
        email,
      );
    }
    access = tokens.access_token;
  }
  const base =
    service === "google"
      ? "https://www.googleapis.com"
      : "https://graph.microsoft.com";
  const url = path.startsWith("https://")
    ? new URL(path)
    : new URL(base + path);
  if (url.origin !== base) throw new Error("Rejected provider URL");
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${access}`);
  if (init.body) headers.set("Content-Type", "application/json");
  const response = await fetch(url, {
    ...init,
    headers,
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new ApiError(response.status);
  if (raw) return response.text();
  return response.status === 204 ? null : response.json();
}

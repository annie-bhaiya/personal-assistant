import { OAuth2Client } from "google-auth-library";
import { accountProviders, config } from "./config.js";
import { account, db, enqueue, seal, unseal, type Account } from "./store.js";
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
  "offline_access openid email User.Read Mail.ReadWrite" +
  (process.env.CHAT_MICROSOFT_SEND === "1" ? " Mail.Send" : "");
const gmailModify = "https://www.googleapis.com/auth/gmail.modify";
const gmailFullAccess = "https://mail.google.com/";
const gmailScope =
  config.GMAIL_ALLOW_PERMANENT_DELETE === "1" ? gmailFullAccess : gmailModify;

function hasGmailPermissions(scope: unknown) {
  if (typeof scope !== "string") return false;
  const granted = scope.split(/\s+/);
  return granted.includes(gmailScope) || granted.includes(gmailFullAccess);
}

export function googleGmailPermissionsGranted(row: Account) {
  try {
    return hasGmailPermissions(unseal(row.tokens).scope);
  } catch {
    return false;
  }
}

export function microsoftMailWriteGranted(row: Account) {
  try {
    return String(unseal(row.tokens).scope || "")
      .split(/[\s/]+/)
      .includes("Mail.ReadWrite");
  } catch {
    return false;
  }
}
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
        gmailScope,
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
  if (
    !r.ok &&
    params.grant_type === "refresh_token" &&
    (await r.json().catch(() => null))?.error === "invalid_grant"
  )
    throw new ReconnectRequiredError();
  if (!r.ok) throw new Error(`Microsoft token exchange failed (${r.status})`);
  return r.json() as Promise<any>;
}
export class OAuthConsentError extends Error {}
export class ReconnectRequiredError extends Error {
  constructor() {
    super("Reconnect this account to resume sync.");
  }
}

export async function connect(email: string, code: string) {
  const service = provider(email);
  let tokens: any;
  if (service === "google") {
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
      throw new OAuthConsentError("Wrong Google account selected");
    tokens.scope ??= (
      await client.getTokenInfo(tokens.access_token!)
    ).scopes.join(" ");
    if (!hasGmailPermissions(tokens.scope))
      throw new OAuthConsentError(
        "Google did not grant the requested Gmail permissions. Restart the connection and grant Gmail access.",
      );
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
  if (
    !tokens.refresh_token &&
    old &&
    !old.reconnect_required &&
    (service === "google"
      ? googleGmailPermissionsGranted(old)
      : microsoftMailWriteGranted(old))
  )
    tokens.refresh_token = unseal(old.tokens).refresh_token;
  if (!tokens.refresh_token)
    throw new OAuthConsentError(
      "Offline access was not granted. Restart the connection and grant offline access.",
    );
  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT INTO accounts(email,tokens) VALUES(?,?)
      ON CONFLICT(email) DO UPDATE SET tokens=excluded.tokens,reconnect_required=0`,
    ).run(email, seal(tokens));
    db.prepare(
      `UPDATE jobs SET attempts=0,available=?,last_error=NULL
      WHERE email=? AND kind IN ('gmail','microsoft','calendar','publish')`,
    ).run(Date.now(), email);
    const moves = db
      .prepare(
        `UPDATE mail_sort SET status='pending' WHERE status='needs_access'
      AND message_id IN (SELECT id FROM email_messages WHERE account_email=?) RETURNING message_id`,
      )
      .all(email);
    for (const move of moves) enqueue("sort-trash", String(move.message_id));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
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
  if (row.reconnect_required) throw new ReconnectRequiredError();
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
    try {
      access = (await client.getAccessToken()).token!;
    } catch (error) {
      const response = (
        error as { response?: { data?: { error?: string } } } | null
      )?.response;
      if (response?.data?.error !== "invalid_grant") throw error;
      // A refresh started before new consent cannot pause the newly saved credentials.
      db.prepare(
        "UPDATE accounts SET reconnect_required=1 WHERE email=? AND tokens=?",
      ).run(email, row.tokens);
      throw new ReconnectRequiredError();
    }
  } else {
    if (tokens.expiry_date < Date.now() + 60000) {
      const fresh = await msToken({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
      }).catch((e) => {
        if (e instanceof ReconnectRequiredError)
          db.prepare(
            "UPDATE accounts SET reconnect_required=1 WHERE email=? AND tokens=?",
          ).run(email, row.tokens);
        throw e;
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
  return response.status === 204 || response.status === 202
    ? null
    : response.json();
}

import { migrate } from "./migrations.js";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { config } from "./config.js";
import { initializeAgentStorage } from "./agent-schema.js";
import { seedEntities } from "./personal-context.js";
mkdirSync(dirname(config.DATABASE_PATH), { recursive: true });
export const db = new DatabaseSync(config.DATABASE_PATH, {
  allowExtension: true,
});
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS accounts(email TEXT PRIMARY KEY,tokens TEXT NOT NULL,history TEXT,sync_token TEXT,gmail_expires INTEGER DEFAULT 0,calendar_expires INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS oauth_states(state TEXT PRIMARY KEY,email TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY,email TEXT NOT NULL,token TEXT NOT NULL,resource TEXT,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,email TEXT NOT NULL,attempts INTEGER DEFAULT 0,available INTEGER NOT NULL,locked INTEGER DEFAULT 0,last_error TEXT,UNIQUE(kind,email));
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,account TEXT,source TEXT NOT NULL,source_id TEXT NOT NULL,title TEXT NOT NULL,start TEXT NOT NULL,end TEXT NOT NULL,status TEXT NOT NULL,description TEXT NOT NULL,updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS events_dates ON events(start,end);
CREATE TABLE IF NOT EXISTS messages(account TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(account,id));`);
db.exec(`CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS graph_subscriptions(id TEXT PRIMARY KEY,email TEXT NOT NULL,secret TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS exports(event_id TEXT PRIMARY KEY,remote_id TEXT NOT NULL,fingerprint TEXT NOT NULL);`);
if (
  !(db.prepare("PRAGMA table_info(events)").all() as any[]).some(
    (c) => c.name === "metadata",
  )
)
  db.exec("ALTER TABLE events ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}'");
if (
  !(db.prepare("PRAGMA table_info(jobs)").all() as any[]).some(
    (c) => c.name === "requested",
  )
)
  db.exec("ALTER TABLE jobs ADD COLUMN requested INTEGER NOT NULL DEFAULT 0");
if (
  !db
    .prepare("PRAGMA table_info(accounts)")
    .all()
    .some((column) => column.name === "reconnect_required")
)
  db.exec(`BEGIN;
    ALTER TABLE accounts ADD COLUMN reconnect_required INTEGER NOT NULL DEFAULT 0;
    UPDATE jobs SET available=0
    WHERE kind IN ('gmail','calendar','publish') AND last_error='invalid_grant';
    COMMIT;`);
initializeAgentStorage(db);
migrate(db);
seedEntities(db);
export function setting(key: string) {
  return (
    db.prepare("SELECT value FROM settings WHERE key=?").get(key) as
      { value: string } | undefined
  )?.value;
}
export function setSetting(key: string, value: string) {
  db.prepare(
    "INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  ).run(key, value);
}
const key = Buffer.from(config.TOKEN_ENCRYPTION_KEY, "hex");
export function seal(value: unknown) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(value)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString("base64");
}
export function unseal(value: string) {
  const b = Buffer.from(value, "base64");
  const c = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  c.setAuthTag(b.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([c.update(b.subarray(28)), c.final()]).toString(),
  );
}
export interface Account {
  email: string;
  tokens: string;
  history: string | null;
  sync_token: string | null;
  gmail_expires: number;
  calendar_expires: number;
  reconnect_required: number;
}
export function account(email: string) {
  return db
    .prepare("SELECT * FROM accounts WHERE email=?")
    .get(email) as unknown as Account | undefined;
}
export function enqueue(kind: string, email: string) {
  db.prepare(
    "INSERT INTO jobs(kind,email,available) VALUES(?,?,?) ON CONFLICT(kind,email) DO UPDATE SET requested=requested+1,available=CASE WHEN locked=1 THEN MIN(available,excluded.available) ELSE available END",
  ).run(kind, email, Date.now());
}
export function enqueueCalendarPublish() {
  if (config.GOOGLE_TARGET_ACCOUNT)
    enqueue("publish", config.GOOGLE_TARGET_ACCOUNT);
}
export interface Event {
  id: string;
  account: string | null;
  source: string;
  source_id: string;
  title: string;
  start: string;
  end: string;
  status: string;
  description: string;
  metadata?: string;
}
export function saveEvent(e: Event) {
  if (e.source === "invitation") {
    const old = db
      .prepare("SELECT metadata FROM events WHERE id=?")
      .get(e.id) as any;
    if (old) {
      const a = JSON.parse(old.metadata),
        b = JSON.parse(e.metadata ?? "{}");
      if (
        (a.sequence ?? 0) > (b.sequence ?? 0) ||
        ((a.sequence ?? 0) === (b.sequence ?? 0) &&
          (a.stamp ?? "") > (b.stamp ?? ""))
      )
        return;
    }
  }
  db.prepare(
    `INSERT INTO events(id,account,source,source_id,title,start,end,status,description,updated,metadata)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET title=excluded.title,start=excluded.start,end=excluded.end,
       source_id=excluded.source_id,status=CASE WHEN events.status='dismissed' THEN events.status ELSE excluded.status END,
       description=excluded.description,updated=excluded.updated,metadata=excluded.metadata
     WHERE events.source<>'email' OR events.status NOT IN ('confirmed','dismissed')`,
  ).run(
    e.id,
    e.account,
    e.source,
    e.source_id,
    e.title,
    e.start,
    e.end,
    e.status,
    e.description,
    Date.now(),
    e.metadata ?? "{}",
  );
}

import type { DatabaseSync } from "node:sqlite";
import * as vec from "sqlite-vec";

export function initializeAgentStorage(db: DatabaseSync) {
  try {
    vec.load(db);
  } finally {
    db.enableLoadExtension(false);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS email_messages (
      id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, account_email TEXT NOT NULL,
      thread_id TEXT NOT NULL, rfc_message_id TEXT, in_reply_to TEXT, references_header TEXT NOT NULL,
      sender TEXT NOT NULL, reply_to TEXT NOT NULL, subject TEXT NOT NULL, received_at TEXT NOT NULL,
      current_turn_text TEXT NOT NULL, quoted_history_text TEXT NOT NULL, attachments_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_email_thread ON email_messages(account_email,thread_id,received_at);
    CREATE TABLE IF NOT EXISTS verification_details (
      message_id TEXT PRIMARY KEY REFERENCES email_messages(id) ON DELETE CASCADE,
      payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mail_sort (
      message_id TEXT PRIMARY KEY REFERENCES email_messages(id) ON DELETE CASCADE,
      status TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_email_rfc ON email_messages(account_email,rfc_message_id);
    CREATE TABLE IF NOT EXISTS mail_sender_identity (
      message_id TEXT PRIMARY KEY REFERENCES email_messages(id) ON DELETE CASCADE,
      sender_name TEXT NOT NULL, sender_kind TEXT NOT NULL, organization TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS organization_mail_flags (
      message_id TEXT NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
      category TEXT NOT NULL, organization TEXT NOT NULL, account_key TEXT NOT NULL DEFAULT '',
      account_identifier TEXT NOT NULL DEFAULT '', received_at TEXT NOT NULL,
      PRIMARY KEY(message_id,category,account_key)
    );
    CREATE INDEX IF NOT EXISTS idx_organization_flags ON organization_mail_flags(category,organization,account_key);
    CREATE TABLE IF NOT EXISTS email_chunks (
      chunk_id INTEGER PRIMARY KEY, message_id TEXT NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
      account_email TEXT NOT NULL, received_at TEXT NOT NULL, contextual_header TEXT NOT NULL, chunk_text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_email_chunks_message ON email_chunks(message_id);
    CREATE VIRTUAL TABLE IF NOT EXISTS email_chunks_fts USING fts5(contextual_header,chunk_text,content='email_chunks',content_rowid='chunk_id');
    CREATE TRIGGER IF NOT EXISTS email_chunks_insert AFTER INSERT ON email_chunks BEGIN
      INSERT INTO email_chunks_fts(rowid,contextual_header,chunk_text) VALUES(new.chunk_id,new.contextual_header,new.chunk_text);
    END;
    CREATE TRIGGER IF NOT EXISTS email_chunks_delete AFTER DELETE ON email_chunks BEGIN
      INSERT INTO email_chunks_fts(email_chunks_fts,rowid,contextual_header,chunk_text)
        VALUES('delete',old.chunk_id,old.contextual_header,old.chunk_text);
      DELETE FROM email_chunks_vec WHERE chunk_id=old.chunk_id;
    END;
    CREATE VIRTUAL TABLE IF NOT EXISTS email_chunks_vec USING vec0(chunk_id INTEGER PRIMARY KEY, embedding float[768] distance_metric=cosine);
    CREATE TABLE IF NOT EXISTS entities (
      entity_id TEXT PRIMARY KEY, account_email TEXT NOT NULL, entity_type TEXT NOT NULL,
      canonical_name TEXT NOT NULL, aliases_json TEXT NOT NULL, summary TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS action_proposals (
      proposal_id TEXT PRIMARY KEY, source_message_id TEXT REFERENCES email_messages(id),owner_turn TEXT,
      account_email TEXT NOT NULL, domain TEXT NOT NULL, risk_tier TEXT NOT NULL, action_type TEXT NOT NULL,
      payload_json TEXT NOT NULL, evidence_quote TEXT NOT NULL, rag_citations_json TEXT NOT NULL,
      policy_checks_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'review',
      legacy_event_id TEXT UNIQUE, execution_ref TEXT, execution_error TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_proposals_status ON action_proposals(status,domain);
    CREATE INDEX IF NOT EXISTS idx_proposals_message ON action_proposals(source_message_id,status);
    CREATE TABLE IF NOT EXISTS todos (
      todo_id TEXT PRIMARY KEY, account_email TEXT NOT NULL, title TEXT NOT NULL, due_at TEXT,
      priority TEXT NOT NULL, project_tag TEXT, status TEXT NOT NULL DEFAULT 'open',
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS review_feedback (
      feedback_id INTEGER PRIMARY KEY, proposal_id TEXT NOT NULL REFERENCES action_proposals(proposal_id) ON DELETE CASCADE,
      domain TEXT NOT NULL, account_email TEXT NOT NULL, decision TEXT NOT NULL,
      email_summary TEXT NOT NULL, final_payload_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS review_feedback_vec USING vec0(feedback_id INTEGER PRIMARY KEY, embedding float[768] distance_metric=cosine);
  `);
}

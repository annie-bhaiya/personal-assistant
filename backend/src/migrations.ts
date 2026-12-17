import type { DatabaseSync } from "node:sqlite";
export function migrate(db: DatabaseSync) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS inference_activity(started INTEGER,lane TEXT,model TEXT,elapsed INTEGER,outcome TEXT);
 CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,origin TEXT,scope TEXT,revision TEXT,version TEXT,state TEXT,plan TEXT,created INTEGER);
 CREATE TABLE IF NOT EXISTS run_steps(run TEXT REFERENCES runs(id),stage TEXT,status TEXT,attempts INTEGER,started INTEGER,elapsed INTEGER,refs TEXT,reason TEXT,PRIMARY KEY(run,stage));
 CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,title TEXT,boundary INTEGER,created INTEGER);
 CREATE TABLE IF NOT EXISTS chat_messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,conversation TEXT REFERENCES conversations(id),turn TEXT,role TEXT,body TEXT,created INTEGER,UNIQUE(turn,role));
 CREATE INDEX IF NOT EXISTS chat_order ON chat_messages(conversation,seq);
 CREATE VIRTUAL TABLE IF NOT EXISTS chat_fts USING fts5(body);
 CREATE TRIGGER IF NOT EXISTS chat_text AFTER INSERT ON chat_messages BEGIN
 INSERT INTO chat_fts(rowid,body) VALUES(new.seq,new.body);END;
 CREATE TRIGGER IF NOT EXISTS chat_text_change AFTER UPDATE OF body ON chat_messages BEGIN
 UPDATE chat_fts SET body=new.body WHERE rowid=new.seq; END;
 CREATE TRIGGER IF NOT EXISTS chat_remove AFTER DELETE ON chat_messages BEGIN
 DELETE FROM chat_fts WHERE rowid=old.seq;END;
 CREATE TABLE IF NOT EXISTS previews(token TEXT PRIMARY KEY,session TEXT,conversation TEXT,turn TEXT,action TEXT,args TEXT,version TEXT,expires INTEGER,state TEXT,receipt TEXT);
 CREATE TABLE IF NOT EXISTS snapshots(id TEXT PRIMARY KEY,scope TEXT,items TEXT,created INTEGER);
 CREATE TABLE IF NOT EXISTS tracked_drafts(account TEXT,id TEXT,updated INTEGER,state TEXT,PRIMARY KEY(account,id));
 CREATE TABLE IF NOT EXISTS mail_metadata(message TEXT PRIMARY KEY REFERENCES email_messages(id) ON DELETE CASCADE,recipients TEXT,cc TEXT,is_read INTEGER);
 CREATE TABLE IF NOT EXISTS mail_revisions(message TEXT PRIMARY KEY REFERENCES email_messages(id) ON DELETE CASCADE,revision TEXT);
 CREATE TABLE IF NOT EXISTS chunk_locations(chunk INTEGER PRIMARY KEY REFERENCES email_chunks(chunk_id) ON DELETE CASCADE,revision TEXT,attachment TEXT,start INTEGER,end INTEGER);
 CREATE TABLE IF NOT EXISTS vector_build(generation TEXT,kind TEXT,id INTEGER,embedding BLOB,PRIMARY KEY(generation,kind,id));
 CREATE TRIGGER IF NOT EXISTS purge_chunk_build AFTER DELETE ON email_chunks BEGIN
 DELETE FROM vector_build WHERE kind='email_chunks' AND id=old.chunk_id;END;
 CREATE TRIGGER IF NOT EXISTS purge_feedback_build AFTER DELETE ON review_feedback BEGIN
 DELETE FROM vector_build WHERE kind='review_feedback' AND id=old.feedback_id;END;
 CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY,collection TEXT,path TEXT,revision TEXT,modified INTEGER,status TEXT,parser TEXT);
 CREATE TABLE IF NOT EXISTS passages(id INTEGER PRIMARY KEY AUTOINCREMENT,doc TEXT REFERENCES documents(id) ON DELETE CASCADE,revision TEXT,locator TEXT,body TEXT);
 CREATE INDEX IF NOT EXISTS passages_doc ON passages(doc);
 CREATE VIRTUAL TABLE IF NOT EXISTS passage_fts USING fts5(body,content='passages',content_rowid='id');
 CREATE VIRTUAL TABLE IF NOT EXISTS passage_vec USING vec0(id INTEGER PRIMARY KEY, embedding float[768] distance_metric=cosine);
 CREATE TABLE IF NOT EXISTS passage_generation(id INTEGER PRIMARY KEY REFERENCES passages(id) ON DELETE CASCADE,model TEXT);
 CREATE TRIGGER IF NOT EXISTS passage_insert AFTER INSERT ON passages BEGIN
 INSERT INTO passage_fts(rowid,body) VALUES(new.id,new.body); END;
 CREATE TRIGGER IF NOT EXISTS passage_delete AFTER DELETE ON passages BEGIN
 INSERT INTO passage_fts(passage_fts,rowid,body) VALUES('delete',old.id,old.body);
 DELETE FROM passage_vec WHERE id=old.id; END;
 CREATE TABLE IF NOT EXISTS public_pages(url TEXT PRIMARY KEY,observed INTEGER,article TEXT);
 `);
  // Rebuild the old NOT NULL foreign key once. Keep proposal IDs and feedback references intact.
  if (
    !db
      .prepare("PRAGMA table_info(action_proposals)")
      .all()
      .some((c) => c.name === "owner_turn")
  ) {
    const sql = String(
      db
        .prepare("SELECT sql FROM sqlite_master WHERE name='action_proposals'")
        .get()!.sql,
    );
    db.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE");
    try {
      db.exec(
        sql
          .replace("action_proposals", "new_proposals")
          .replace("source_message_id TEXT NOT NULL", "source_message_id TEXT"),
      );
      db.exec(`INSERT INTO new_proposals SELECT * FROM action_proposals;
 DROP TABLE action_proposals;
 ALTER TABLE new_proposals RENAME TO action_proposals;
 ALTER TABLE action_proposals ADD COLUMN owner_turn TEXT;
 CREATE INDEX idx_proposals_status ON action_proposals(status,domain);
 CREATE INDEX idx_proposals_message ON action_proposals(source_message_id,status);`);
      if (db.prepare("PRAGMA foreign_key_check(action_proposals)").get())
        throw Error("Proposal source migration failed");
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    } finally {
      db.exec("PRAGMA foreign_keys=ON");
    }
  }
}

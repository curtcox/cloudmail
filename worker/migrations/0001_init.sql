-- cloudmail schema (PLAN §4). One D1 database is one instance (one account); a hosted mode would
-- give each tenant its own database rather than add tenant columns everywhere.

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL            -- JSON
);

-- People and sign-in -------------------------------------------------------------------------

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  dba_account TEXT UNIQUE,       -- devicebasedauth.org account; NULL only for local-dev users
  local_name TEXT UNIQUE,        -- local mode only
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  agent_send_approval TEXT NOT NULL DEFAULT 'new_recipients' CHECK (agent_send_approval IN ('always', 'new_recipients', 'never')),
  created_at INTEGER NOT NULL,
  removed_at INTEGER
);

CREATE TABLE invites (
  code_hash TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  mailboxes TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_by TEXT,
  used_at INTEGER
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE signin_states (
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  verifier TEXT NOT NULL,
  invite TEXT,
  return_to TEXT,
  expires_at INTEGER NOT NULL
);

-- DBA credentials seen here (devices, agents, MCP connectors), so they can be listed and paused.
CREATE TABLE credentials (
  id TEXT PRIMARY KEY,           -- DBA credential id (cid)
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,            -- device | access | connector | local
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

-- Domains, mailboxes, addresses --------------------------------------------------------------

CREATE TABLE domains (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  zone_id TEXT,
  routing_status TEXT NOT NULL DEFAULT 'unknown',
  sending_status TEXT NOT NULL DEFAULT 'unknown',
  dns_json TEXT NOT NULL DEFAULT '{}',
  checked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE mailboxes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  retention_days INTEGER NOT NULL DEFAULT 0,   -- 0 keeps mail forever
  created_at INTEGER NOT NULL
);

CREATE TABLE mailbox_members (
  mailbox_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (mailbox_id, user_id)
);
CREATE INDEX mailbox_members_user ON mailbox_members (user_id);

CREATE TABLE addresses (
  id TEXT PRIMARY KEY,
  domain_id TEXT NOT NULL,
  address TEXT NOT NULL UNIQUE,  -- lower case; "*@domain" is the domain's catch-all
  routes TEXT NOT NULL DEFAULT '[]',   -- JSON [{type, target}]
  send_allowed INTEGER NOT NULL DEFAULT 1,
  display_name TEXT NOT NULL DEFAULT '',
  signature TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

-- Messages ------------------------------------------------------------------------------------

CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  mailbox_id TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  subject_norm TEXT NOT NULL DEFAULT '',
  last_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX threads_mailbox_last ON threads (mailbox_id, last_at DESC);
CREATE INDEX threads_subject ON threads (mailbox_id, subject_norm, last_at);

CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,      -- rowid for the FTS index
  id TEXT NOT NULL UNIQUE,
  mailbox_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  message_id_hdr TEXT,
  in_reply_to_hdr TEXT,
  references_hdr TEXT,
  raw_key TEXT,
  parsed_key TEXT,
  recipient TEXT NOT NULL DEFAULT '',          -- envelope recipient (inbound) or from address (outbound)
  from_addr TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '',
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  bcc_json TEXT NOT NULL DEFAULT '[]',
  reply_to TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  sent_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  has_attach INTEGER NOT NULL DEFAULT 0,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  auth_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'received',     -- received | queued | held | sending | sent | failed | bounced | cancelled
  unread INTEGER NOT NULL DEFAULT 0,
  starred INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  trashed INTEGER NOT NULL DEFAULT 0,
  spam INTEGER NOT NULL DEFAULT 0,
  user_id TEXT,                                -- who sent it (outbound)
  credential_id TEXT                           -- which credential sent it (outbound)
);
CREATE INDEX messages_mailbox_time ON messages (mailbox_id, received_at DESC);
CREATE INDEX messages_thread ON messages (thread_id, received_at);
CREATE INDEX messages_msgid ON messages (mailbox_id, message_id_hdr);
CREATE INDEX messages_direction_time ON messages (direction, received_at);

CREATE VIRTUAL TABLE message_fts USING fts5(subject, addrs, body, tokenize = 'unicode61 remove_diacritics 2');

CREATE TABLE labels (
  id TEXT PRIMARY KEY,
  mailbox_id TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#888888',
  created_at INTEGER NOT NULL,
  UNIQUE (mailbox_id, name)
);

CREATE TABLE message_labels (
  message_id TEXT NOT NULL,
  label_id TEXT NOT NULL,
  PRIMARY KEY (message_id, label_id)
);
CREATE INDEX message_labels_label ON message_labels (label_id);

CREATE TABLE contacts (
  address TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  sent_count INTEGER NOT NULL DEFAULT 0,
  last_sent_at INTEGER
);

CREATE TABLE drafts (
  id TEXT PRIMARY KEY,
  mailbox_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  thread_id TEXT,
  json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX drafts_mailbox ON drafts (mailbox_id, updated_at DESC);

CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  mailbox_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  credential_id TEXT,
  from_addr TEXT NOT NULL,
  recipients_json TEXT NOT NULL,
  status TEXT NOT NULL,          -- queued | held | sending | sent | failed | cancelled
  origin TEXT NOT NULL DEFAULT 'user',   -- user | rule | subetha | mirror
  send_after INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT,
  last_error TEXT,
  idempotency_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX outbox_status ON outbox (status, send_after);
CREATE INDEX outbox_provider ON outbox (provider_id);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,         -- who must decide
  kind TEXT NOT NULL,            -- send | rule_enable
  target_id TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  requested_by TEXT NOT NULL,    -- credential id or user id
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT
);
CREATE INDEX approvals_user ON approvals (user_id, status);

CREATE TABLE suppressions (
  id TEXT PRIMARY KEY,
  address TEXT NOT NULL UNIQUE,
  reason TEXT NOT NULL,          -- hard_bounce | soft_bounce | complaint | manual
  source TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER             -- NULL never expires
);

-- Rules and functions ----------------------------------------------------------------------------

CREATE TABLE rules (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('mailbox', 'admin')),
  mailbox_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('rule', 'function')),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'shadow', 'live', 'paused')),
  version INTEGER NOT NULL DEFAULT 1,
  rule_json TEXT,                -- kind = rule
  code_hash TEXT,                -- kind = function (code in R2 at fn/<hash>.js)
  manifest_json TEXT NOT NULL DEFAULT '{}',
  review_json TEXT,
  dry_run_json TEXT,
  paused_reason TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  state_changed_at INTEGER NOT NULL
);
CREATE INDEX rules_scope ON rules (scope, mailbox_id, position);

CREATE TABLE rule_versions (
  rule_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  rule_json TEXT,
  code_hash TEXT,
  manifest_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (rule_id, version)
);

CREATE TABLE function_store (
  rule_id TEXT PRIMARY KEY,
  json TEXT NOT NULL
);

CREATE TABLE traces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT NOT NULL,
  rule_id TEXT,
  step TEXT NOT NULL,            -- filter | route | rule | function | deliver
  version INTEGER,
  shadow INTEGER NOT NULL DEFAULT 0,
  matched INTEGER NOT NULL DEFAULT 0,
  actions_json TEXT NOT NULL DEFAULT '[]',
  detail_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX traces_message ON traces (message_id);
CREATE INDEX traces_rule ON traces (rule_id, at DESC);

CREATE TABLE intents (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  rule_id TEXT,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'pending',   -- pending | applied | refused | failed
  reason TEXT,
  created_at INTEGER NOT NULL,
  applied_at INTEGER
);
CREATE INDEX intents_rule ON intents (rule_id, created_at);
CREATE INDEX intents_target ON intents (kind, target, created_at);

-- Admin: filters, throttles -------------------------------------------------------------------

CREATE TABLE filters (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('block', 'allow')),
  match TEXT NOT NULL CHECK (match IN ('address', 'domain', 'ip')),
  value TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  hits INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (match, value)
);

CREATE TABLE limits (
  id TEXT PRIMARY KEY,           -- direction:level:key
  level TEXT NOT NULL,
  key TEXT NOT NULL,
  direction TEXT NOT NULL,
  per_minute INTEGER NOT NULL,
  per_day INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE paused (
  key TEXT PRIMARY KEY,          -- address:<addr> | credential:<id>
  reason TEXT NOT NULL,
  at INTEGER NOT NULL
);

-- Observability, costs, audit ---------------------------------------------------------------------

CREATE TABLE meters (
  day TEXT NOT NULL,             -- YYYY-MM-DD (UTC)
  product TEXT NOT NULL,         -- cost-model product key (costs.yaml)
  dim_kind TEXT NOT NULL,        -- none | domain | address | user | credential | rule | feature
  dim_id TEXT NOT NULL,
  qty REAL NOT NULL,
  PRIMARY KEY (day, product, dim_kind, dim_id)
);

CREATE TABLE cost_snapshots (
  day TEXT NOT NULL,
  product TEXT NOT NULL,
  source TEXT NOT NULL,          -- billable_usage | graphql
  qty REAL NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  detail_json TEXT NOT NULL DEFAULT '{}',
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (day, product, source)
);

CREATE TABLE send_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  outbox_id TEXT,
  provider_id TEXT,
  recipient TEXT NOT NULL DEFAULT '',
  from_addr TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL,            -- delivered | hard_bounce | soft_bounce | complaint | rejected
  detail_json TEXT NOT NULL DEFAULT '{}',
  at INTEGER NOT NULL
);
CREATE INDEX send_events_from ON send_events (from_addr, at);
CREATE INDEX send_events_at ON send_events (at);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,           -- user:<id> | credential:<id> | system
  credential_id TEXT,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_at ON audit (at DESC);

CREATE TABLE idempotency (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  op TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);

-- Integrations ----------------------------------------------------------------------------------

CREATE TABLE webhooks (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  events_json TEXT NOT NULL,
  mailbox_id TEXT,
  secret TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE mirrors (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,          -- mailbox | label | thread
  source_id TEXT NOT NULL,
  mailbox_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  channel TEXT NOT NULL,
  reply_from TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE mirror_threads (
  mirror_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  chat_ref TEXT NOT NULL,        -- the chat message that starts the mirrored thread
  PRIMARY KEY (mirror_id, thread_id)
);
CREATE INDEX mirror_threads_chat ON mirror_threads (chat_ref);

CREATE TABLE oauth_company_selection (
  flow_key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES "organization"(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_company_selection_expiry ON oauth_company_selection(expires_at);

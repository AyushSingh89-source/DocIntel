begin;
create extension if not exists vector;

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check(email=lower(trim(email))),
  name text not null,
  password_hash text not null,
  system_role text not null default 'user' check(system_role in ('user','admin')),
  email_verified_at timestamptz,
  disabled_at timestamptz,
  created_at timestamptz not null default now()
);

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text unique not null,
  owner_id uuid not null references users,
  created_at timestamptz not null default now()
);

create table organization_members (
  organization_id uuid references organizations,
  user_id uuid not null references users,
  role text not null check(role in ('owner','admin','editor','viewer')),
  primary key(organization_id,user_id),
  created_at timestamptz not null default now()
);

create table workspaces (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations,
  name text not null,
  created_by uuid not null references users,
  permission_revision bigint not null default 0,
  foreign key(organization_id,created_by) references organization_members,
  created_at timestamptz not null default now()
);

create table workspace_members (
  workspace_id uuid not null references workspaces,
  user_id uuid not null references users,
  role text not null check(role in ('owner','admin','editor','viewer')),
  primary key(workspace_id,user_id),
  created_at timestamptz not null default now()
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users,
  device_info text,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table refresh_tokens (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references sessions on delete cascade,
  token_hash text unique not null,
  family_id uuid not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table auth_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users,
  purpose text not null check(purpose in ('verify','reset')),
  token_hash text unique not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create table folders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  name text not null,
  unique(workspace_id,id),
  parent_id uuid check(parent_id<>id),
  foreign key(workspace_id,parent_id) references folders(workspace_id,id),
  created_at timestamptz not null default now()
);

create table tags (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  name text not null,
  unique(workspace_id,id),
  color text,
  unique(workspace_id,name),
  created_at timestamptz not null default now()
);

create table collections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  name text not null,
  unique(workspace_id,id),
  description text,
  created_at timestamptz not null default now()
);

create table documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  owner_id uuid not null references users,
  title text not null,
  visibility text not null default 'private' check(visibility in ('workspace','private')),
  folder_id uuid,
  current_version_id uuid,
  deleted_at timestamptz,
  unique(workspace_id,id),
  foreign key(workspace_id,folder_id) references folders(workspace_id,id),
  created_at timestamptz not null default now()
);

create table document_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  document_id uuid not null,
  foreign key(workspace_id,document_id) references documents(workspace_id,id) on delete cascade,
  version_number integer not null check(version_number>0),
  storage_key text not null unique,
  sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
  mime_type text not null,
  size_bytes bigint not null check(size_bytes>0),
  status text not null default 'queued' check(status in ('queued','processing','retrying','completed','failed')),
  unique(workspace_id,id),
  unique(document_id,version_number),
  unique(document_id,id),
  created_at timestamptz not null default now()
);

alter table documents add foreign key(id,current_version_id) references document_versions(document_id,id) deferrable initially deferred;

create table document_permissions (
  workspace_id uuid not null references workspaces,
  document_id uuid,
  user_id uuid,
  permission text not null check(permission in ('read','edit','manage')),
  granted_by uuid not null references users,
  primary key(document_id,user_id),
  foreign key(workspace_id,document_id) references documents(workspace_id,id) on delete cascade,
  foreign key(workspace_id,user_id) references workspace_members(workspace_id,user_id) on delete cascade,
  created_at timestamptz not null default now()
);

create table document_tags (
  workspace_id uuid not null references workspaces,
  document_id uuid,
  tag_id uuid,
  primary key(document_id,tag_id),
  foreign key(workspace_id,document_id) references documents(workspace_id,id) on delete cascade,
  foreign key(workspace_id,tag_id) references tags(workspace_id,id) on delete cascade,
  created_at timestamptz not null default now()
);

create table collection_documents (
  workspace_id uuid not null references workspaces,
  document_id uuid,
  collection_id uuid,
  primary key(document_id,collection_id),
  foreign key(workspace_id,document_id) references documents(workspace_id,id) on delete cascade,
  foreign key(workspace_id,collection_id) references collections(workspace_id,id) on delete cascade,
  created_at timestamptz not null default now()
);

create table document_pages (
  workspace_id uuid not null references workspaces,
  version_id uuid not null,
  foreign key(workspace_id,version_id) references document_versions(workspace_id,id) on delete cascade,
  page_number integer check(page_number>0),
  extracted_text text not null,
  extraction_method text not null,
  primary key(version_id,page_number),
  created_at timestamptz not null default now()
);

create table document_chunks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  version_id uuid not null,
  foreign key(workspace_id,version_id) references document_versions(workspace_id,id) on delete cascade,
  chunk_index integer not null check(chunk_index>=0),
  content text not null,
  embedding vector(384) not null,
  embedding_model text not null,
  search_vector tsvector generated always as (to_tsvector('english',content)) stored,
  page_start integer check(page_start>0),
  page_end integer check(page_end>=page_start),
  section_title text,
  start_offset integer check(start_offset>=0),
  end_offset integer check(end_offset>=start_offset),
  metadata jsonb not null default '{}',
  unique(version_id,chunk_index),
  unique(version_id,id),
  created_at timestamptz not null default now()
);

create table processing_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  version_id uuid not null,
  foreign key(workspace_id,version_id) references document_versions(workspace_id,id) on delete cascade,
  job_type text not null,
  status text not null,
  attempts integer not null default 0,
  progress integer not null default 0 check(progress between 0 and 100),
  error_code text,
  started_at timestamptz,
  completed_at timestamptz,
  unique(version_id,job_type),
  created_at timestamptz not null default now()
);

create table outbox_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  event_type text not null,
  payload jsonb not null,
  published_at timestamptz,
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);

create table conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  user_id uuid not null references users,
  title text not null,
  updated_at timestamptz default now(),
  unique(workspace_id,id),
  created_at timestamptz not null default now()
);

create table conversation_documents (
  workspace_id uuid not null references workspaces,
  version_id uuid not null,
  foreign key(workspace_id,version_id) references document_versions(workspace_id,id) on delete cascade,
  conversation_id uuid not null,
  foreign key(workspace_id,conversation_id) references conversations(workspace_id,id) on delete cascade,
  primary key(conversation_id,version_id),
  created_at timestamptz not null default now()
);

create table messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  conversation_id uuid not null,
  foreign key(workspace_id,conversation_id) references conversations(workspace_id,id) on delete cascade,
  role text not null check(role in ('user','assistant')),
  content text not null,
  model text,
  status text not null,
  unique(conversation_id,id),
  created_at timestamptz not null default now()
);

create table source_citations (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  message_id uuid not null,
  version_id uuid not null,
  chunk_id uuid not null,
  page_number integer check(page_number>0),
  quote text,
  relevance_score real,
  foreign key(conversation_id,message_id) references messages(conversation_id,id) on delete cascade,
  foreign key(conversation_id,version_id) references conversation_documents on delete cascade,
  foreign key(version_id,chunk_id) references document_chunks(version_id,id) on delete cascade,
  created_at timestamptz not null default now()
);

create table analysis_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  user_id uuid not null references users,
  type text not null,
  status text not null,
  result_json jsonb,
  unique(workspace_id,id),
  created_at timestamptz not null default now()
);

create table analysis_sources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  version_id uuid not null,
  foreign key(workspace_id,version_id) references document_versions(workspace_id,id) on delete cascade,
  analysis_id uuid not null,
  foreign key(workspace_id,analysis_id) references analysis_runs(workspace_id,id) on delete cascade,
  chunk_id uuid,
  claim_reference text,
  foreign key(version_id,chunk_id) references document_chunks(version_id,id) on delete cascade,
  created_at timestamptz not null default now()
);

create table usage_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  user_id uuid not null references users,
  operation text not null,
  latency_ms real,
  token_count integer,
  cache_hit boolean,
  created_at timestamptz not null default now()
);

create table audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references workspaces,
  user_id uuid references users,
  action text not null,
  resource_type text,
  resource_id uuid,
  metadata jsonb,
  created_at timestamptz not null default now()
);

create table retrieval_metrics (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references messages on delete cascade,
  retrieval_ms real,
  candidate_count integer,
  top_k integer,
  model text,
  created_at timestamptz not null default now()
);

create index chunks_semantic on document_chunks using hnsw (embedding vector_cosine_ops);
create index chunks_keywords on document_chunks using gin (search_vector);
create index library on documents(workspace_id,created_at desc,id) where deleted_at is null;
create index duplicates on document_versions(workspace_id,sha256);
create index history on messages(conversation_id,created_at,id);
create index pending on outbox_events(created_at) where published_at is null;
create index memberships on workspace_members(user_id);
create index active_sessions on sessions(user_id) where revoked_at is null;
create index jobs_by_status on processing_jobs(status,created_at);
commit;

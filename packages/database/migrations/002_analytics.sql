create index if not exists usage_by_member on usage_logs(workspace_id,user_id,created_at desc);
create index if not exists library_by_owner on documents(workspace_id,owner_id,created_at desc,id) where deleted_at is null;
create index if not exists reports_by_owner on analysis_runs(workspace_id,user_id,created_at desc,id);
create index if not exists chats_by_owner on conversations(workspace_id,user_id,updated_at desc,id);
create index if not exists analysis_by_version on analysis_sources(version_id);
create index if not exists conversation_by_version on conversation_documents(version_id);

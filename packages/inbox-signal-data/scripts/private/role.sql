-- Provision once in the dedicated database. Leave the role disabled until
-- the operator separately configures a login and a private Worker binding.
BEGIN;
CREATE ROLE inbox_signal_content NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA public TO inbox_signal_content;
GRANT SELECT (id, provider, provider_account_id, provider_state, archive_state),
  UPDATE (updated_at) ON mailbox_account TO inbox_signal_content;
GRANT SELECT (id, cursor, account_id, resource_kind),
  UPDATE (cursor, last_successful_at, updated_at) ON provider_sync_state TO inbox_signal_content;
GRANT SELECT, INSERT, DELETE ON mail_message, mail_attachment, content_object, content_hash
  TO inbox_signal_content;
GRANT UPDATE (archive_state, deletion_requested_at, recovery_until)
  ON content_object TO inbox_signal_content;
GRANT SELECT (account_id, message_id, content_object_id, attachment_id)
  ON evidence TO inbox_signal_content;
GRANT SELECT (account_id) ON action_proposal TO inbox_signal_content;
GRANT INSERT ON audit_event TO inbox_signal_content;
COMMIT;

-- Migration: key_property_managers_by_resident_id
-- Created: 2026-11-30 15:59:12

-- ProfileNJ's docs say to use resident_id as the foreign key
-- It stays server-side and not given to user as it identifies the same resident across every state app.
TRUNCATE property_manager_sessions, property_managers;

ALTER TABLE property_manager_sessions
  DROP COLUMN property_manager_id,
  ADD COLUMN resident_id UUID NOT NULL;

ALTER TABLE property_managers
  DROP COLUMN id,
  DROP CONSTRAINT property_managers_resident_id_key,
  ADD PRIMARY KEY (resident_id);

ALTER TABLE property_manager_sessions
  ADD FOREIGN KEY (resident_id) REFERENCES property_managers (resident_id) ON DELETE CASCADE;

-- Migration: require_property_manager_phone
-- Created: 2026-12-01 11:35:13

-- ProfileNJ confirmed that the phone scope always sends phone_number, since residents must fill it in
ALTER TABLE property_managers ALTER COLUMN phone_number SET NOT NULL;

-- Safe borrower uniqueness & lookup indexes (preserves existing historical records if duplicates exist)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM borrowers
    WHERE deleted_at IS NULL
    GROUP BY id_type, id_number
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS borrowers_id_type_id_number_active_uidx
      ON borrowers (id_type, id_number)
      WHERE deleted_at IS NULL;
  ELSE
    CREATE INDEX IF NOT EXISTS borrowers_id_type_id_number_idx
      ON borrowers (id_type, id_number)
      WHERE deleted_at IS NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM borrowers
    WHERE deleted_at IS NULL
    GROUP BY regexp_replace(phone, '^\+?233|^0', '')
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS borrowers_phone_norm_active_uidx
      ON borrowers ((regexp_replace(phone, '^\+?233|^0', '')))
      WHERE deleted_at IS NULL;
  ELSE
    CREATE INDEX IF NOT EXISTS borrowers_phone_idx
      ON borrowers (phone)
      WHERE deleted_at IS NULL;
  END IF;
END $$;

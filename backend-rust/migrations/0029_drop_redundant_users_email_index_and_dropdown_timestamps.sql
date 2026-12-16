BEGIN;

-- Running upgrade 0028 -> 0029

DROP INDEX IF EXISTS ix_users_email;

ALTER TABLE dropdown_options
    DROP COLUMN IF EXISTS created_at,
    DROP COLUMN IF EXISTS updated_at;

UPDATE alembic_version SET version_num='0029' WHERE alembic_version.version_num = '0028';

COMMIT;

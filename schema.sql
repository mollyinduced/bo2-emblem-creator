-- MariaDB schema for the BO2 Emblem Editor.
-- The API auto-creates these tables on startup, so this file is for reference / manual setup.
--
-- One-time setup on your VPS:
--   sudo mysql
--   > SOURCE /path/to/schema.sql;      -- or paste the statements below
--   Then create a least-privilege user and point .env at it (see the CREATE USER block).

CREATE DATABASE IF NOT EXISTS emblems CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE emblems;

CREATE TABLE IF NOT EXISTS presets (
	file        VARCHAR(80)  NOT NULL PRIMARY KEY,
	name        VARCHAR(120) NOT NULL DEFAULT '',
	author      VARCHAR(80)  NOT NULL DEFAULT '',
	sort_order  INT          NOT NULL DEFAULT 0,
	data        MEDIUMBLOB   NOT NULL,           -- the raw .emblem bytes (~2 KB)
	created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS submissions (
	id           CHAR(16)     NOT NULL PRIMARY KEY,
	username     VARCHAR(64)  NOT NULL DEFAULT '',
	title        VARCHAR(120) NOT NULL DEFAULT '',
	description  VARCHAR(600) NOT NULL DEFAULT '',
	size         INT          NOT NULL DEFAULT 0,
	data         MEDIUMBLOB   NOT NULL,
	submitted_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Least-privilege app user (edit the password, then set the same in .env):
-- CREATE USER IF NOT EXISTS 'emblem_app'@'127.0.0.1' IDENTIFIED BY 'CHANGE_ME';
-- GRANT SELECT, INSERT, UPDATE, DELETE ON emblems.* TO 'emblem_app'@'127.0.0.1';
-- FLUSH PRIVILEGES;

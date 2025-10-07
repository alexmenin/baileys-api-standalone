-- Criar usuário codechat, se não existir
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'codechat') THEN
    CREATE USER codechat WITH PASSWORD 'BlN1qUp7mUSU002wja4L' CREATEDB;
  END IF;
END
$$;

-- Criar banco de dados codechat, se não existir
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_database WHERE datname = 'codechat') THEN
    CREATE DATABASE codechat OWNER codechat;
  END IF;
END
$$;

-- Conectar ao banco de dados codechat
\connect codechat

-- Verificar se a tabela SequelizeMeta existe, caso contrário criá-la
CREATE TABLE IF NOT EXISTS "SequelizeMeta" (
  "name" character varying(255) NOT NULL,
  PRIMARY KEY ("name")
);

-- Verificar se a tabela Whatsapps existe, caso contrário criá-la
CREATE TABLE IF NOT EXISTS "Whatsapps" (
  "id" SERIAL PRIMARY KEY,
  "name" TEXT NOT NULL UNIQUE,
  "session" TEXT,
  "qrcode" TEXT,
  "status" VARCHAR(255) NOT NULL DEFAULT 'PENDING',
  "retries" INTEGER DEFAULT 0,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Inserir migração na tabela SequelizeMeta, se ainda não existir
INSERT INTO "SequelizeMeta" ("name")
SELECT '20230601000000-init-db.js'
WHERE NOT EXISTS (
  SELECT 1 FROM "SequelizeMeta" WHERE "name" = '20230601000000-init-db.js'
);

-- Conceder privilégios ao usuário codechat
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO codechat;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO codechat; 
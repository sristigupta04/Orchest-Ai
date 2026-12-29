#!/bin/bash
# Creates the test database on first container start (when the data volume is empty).
set -e

TEST_DB="${POSTGRES_TEST_DB:-orchestai_test}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  SELECT 'CREATE DATABASE ${TEST_DB}'
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${TEST_DB}')\gexec
EOSQL

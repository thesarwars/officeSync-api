#!/bin/bash

# Script to reset database and run migrations from scratch
# Use this for development only!

set -e

echo "Resetting database..."

# Load environment variables
if [ -f .env ]; then
  export $(cat .env | grep -v '^#' | xargs)
fi

DB_HOST=${DB_HOST:-localhost}
DB_PORT=${DB_PORT:-5432}
DB_USER=${DB_USER:-officesync}
DB_PASSWORD=${DB_PASSWORD:-officesync}
DB_NAME=${DB_NAME:-officesync}

echo "Database: $DB_NAME on $DB_HOST:$DB_PORT"

# Terminate all connections to the database
echo "Terminating active connections..."
docker exec -e PGPASSWORD=$DB_PASSWORD officesync-db-1 psql -U $DB_USER -d postgres -c "SELECT pg_terminate_backend(pg_stat_activity.pid) FROM pg_stat_activity WHERE pg_stat_activity.datname = '$DB_NAME' AND pid <> pg_backend_pid();" 2>/dev/null || true

# Drop database
echo "Dropping database..."
docker exec -e PGPASSWORD=$DB_PASSWORD officesync-db-1 psql -U $DB_USER -d postgres -c "DROP DATABASE IF EXISTS $DB_NAME;"

# Create database
echo "Creating database..."
docker exec -e PGPASSWORD=$DB_PASSWORD officesync-db-1 psql -U $DB_USER -d postgres -c "CREATE DATABASE $DB_NAME;"

# Run migrations
echo "Running migrations..."
pnpm drizzle-kit push

echo "Database reset complete!"

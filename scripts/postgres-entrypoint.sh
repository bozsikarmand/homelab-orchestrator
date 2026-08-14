#!/bin/sh
set -e

# Read Postgres password from Docker secret if the env var is not already set.
if [ -z "${POSTGRES_PASSWORD:-}" ] && [ -f /run/secrets/postgres_password ]; then
  POSTGRES_PASSWORD=$(cat /run/secrets/postgres_password)
  export POSTGRES_PASSWORD
fi

# Generate a self-signed TLS certificate for Postgres if one does not already
# exist in PGDATA. Postgres enables SSL automatically when server.crt and
# server.key are present in its data directory.
#
# The generated certificate is used only for encrypting connections between
# the API and Postgres on the internal Docker network. The CA certificate is
# mounted into the API container via a shared volume so Node.js/pg can verify
# the server certificate when sslmode is set to verify-ca or verify-full.

CERT_DIR="${PGDATA:-/var/lib/postgresql/data}"
CA_DIR="${POSTGRES_CA_DIR:-/var/lib/postgresql/ca}"

if [ ! -f "${CERT_DIR}/server.crt" ] || [ ! -f "${CERT_DIR}/server.key" ]; then
  echo "Generating Postgres TLS certificate..."
  mkdir -p "${CERT_DIR}" "${CA_DIR}"

  # Ensure openssl is available in the postgres:alpine image.
  if ! command -v openssl >/dev/null 2>&1; then
    apk add --no-cache openssl
  fi

  # Generate a CA key/certificate and a server certificate signed by it.
  openssl genrsa -out "${CA_DIR}/ca.key" 2048 2>/dev/null
  openssl req -new -x509 -days 3650 -key "${CA_DIR}/ca.key" \
    -out "${CA_DIR}/ca.crt" -subj "/CN=homelab-postgres-ca" 2>/dev/null

  openssl genrsa -out "${CERT_DIR}/server.key" 2048 2>/dev/null
  openssl req -new -key "${CERT_DIR}/server.key" \
    -out "${CERT_DIR}/server.csr" -subj "/CN=postgres" 2>/dev/null
  openssl x509 -req -days 3650 -in "${CERT_DIR}/server.csr" \
    -CA "${CA_DIR}/ca.crt" -CAkey "${CA_DIR}/ca.key" -CAcreateserial \
    -out "${CERT_DIR}/server.crt" 2>/dev/null

  rm -f "${CERT_DIR}/server.csr" "${CA_DIR}/ca.srl" "${CA_DIR}/ca.key"
  chmod 600 "${CERT_DIR}/server.key"
  chmod 644 "${CERT_DIR}/server.crt" "${CA_DIR}/ca.crt"
  chown postgres:postgres "${CERT_DIR}/server.key" "${CERT_DIR}/server.crt"

  echo "Postgres TLS certificate generated."
fi

exec docker-entrypoint.sh "$@"

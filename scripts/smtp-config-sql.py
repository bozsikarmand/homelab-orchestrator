#!/usr/bin/env python3
"""Generate the SQL that wires the orchestrator SMTP configuration.

Reads environment variables (shipped in a printf %q-escaped env file by
post-deploy.sh, never via command-line interpolation) and prints INSERT ...
ON CONFLICT statements on stdout, ready to pipe into psql.

Required env: SMTP_CFG_HOST, SMTP_CFG_PORT, SMTP_CFG_USER, SMTP_CFG_FROM,
SMTP_CFG_PASS
"""
import json
import os
import sys

keys = ["SMTP_CFG_HOST", "SMTP_CFG_PORT", "SMTP_CFG_USER", "SMTP_CFG_FROM", "SMTP_CFG_PASS"]
missing = [k for k in keys if not os.environ.get(k)]
if missing:
    sys.stderr.write("missing env: %s\n" % ", ".join(missing))
    sys.exit(1)

host, port, user, from_addr, pw = (os.environ[k] for k in keys)


def row(key: str, val: str) -> str:
    # The value column holds JSON text (e.g. the JSON string "smtp.resend.com"
    # including its double quotes), wrapped in a single-quoted SQL literal.
    inner = json.dumps(val).replace("'", "''")
    return (
        'INSERT INTO system_config (id, key, value, encrypted, "updatedAt") VALUES '
        f"(gen_random_uuid(), '{key}', '{inner}', false, now()) "
        'ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, encrypted = false, '
        '"updatedAt" = now();'
    )


print("\n".join([row("smtp.host", host), row("smtp.port", port), row("smtp.user", user), row("smtp.from", from_addr), row("smtp.pass", pw)]))

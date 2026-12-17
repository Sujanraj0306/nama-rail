#!/usr/bin/env bash
# Simulated AWS without Docker: moto (Python) provides DynamoDB; the Nama Rail server runs against it.
set -euo pipefail
pip install -q "moto[server]" 2>/dev/null || pip3 install -q "moto[server]"
(moto_server -p 4566 >/tmp/moto.log 2>&1 &) ; sleep 2
export AWS_ENDPOINT_URL=http://localhost:4566 AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_REGION=ap-southeast-2 TABLE=nama-rail
npm run build:api >/dev/null && npm run build:web >/dev/null
echo "Nama Rail on http://localhost:${PORT:-3001} (simulated AWS)"
CREATE_TABLE=1 PORT=${PORT:-3001} TICK_MS=${TICK_MS:-15000} LLM_PROVIDER=${LLM_PROVIDER:-off} node backend/dist/server/index.mjs

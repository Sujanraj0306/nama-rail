#!/usr/bin/env bash
# Lists bug reports sent from the app (Account -> Report a bug, or the crash screen), newest first.
# Usage: scripts/list-bugs.sh [YYYY-MM] (default: this month). Needs the AWS CLI with the deploy profile (AWS_PROFILE=nama).
set -euo pipefail
MONTH=${1:-$(date -u +%Y-%m)}
TABLE=$(aws cloudformation describe-stack-resource --stack-name nama-rail --logical-resource-id Table --region ap-southeast-2 --query StackResourceDetail.PhysicalResourceId --output text)
aws dynamodb query --table-name "$TABLE" --region ap-southeast-2 --no-scan-index-forward \
  --key-condition-expression "pk = :p" --expression-attribute-values "{\":p\":{\"S\":\"BUG#$MONTH\"}}" --output json |
python3 -c '
import json, sys
for it in json.load(sys.stdin)["Items"]:
    g = lambda k: it.get(k, {}).get("S", "")
    print(f"--- {g(\"id\")}  {g(\"sk\")[:19]}  page {g(\"page\")}  v {g(\"version\")}  {\"[screenshot]\" if g(\"image\") else \"\"}")
    print("what:", g("what"))
    if g("steps"): print("steps:", g("steps"))
    if g("contact"): print("contact:", g("contact"))
    if g("error"): print("error:", g("error")[:300])
'

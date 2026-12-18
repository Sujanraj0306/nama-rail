#!/usr/bin/env bash
# Deploy Nama Rail from AWS CloudShell (uses the console login, no access keys needed).
set -euo pipefail
export AWS_REGION=${AWS_REGION:-ap-south-1} STACK=${STACK:-nama-rail}
echo "== account: $(aws sts get-caller-identity --query Account --output text)  region: $AWS_REGION"
npm ci --no-audit --no-fund --loglevel=error
npx vitest run && npm run sim
# the API function also carries the web app (served from it when CloudFront is off: UseCdn=false)
npm run build:lambda
# VAPID keys for web push: generated here, kept in SSM so redeploys reuse them
if ! aws ssm get-parameter --name /nama-rail/vapid >/dev/null 2>&1; then
  K=$(npx --yes web-push generate-vapid-keys --json)
  aws ssm put-parameter --name /nama-rail/vapid --type SecureString --value "$K" >/dev/null
fi
V=$(aws ssm get-parameter --name /nama-rail/vapid --with-decryption --query Parameter.Value --output text)
PUB=$(echo "$V" | node -pe 'JSON.parse(require("fs").readFileSync(0)).publicKey'); PRIV=$(echo "$V" | node -pe 'JSON.parse(require("fs").readFileSync(0)).privateKey')
# Claude via Bedrock (IAM, no key) if model access works, else off
LLM=off
if aws bedrock-runtime invoke-model --model-id "${BEDROCK_MODEL:-apac.anthropic.claude-haiku-4-5-20251001-v1:0}" --cli-binary-format raw-in-base64-out \
  --body '{"anthropic_version":"bedrock-2023-05-31","max_tokens":5,"messages":[{"role":"user","content":"ok"}]}' /tmp/b.json >/dev/null 2>&1; then LLM=bedrock; fi
echo "== LLM provider: $LLM"
# UseCdn is passed every time (SAM would otherwise keep the stack's previous value). New accounts often cannot create
# CloudFront yet: USE_CDN=false (the default) serves the app from API Gateway, still https.
sam deploy --template-file template.yaml --stack-name $STACK --resolve-s3 --capabilities CAPABILITY_IAM --region $AWS_REGION \
  --no-fail-on-empty-changeset --no-confirm-changeset \
  --parameter-overrides VapidPublic="$PUB" VapidPrivate="$PRIV" LlmProvider="$LLM" UseCdn="${USE_CDN:-false}" \
  BedrockModel="${BEDROCK_MODEL:-apac.anthropic.claude-haiku-4-5-20251001-v1:0}"
# Lambda makes its log groups with no expiry: keep 14 days (logs hold masked numbers and request ids only)
for g in $(aws logs describe-log-groups --log-group-name-prefix "/aws/lambda/$STACK-" --query 'logGroups[].logGroupName' --output text); do
  aws logs put-retention-policy --log-group-name "$g" --retention-in-days 14 || echo "== could not set log retention on $g"
done
out() { aws cloudformation describe-stacks --stack-name $STACK --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
B=$(out WebBucketName)
if [ -n "$B" ] && [ "$B" != None ]; then  # only with CloudFront: the bucket exists then
  aws s3 sync apps/web/dist "s3://$B" --delete --cache-control "public,max-age=31536000,immutable" --exclude index.html --exclude sw.js --exclude manifest.webmanifest --only-show-errors
  aws s3 cp apps/web/dist/index.html "s3://$B/index.html" --cache-control no-cache --only-show-errors
  for f in sw.js manifest.webmanifest; do [ -f apps/web/dist/$f ] && aws s3 cp apps/web/dist/$f "s3://$B/$f" --cache-control no-cache --only-show-errors; done
  aws cloudfront create-invalidation --distribution-id "$(out DistributionId)" --paths "/*" >/dev/null
fi
echo "== WhatsApp: set the WaToken and WaAppSecret parameters (sam deploy --parameter-overrides …) or the webhook stays shut"
URL=$(out AppUrl); echo "== live: $URL"
sleep 15; curl -fsS "$URL/api/health" && echo
TOKEN=$(curl -fsS -X POST "$URL/api/trips" -H 'content-type: application/json' -d '{"demo":true}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
curl -fsS "$URL/api/trips/$TOKEN" | node -pe 'const v=JSON.parse(require("fs").readFileSync(0)); "smoke ok: "+v.legs.length+" legs, level "+v.level'
echo "== demo: $URL/t/$TOKEN"
echo "== feasibility (from Mumbai):"; node scripts/feasibility.mjs || true

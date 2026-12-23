#!/usr/bin/env bash
# Store one hub secret in Secret Manager without it showing on screen or in shell history, and let the hub read it.
#   bash scripts/gcp/set-secret.sh llm-hub-groq-api-key
#   bash scripts/gcp/set-secret.sh llm-hub-master-key --generate   # makes a long random admin key for you
# Run it again to replace a value (adds a new version and disables the old one). Names: docs/setup.md, step 4.
set -euo pipefail
NAME="${1:?usage: set-secret.sh <name> [--generate]}"
case "$NAME" in
  llm-hub-master-key|llm-hub-database-url|llm-hub-groq-api-key|llm-hub-cerebras-api-key|\
  llm-hub-gemini-api-key|llm-hub-openrouter-api-key|llm-hub-nebius-api-key|llm-hub-anthropic-api-key|llm-hub-redis-url) ;;
  *) echo "Unknown name: $NAME (see docs/setup.md, step 4)" >&2; exit 1 ;;
esac
PROJECT_ID="$(gcloud config get-value project 2>/dev/null)"
RUNTIME="llm-hub-runtime@$PROJECT_ID.iam.gserviceaccount.com"
DEPLOYER="llm-hub-deployer@$PROJECT_ID.iam.gserviceaccount.com"

if [ "${2:-}" = "--generate" ]; then
  [ "$NAME" = llm-hub-master-key ] || { echo "--generate is only for llm-hub-master-key" >&2; exit 1; }
  value="sk-$(openssl rand -hex 32)"
else
  read -rsp "Paste the value for $NAME, then press Enter: " value; echo
fi
[ -n "$value" ] || { echo "Empty value, nothing saved." >&2; exit 1; }

if gcloud secrets describe "$NAME" >/dev/null 2>&1; then
  old="$(gcloud secrets versions list "$NAME" --filter state=ENABLED --format 'value(name)' | tr '\n' ' ')"
  printf '%s' "$value" | gcloud secrets versions add "$NAME" --data-file=- >/dev/null
  for v in $old; do gcloud secrets versions disable "$v" --secret "$NAME" >/dev/null; done
else
  printf '%s' "$value" | gcloud secrets create "$NAME" --replication-policy automatic --data-file=- >/dev/null
fi
unset value

gcloud secrets add-iam-policy-binding "$NAME" --member "serviceAccount:$RUNTIME" \
  --role roles/secretmanager.secretAccessor >/dev/null
if [ "$NAME" = llm-hub-master-key ]; then   # the deploy's live smoke test makes and deletes a throwaway key with it
  gcloud secrets add-iam-policy-binding "$NAME" --member "serviceAccount:$DEPLOYER" \
    --role roles/secretmanager.secretAccessor >/dev/null
fi
echo "Saved $NAME. The next deploy picks it up (Actions > Deploy to Cloud Run > Run workflow)."

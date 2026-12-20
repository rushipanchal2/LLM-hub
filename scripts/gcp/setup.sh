#!/usr/bin/env bash
# One-time Google Cloud setup for the LLM hub. Run it in Cloud Shell, as the project owner:
#   git clone https://github.com/sagebold99-gif/llm-hub.git && cd llm-hub
#   bash scripts/gcp/setup.sh ai-acedemy
# Safe to run again: every step skips what already exists. Creates no keys: GitHub Actions signs in with
# Workload Identity Federation, only from this repository's main branch. Walkthrough: docs/setup.md.
set -euo pipefail

PROJECT_ID="${1:?usage: setup.sh <PROJECT_ID>}"
REGION="${REGION:-asia-south1}"
REPO="sagebold99-gif/llm-hub"
REPO_ID="${REPO_ID:-REPLACE_WITH_REPO_ID}"   # GitHub's numeric id for $REPO; survives renames, can't be re-registered
AR_REPO="llm-hub"
POOL="github"                                 # the pool AI Academy already made; one provider per repository
PROVIDER="llm-hub"

[[ "$REPO_ID" =~ ^[0-9]+$ ]] || { echo "REPO_ID is not set: see docs/setup.md, step 2" >&2; exit 1; }

gcloud config set project "$PROJECT_ID" >/dev/null
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
say() { printf '\n== %s\n' "$*"; }

say "Turning on the services the hub needs"
gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com \
  iamcredentials.googleapis.com sts.googleapis.com iam.googleapis.com

say "Image store (Artifact Registry, $REGION), keeping only recent images"
if ! gcloud artifacts repositories describe "$AR_REPO" --location "$REGION" >/dev/null 2>&1; then
  gcloud artifacts repositories create "$AR_REPO" --repository-format docker --location "$REGION" \
    --description "LLM hub container images"
fi
policy="$(mktemp)"
cat > "$policy" <<'JSON'
[
  {"name": "keep-recent", "action": {"type": "Keep"}, "mostRecentVersions": {"keepCount": 3}},
  {"name": "delete-older", "action": {"type": "Delete"}, "condition": {"tagState": "any", "olderThan": "7d"}}
]
JSON
gcloud artifacts repositories set-cleanup-policies "$AR_REPO" --location "$REGION" --policy "$policy" --no-dry-run >/dev/null
rm -f "$policy"

say "Service accounts"
created=0
sa() { gcloud iam service-accounts describe "$1@$PROJECT_ID.iam.gserviceaccount.com" >/dev/null 2>&1 ||
         { gcloud iam service-accounts create "$1" --display-name "$2" && created=1; }; }
sa llm-hub-deployer "GitHub Actions deploys the LLM hub"
sa llm-hub-runtime  "LLM hub at runtime"
DEPLOYER="llm-hub-deployer@$PROJECT_ID.iam.gserviceaccount.com"
RUNTIME="llm-hub-runtime@$PROJECT_ID.iam.gserviceaccount.com"
[ "$created" = 1 ] && { echo "Waiting 20 s for the new accounts to be visible to IAM"; sleep 20; }

bind() { gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:$1" --role "$2" --condition None >/dev/null; }
bind "$DEPLOYER" roles/run.admin                 # deploy the service and make its address public
bind "$DEPLOYER" roles/secretmanager.viewer      # see which secrets exist (names, not values)
gcloud artifacts repositories add-iam-policy-binding "$AR_REPO" --location "$REGION" \
  --member "serviceAccount:$DEPLOYER" --role roles/artifactregistry.writer >/dev/null   # push to this registry only
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME" \
  --member "serviceAccount:$DEPLOYER" --role roles/iam.serviceAccountUser >/dev/null  # run the hub as the runtime account
# The runtime account gets each secret one by one (scripts/gcp/set-secret.sh), never all secrets in the project.

say "One Google identity per app (hubc-<app>), the only callers the private hub lets in besides you"
# apps.yaml lists the apps; for each, an identity that may call the hub and nothing else. The deploy grants it
# run.invoker on the hub. An app whose entry has github_repo_id signs in from that repo's GitHub Actions (main branch)
# with no key file; any other app uses a key file made with scripts/gcp/caller-key.sh.
apps="$(python3 - <<'PY'
import yaml
apps = yaml.safe_load(open("apps.yaml"))["apps"]
print(" ".join("%s:%s" % (name, spec.get("github_repo_id", "")) for name, spec in apps.items()))
PY
)"
created=0
for entry in $apps; do
  app="${entry%%:*}"
  sa "hubc-$app" "LLM hub caller: $app"
done
[ "$created" = 1 ] && { echo "Waiting 20 s for the new accounts to be visible to IAM"; sleep 20; }
for entry in $apps; do
  app="${entry%%:*}"; repo_id="${entry#*:}"
  caller="hubc-$app@$PROJECT_ID.iam.gserviceaccount.com"
  # Long jobs mint fresh Google ID tokens for themselves as they run (GitHub's are only valid 10 minutes).
  gcloud iam service-accounts add-iam-policy-binding "$caller" --member "serviceAccount:$caller" \
    --role roles/iam.serviceAccountOpenIdTokenCreator >/dev/null
  if [ -n "$repo_id" ]; then
    gcloud iam service-accounts add-iam-policy-binding "$caller" --role roles/iam.workloadIdentityUser \
      --member "principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$POOL/attribute.repository_id/$repo_id" >/dev/null
    echo "  $app: signs in from GitHub repo id $repo_id (main branch), no key file"
  else
    echo "  $app: needs a key file when you move it (bash scripts/gcp/caller-key.sh $app)"
  fi
done

say "GitHub sign-in without keys: only $REPO, only its main branch"
gcloud iam workload-identity-pools describe "$POOL" --location global >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools create "$POOL" --location global --display-name "GitHub Actions"
if ! gcloud iam workload-identity-pools providers describe "$PROVIDER" --location global \
     --workload-identity-pool "$POOL" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers create-oidc "$PROVIDER" --location global \
    --workload-identity-pool "$POOL" --display-name "LLM hub repo" \
    --issuer-uri "https://token.actions.githubusercontent.com" \
    --attribute-mapping "google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref" \
    --attribute-condition "assertion.repository_id == '$REPO_ID' && assertion.ref == 'refs/heads/main'"
fi
gcloud iam service-accounts add-iam-policy-binding "$DEPLOYER" --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$POOL/attribute.repository_id/$REPO_ID" >/dev/null

cat <<OUT

Done. Next, in GitHub: $REPO > Settings > Secrets and variables > Actions > Variables tab, add:

  GCP_PROJECT_ID    $PROJECT_ID
  GCP_WIF_PROVIDER  projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$POOL/providers/$PROVIDER
  GCP_DEPLOY_SA     $DEPLOYER

Then store the secrets (docs/setup.md, step 4) with: bash scripts/gcp/set-secret.sh <name>
Nothing deploys until GCP_PROJECT_ID is set.

For AI Academy (sagebold99-gif/Ai-academy > Settings > Secrets and variables > Actions > Variables), later:
  CONTENT_LLM_HUB_SA  hubc-academy-content@$PROJECT_ID.iam.gserviceaccount.com
OUT

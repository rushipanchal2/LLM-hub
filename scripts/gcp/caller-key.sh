#!/usr/bin/env bash
# Make a key file for an app that runs outside Google Cloud and GitHub Actions (e.g. LinkAgent on the Oracle VM),
# so it can sign in to Google and reach the private hub. The key can only call the hub: its identity hubc-<app> has
# no other rights. Run in Cloud Shell:  bash scripts/gcp/caller-key.sh linkagent
# Then copy the file to the app's machine (never into a repo), set GOOGLE_APPLICATION_CREDENTIALS to its path,
# and delete it from Cloud Shell. To revoke: gcloud iam service-accounts keys delete <key id> --iam-account <email>
set -euo pipefail
APP="${1:?usage: caller-key.sh <app from apps.yaml>}"
PROJECT_ID="$(gcloud config get-value project 2>/dev/null)"
CALLER="hubc-$APP@$PROJECT_ID.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$CALLER" >/dev/null 2>&1 ||
  { echo "No identity $CALLER: add $APP to apps.yaml and run scripts/gcp/setup.sh first" >&2; exit 1; }
OUT="$HOME/hubc-$APP-key.json"
umask 077
gcloud iam service-accounts keys create "$OUT" --iam-account "$CALLER" >/dev/null
echo "Key file: $OUT (readable only by you). Copy it to the app's machine, then: rm $OUT"

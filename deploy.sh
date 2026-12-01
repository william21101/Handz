#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

SERVICE_NAME="${SERVICE_NAME:-handz}"
REGION="${REGION:-us-west1}"
PROJECT_ID="${PROJECT_ID:-handz-bridge-261130}"
ALLOWED_ORIGIN="${ALLOWED_ORIGIN:-}"

if ! command -v gcloud >/dev/null 2>&1; then
  echo "Error: gcloud CLI is not installed or not in PATH." >&2
  echo "Install it from https://cloud.google.com/sdk/docs/install and retry." >&2
  exit 1
fi

DEPLOY_ARGS=(
  run deploy "$SERVICE_NAME"
  --source .
  --region "$REGION"
  --allow-unauthenticated
  --session-affinity
  --max-instances 1
  --timeout 3600
  --memory 512Mi
  --port 8080
)

DESCRIBE_ARGS=(
  run services describe "$SERVICE_NAME"
  --region "$REGION"
  --format='value(status.url)'
)

if [[ -n "$PROJECT_ID" ]]; then
  DEPLOY_ARGS+=(--project "$PROJECT_ID")
  DESCRIBE_ARGS+=(--project "$PROJECT_ID")
fi

if [[ -n "$ALLOWED_ORIGIN" ]]; then
  if [[ "$ALLOWED_ORIGIN" == *,* ]]; then
    DEPLOY_ARGS+=(--set-env-vars "^|^ALLOWED_ORIGIN=${ALLOWED_ORIGIN}")
  else
    DEPLOY_ARGS+=(--set-env-vars "ALLOWED_ORIGIN=${ALLOWED_ORIGIN}")
  fi
fi

echo "Deploying '${SERVICE_NAME}' to Google Cloud Run (region: ${REGION}${PROJECT_ID:+, project: ${PROJECT_ID}})..."

gcloud "${DEPLOY_ARGS[@]}"

SERVICE_URL="$(gcloud "${DESCRIBE_ARGS[@]}")"

echo ""
echo "Deployment complete!"
echo "Service URL: ${SERVICE_URL}"

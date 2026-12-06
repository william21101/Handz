#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

SERVICE_NAME="${SERVICE_NAME:-handz}"
REGION="${REGION:-us-west1}"
PROJECT_ID="${PROJECT_ID:-handz-bridge-261130}"
ALLOWED_ORIGIN="${ALLOWED_ORIGIN:-}"
GEMINI_API_KEY="${GEMINI_API_KEY:-}"
GEMINI_COACH_MODEL="${GEMINI_COACH_MODEL:-}"
GEMINI_DAILY_MAX_REQUESTS="${GEMINI_DAILY_MAX_REQUESTS:-}"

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

ENV_ENTRIES=()
if [[ -n "$ALLOWED_ORIGIN" ]]; then
  ENV_ENTRIES+=("ALLOWED_ORIGIN=${ALLOWED_ORIGIN}")
fi
if [[ -n "$GEMINI_API_KEY" ]]; then
  ENV_ENTRIES+=("GEMINI_API_KEY=${GEMINI_API_KEY}")
fi
if [[ -n "$GEMINI_COACH_MODEL" ]]; then
  ENV_ENTRIES+=("GEMINI_COACH_MODEL=${GEMINI_COACH_MODEL}")
fi
if [[ -n "$GEMINI_DAILY_MAX_REQUESTS" ]]; then
  ENV_ENTRIES+=("GEMINI_DAILY_MAX_REQUESTS=${GEMINI_DAILY_MAX_REQUESTS}")
fi

if [[ ${#ENV_ENTRIES[@]} -gt 0 ]]; then
  JOINED_ENV="$(IFS='|'; echo "${ENV_ENTRIES[*]}")"
  DEPLOY_ARGS+=(--set-env-vars "^|^${JOINED_ENV}")
fi

echo "Deploying '${SERVICE_NAME}' to Google Cloud Run (region: ${REGION}${PROJECT_ID:+, project: ${PROJECT_ID}})..."

gcloud "${DEPLOY_ARGS[@]}"

SERVICE_URL="$(gcloud "${DESCRIBE_ARGS[@]}")"

echo ""
echo "Deployment complete!"
echo "Service URL: ${SERVICE_URL}"

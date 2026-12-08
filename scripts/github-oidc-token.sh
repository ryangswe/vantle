#!/usr/bin/env bash
# Writes a fresh GitHub Actions identity token for Anthropic to $ANTHROPIC_IDENTITY_TOKEN_FILE.
# Fails, and leaves the file as it was, when GitHub doesn't send a token, so the error shows here
# rather than later as rejected credentials.
set -euo pipefail
command -v jq >/dev/null || { echo "github-oidc-token: needs jq." >&2; exit 1; }
response=$(curl -fsS --max-time 30 -H "Authorization: Bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
  "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=https://api.anthropic.com") || {
  echo "github-oidc-token: GitHub didn't return an identity token (curl exit $?)." >&2
  exit 1
}
token=$(jq -r '.value // empty' <<<"$response") || token=''
if [ -z "$token" ]; then
  echo "github-oidc-token: GitHub's reply had no token in it." >&2
  exit 1
fi
# mktemp makes a file only the owner can read, next to the target, so the move replaces it whole.
tmp=$(mktemp "$ANTHROPIC_IDENTITY_TOKEN_FILE.XXXXXX")
trap 'rm -f "$tmp"' EXIT
printf '%s\n' "$token" > "$tmp"
mv "$tmp" "$ANTHROPIC_IDENTITY_TOKEN_FILE"

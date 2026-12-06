#!/usr/bin/env bash
set -euo pipefail

# Avatar Enacted — GitHub Repo Creator, Pusher & GitHub Pages Builder
# Prompts for your GitHub Personal Access Token (never stored in git config),
# creates the "Avatar-enacted" repository (GitHub slug for "Avatar enacted"),
# pushes all project files, and enables + triggers a GitHub Pages build.

REPO_DISPLAY_NAME="Avatar enacted"
REPO_NAME="Avatar-enacted"
BRANCH="main"

echo "============================================================"
echo "  Avatar Enacted — GitHub Repository & Pages Uploader"
echo "============================================================"

if [[ -z "${GITHUB_TOKEN:-}" ]]; then
  read -rsp "Enter your GitHub Personal Access Token (PAT): " GH_TOKEN
  echo ""
else
  GH_TOKEN="$GITHUB_TOKEN"
fi

if [[ -z "${GH_TOKEN// }" ]]; then
  echo "Error: Personal Access Token cannot be empty." >&2
  exit 1
fi

json_get() {
  local json="$1"
  local key="$2"
  if command -v node >/dev/null 2>&1; then
    node -e '
      try {
        const data = JSON.parse(process.argv[1]);
        const keys = process.argv[2].split(".");
        let cur = data;
        for (const k of keys) cur = cur && cur[k];
        process.stdout.write(cur != null ? String(cur) : "");
      } catch (_) {}
    ' "$json" "$key"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c '
import json, sys
try:
    data = json.loads(sys.argv[1])
    cur = data
    for k in sys.argv[2].split("."):
        cur = cur.get(k) if isinstance(cur, dict) else None
    print("" if cur is None else str(cur), end="")
except Exception:
    pass
' "$json" "$key"
  else
    echo "$json" | sed -n "s/.*\"$key\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" | head -n1 || true
  fi
}

gh_api() {
  local method="$1"
  local endpoint="$2"
  local body="${3:-}"
  if [[ -n "$body" ]]; then
    curl -sS -w "\n%{http_code}" -X "$method" \
      -H "Accept: application/vnd.github+json" \
      -H "Authorization: Bearer $GH_TOKEN" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      -H "Content-Type: application/json" \
      -d "$body" \
      "https://api.github.com$endpoint"
  else
    curl -sS -w "\n%{http_code}" -X "$method" \
      -H "Accept: application/vnd.github+json" \
      -H "Authorization: Bearer $GH_TOKEN" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      "https://api.github.com$endpoint"
  fi
}

echo "[1/5] Verifying GitHub Personal Access Token..."
USER_RESP="$(gh_api GET /user)"
USER_CODE="$(echo "$USER_RESP" | tail -n1)"
USER_BODY="$(echo "$USER_RESP" | sed '$d')"

if [[ "$USER_CODE" != "200" ]]; then
  echo "Error: GitHub authentication failed (HTTP $USER_CODE): $(json_get "$USER_BODY" "message")" >&2
  exit 1
fi

GH_USER="$(json_get "$USER_BODY" "login")"
echo "Authenticated as: $GH_USER"

echo "[2/5] Checking/creating repository '$REPO_DISPLAY_NAME' ($REPO_NAME)..."
CHECK_RESP="$(gh_api GET "/repos/$GH_USER/$REPO_NAME")"
CHECK_CODE="$(echo "$CHECK_RESP" | tail -n1)"
CHECK_BODY="$(echo "$CHECK_RESP" | sed '$d')"

if [[ "$CHECK_CODE" == "200" ]]; then
  ACTUAL_REPO="$(json_get "$CHECK_BODY" "name")"
  echo "Repository $GH_USER/$ACTUAL_REPO already exists; reusing it."
else
  CREATE_PAYLOAD=$(cat <<EOF
{"name":"$REPO_NAME","description":"Avatar Enacted - WebAssembly Roblox R15/R6 Rig & Prisma3D GLB Studio with rblxapi_backend","private":false,"auto_init":false}
EOF
)
  CREATE_RESP="$(gh_api POST "/user/repos" "$CREATE_PAYLOAD")"
  CREATE_CODE="$(echo "$CREATE_RESP" | tail -n1)"
  CREATE_BODY="$(echo "$CREATE_RESP" | sed '$d')"

  if [[ "$CREATE_CODE" != "201" && "$CREATE_CODE" != "200" ]]; then
    echo "Error: Failed to create repository (HTTP $CREATE_CODE): $(json_get "$CREATE_BODY" "message")" >&2
    exit 1
  fi
  ACTUAL_REPO="$(json_get "$CREATE_BODY" "name")"
  echo "Created repository: https://github.com/$GH_USER/$ACTUAL_REPO"
fi

echo "[3/5] Staging and committing project files..."
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git init
fi

if [[ -z "$(git config user.name || true)" ]]; then
  git config user.name "$GH_USER"
fi
if [[ -z "$(git config user.email || true)" ]]; then
  git config user.email "$GH_USER@users.noreply.github.com"
fi

git branch -M "$BRANCH"
git add -A

if ! git diff --cached --quiet; then
  git commit -m "Deploy Avatar Enacted studio, WASM rigger, and rblxapi_backend"
else
  echo "Working tree already committed."
fi

echo "[4/5] Pushing '$BRANCH' to https://github.com/$GH_USER/$ACTUAL_REPO.git ..."
REMOTE_URL="https://github.com/$GH_USER/$ACTUAL_REPO.git"

# Preserve original upstream if origin pointed elsewhere
OLD_ORIGIN="$(git remote get-url origin 2>/dev/null || true)"
if [[ -n "$OLD_ORIGIN" && "$OLD_ORIGIN" != "$REMOTE_URL" ]]; then
  if ! git remote get-url upstream >/dev/null 2>&1; then
    git remote add upstream "$OLD_ORIGIN" || true
  fi
  git remote set-url origin "$REMOTE_URL"
elif [[ -z "$OLD_ORIGIN" ]]; then
  git remote add origin "$REMOTE_URL"
fi

AUTH_B64="$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')"
git -c "http.https://github.com/.extraheader=AUTHORIZATION: Basic $AUTH_B64" \
  fetch origin "$BRANCH" >/dev/null 2>&1 || true
git -c "http.https://github.com/.extraheader=AUTHORIZATION: Basic $AUTH_B64" \
  push -u origin "$BRANCH" || \
git -c "http.https://github.com/.extraheader=AUTHORIZATION: Basic $AUTH_B64" \
  push -u origin "$BRANCH" --force-with-lease

echo "[5/5] Configuring & triggering GitHub Pages build..."
PAGES_GET="$(gh_api GET "/repos/$GH_USER/$ACTUAL_REPO/pages")"
PAGES_GET_CODE="$(echo "$PAGES_GET" | tail -n1)"

if [[ "$PAGES_GET_CODE" != "200" ]]; then
  PAGES_PAYLOAD="{\"build_type\":\"legacy\",\"source\":{\"branch\":\"$BRANCH\",\"path\":\"/\"}}"
  PAGES_POST="$(gh_api POST "/repos/$GH_USER/$ACTUAL_REPO/pages" "$PAGES_PAYLOAD")"
  PAGES_POST_CODE="$(echo "$PAGES_POST" | tail -n1)"
  PAGES_POST_BODY="$(echo "$PAGES_POST" | sed '$d')"
  if [[ "$PAGES_POST_CODE" != "201" && "$PAGES_POST_CODE" != "200" && "$PAGES_POST_CODE" != "409" ]]; then
    echo "Warning: Pages enable returned HTTP $PAGES_POST_CODE: $(json_get "$PAGES_POST_BODY" "message")" >&2
  fi
fi

BUILD_RESP="$(gh_api POST "/repos/$GH_USER/$ACTUAL_REPO/pages/builds")"
BUILD_CODE="$(echo "$BUILD_RESP" | tail -n1)"
BUILD_BODY="$(echo "$BUILD_RESP" | sed '$d')"
BUILD_STATUS="$(json_get "$BUILD_BODY" "status")"
echo "GitHub Pages build trigger HTTP $BUILD_CODE (status: ${BUILD_STATUS:-queued})"

echo ""
echo "============================================================"
echo "  Done!"
echo "  Repository:   https://github.com/$GH_USER/$ACTUAL_REPO"
echo "  GitHub Pages: https://$GH_USER.github.io/$ACTUAL_REPO/"
echo "  (Note: GitHub Pages may take 30-90s to finish building.)"
echo "============================================================"

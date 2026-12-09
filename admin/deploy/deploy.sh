#!/usr/bin/env bash
# Deploys the latest main on the VPS. Run by GitHub Actions over SSH after
# every merge (.github/workflows/deploy.yml), or by hand:
#   bash ~/tripreviewall/admin/deploy/deploy.sh
# The GitHub deploy key is locked to this one script in ~/.ssh/authorized_keys,
# so it can do nothing else on the server.
set -euo pipefail

# A forced-command SSH session is non-interactive: load the same Node/PM2 the
# deploy user gets in a normal login.
export PATH="$HOME/.npm-global/bin:$HOME/.local/bin:/usr/local/bin:$PATH"
if [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh" >/dev/null; fi

REPO_DIR="${REPO_DIR:-$HOME/tripreviewall}"
APP_NAME="tripreviewall-admin"
cd "$REPO_DIR"

exec 9>"$REPO_DIR/.deploy.lock"
flock -w 600 9 || { echo "Another deploy is still running"; exit 1; }

OLD=$(git rev-parse HEAD)
git fetch --quiet origin main
git merge --ff-only --quiet origin/main
NEW=$(git rev-parse HEAD)
echo "Deploy: ${OLD:0:7} -> ${NEW:0:7}"

if [ "$OLD" = "$NEW" ]; then
  echo "Already up to date, nothing to do."
  exit 0
fi

CHANGED=$(git diff --name-only "$OLD" "$NEW")
echo "$CHANGED" | sed 's/^/  changed: /'

cd admin
if echo "$CHANGED" | grep -q '^admin/package-lock.json$\|^admin/package.json$'; then
  echo "Dependencies changed: npm ci"
  npm ci --omit=dev --no-audit --no-fund
fi
if echo "$CHANGED" | grep -q '^admin/sql/'; then
  echo "Database files changed: npm run migrate"
  npm run migrate
fi

echo "Restarting $APP_NAME"
pm2 restart "$APP_NAME" --update-env

echo "Regenerating all pages"
npm run regenerate-all

echo "Deploy finished: ${NEW:0:7}"

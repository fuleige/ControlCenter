#!/usr/bin/env bash
# Deploys the current working tree, uncommitted changes included, to the
# production host, then builds and restarts there. Run it on the development
# machine:
#
#   npm run deploy:remote -- control-plane   # sync, then Control Plane only
#   npm run deploy:remote -- web             # sync, then Web only
#   npm run deploy:remote -- all             # sync, then both (default)
#   npm run deploy:remote -- sync            # sync and install dependencies only
#
# Production data (data/), node_modules and build output on the host are never
# overwritten. Agent packages are built here (they require Node.js 24) and
# artifacts/*.tar.gz is mirrored to the host.
set -euo pipefail

target="${CONTROLLER_CENTER_DEPLOY_HOST:-root@186.244.240.41}"
remote_root="${CONTROLLER_CENTER_REMOTE_ROOT:-/root/codes/ControlerCenter}"
component="${1:-all}"
case "$component" in
  all|control-plane|web|sync) ;;
  *) echo "Usage: $0 [all|control-plane|web|sync]" >&2; exit 2 ;;
esac

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"

echo "==> Syncing $repository_root to $target:$remote_root"
ssh "$target" "install -d -m 0755 '$remote_root/artifacts'"
# Excluded paths are also protected from --delete on the host.
rsync -az --delete \
  --exclude='/.git/' \
  --exclude='/data/' \
  --exclude='/artifacts/' \
  --exclude='node_modules/' \
  --exclude='dist/' \
  --exclude='.vite/' \
  --exclude='coverage/' \
  --exclude='test-results/' \
  --exclude='playwright-report/' \
  --exclude='*.tsbuildinfo' \
  --exclude='*.log' \
  --exclude='.env' \
  --exclude='.env.local' \
  --exclude='/.controller-agent/' \
  ./ "$target:$remote_root/"
rsync -az --delete --include='*.tar.gz' --exclude='*' artifacts/ "$target:$remote_root/artifacts/"

# The host serves the Control Plane and Web only, so it installs just those
# workspaces; the Agent's native dependencies are built where packages are made.
ssh "$target" "bash -s" -- "$remote_root" "$component" <<'REMOTE'
set -euo pipefail
remote_root="$1"
component="$2"
cd "$remote_root"
lock_hash="$(sha256sum package-lock.json | cut -d' ' -f1)"
marker="node_modules/.controller-center-lock.sha256"
if [[ ! -f "$marker" || "$(cat "$marker")" != "$lock_hash" ]]; then
  echo "==> Installing dependencies (package-lock.json changed)"
  npm ci --no-audit --no-fund --include-workspace-root \
    -w @controller-center/protocol -w @controller-center/node-files \
    -w @controller-center/control-plane -w @controller-center/web
  echo "$lock_hash" >"$marker"
fi
if [[ "$component" == "all" || "$component" == "control-plane" ]]; then
  echo "==> Deploying Control Plane"
  bash scripts/deploy-control-plane-production.sh
fi
if [[ "$component" == "all" || "$component" == "web" ]]; then
  echo "==> Deploying Web"
  bash scripts/deploy-web-production.sh
fi
REMOTE
echo "==> Done ($component)"

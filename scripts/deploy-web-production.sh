#!/usr/bin/env bash
# Builds the Web, publishes it as a new release behind Nginx and keeps only the
# current and previous releases. Nginx serves https://c.llmdev.cn and proxies the
# Control Plane on 127.0.0.1:8787 (deploy/nginx/controller-center-web.conf).
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Production Web deployment must run as root so it can update Nginx and /var/www." >&2
  exit 1
fi

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
production_root="${CONTROLLER_CENTER_WEB_ROOT:-/var/www/controller-center-web}"
nginx_config_target="${CONTROLLER_CENTER_NGINX_CONFIG:-/etc/nginx/conf.d/controller-center-web.conf}"
domain="${CONTROLLER_CENTER_DOMAIN:-c.llmdev.cn}"
certificate_directory="/etc/nginx/ssl/$domain"
release_id="$(date -u +%Y%m%dT%H%M%SZ)-$$"
release_directory="$production_root/releases/$release_id"
next_link="$production_root/.current-$release_id"

cd "$repository_root"
npm run build -w @controller-center/web

# acme.sh installs the real certificate here. Until it has, a short-lived
# self-signed one lets Nginx start so the site can be checked locally.
if [[ ! -s "$certificate_directory/fullchain.pem" || ! -s "$certificate_directory/key.pem" ]]; then
  echo "No certificate for $domain yet; installing a temporary self-signed one." >&2
  install -d -m 0700 "$certificate_directory"
  openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj "/CN=$domain" \
    -keyout "$certificate_directory/key.pem" -out "$certificate_directory/fullchain.pem" 2>/dev/null
fi

install -d -m 0755 "$release_directory"
cp -a apps/web/dist/. "$release_directory/"
install -D -m 0644 deploy/nginx/controller-center-web.conf "$nginx_config_target"
nginx -t

ln -s "$release_directory" "$next_link"
mv -Tf "$next_link" "$production_root/current"
if systemctl is-active --quiet nginx; then systemctl reload nginx; else systemctl enable --now nginx; fi

# Keep the release just published and the one before it for rollback.
current_release="$(basename "$(readlink -f "$production_root/current")")"
mapfile -t releases < <(find "$production_root/releases" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort -r)
kept=0
for release in "${releases[@]}"; do
  if [[ "$release" == "$current_release" || "$kept" -lt 2 ]]; then
    kept=$((kept + 1))
    continue
  fi
  rm -rf -- "$production_root/releases/$release"
  echo "Removed old Web release $release"
done

echo "Controller Center production Web deployed to $release_directory"
echo "Production URL: https://$domain"

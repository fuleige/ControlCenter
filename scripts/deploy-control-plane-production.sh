#!/usr/bin/env bash
# Builds the Control Plane and (re)starts it as the systemd service
# controller-center-control-plane, listening on 127.0.0.1:8787 behind Nginx.
# Host-specific overrides (for example another domain) go to
# /etc/controller-center/control-plane.env.
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Production Control Plane deployment must run as root." >&2
  exit 1
fi
if [[ "$(ps -p 1 -o comm=)" != "systemd" ]]; then
  echo "Production Control Plane deployment requires systemd." >&2
  exit 1
fi

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
service_name="controller-center-control-plane"
unit_source="$repository_root/deploy/systemd/$service_name.service"
unit_target="/etc/systemd/system/$service_name.service"
environment_file="/etc/controller-center/control-plane.env"
log_directory="/var/log/controller-center"
control_url="http://127.0.0.1:8787"

for required_command in curl node npm systemctl; do
  if ! command -v "$required_command" >/dev/null 2>&1; then
    echo "Missing required command: $required_command" >&2
    exit 1
  fi
done

# The unit hardcodes the checkout path; refuse to start another checkout's build.
if ! grep -qx "WorkingDirectory=$repository_root" "$unit_source"; then
  echo "$unit_source expects a different checkout than $repository_root." >&2
  exit 1
fi

# The CORS check below must use the Origin the service actually runs with.
public_origin="https://c.llmdev.cn"
if [[ -r "$environment_file" ]]; then
  configured_origin="$(sed -n 's/^PUBLIC_ORIGIN=//p' "$environment_file" | tail -n 1)"
  public_origin="${configured_origin:-$public_origin}"
fi

cd "$repository_root"
npm run build -w @controller-center/protocol
npm run build -w @controller-center/node-files
npm run build -w @controller-center/control-plane

install -d -m 0750 "$log_directory"
install -d -m 0755 /etc/controller-center
install -D -m 0644 deploy/logrotate/controller-center /etc/logrotate.d/controller-center
if ! cmp -s "$unit_source" "$unit_target"; then
  install -D -m 0644 "$unit_source" "$unit_target"
  systemctl daemon-reload
fi
systemctl enable --quiet "$service_name"
systemctl restart "$service_name"

for _attempt in $(seq 1 100); do
  if systemctl is-active --quiet "$service_name" \
    && curl --noproxy '*' -fsS "$control_url/readyz" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done

if ! systemctl is-active --quiet "$service_name" \
  || ! curl --noproxy '*' -fsS "$control_url/readyz" >/dev/null; then
  echo "Control Plane failed its post-deployment health check." >&2
  systemctl status "$service_name" --no-pager --lines=0 >&2 || true
  tail -n 80 "$log_directory/control-plane.log" >&2 || true
  exit 1
fi

allowed_origin="$(curl --noproxy '*' -sS -D - -o /dev/null -H "Origin: $public_origin" "$control_url/api/auth/session" \
  | tr -d '\r' \
  | awk 'BEGIN { IGNORECASE=1 } /^Access-Control-Allow-Origin:/ { sub(/^[^:]+:[[:space:]]*/, ""); print; exit }')"
if [[ "$allowed_origin" != "$public_origin" ]]; then
  echo "Control Plane is healthy, but the production Origin was not accepted." >&2
  exit 1
fi

echo "Controller Center Control Plane deployed successfully"
echo "Service: $service_name (PID $(systemctl show -p MainPID --value "$service_name"))"
echo "Listening: $control_url"
echo "PUBLIC_ORIGIN: $public_origin"
echo "Log: $log_directory/control-plane.log"

#!/usr/bin/env bash
# Public preview of this checkout on made-up data, behind the shared nginx gateway of the dev container.
# It has no sign-in: only devices on the VPN reach it. Keep real statements out of it.
set -Eeuo pipefail

die() { printf 'kassensturz preview: %s\n' "$*" >&2; exit 1; }
usage='Usage: preview.sh start|restart|status|stop --slug SLUG [--domain-suffix DOMAIN] [--gateway-port 18080] [--max-seconds 86400]'

(($#)) || die "$usage"
action=$1; shift
slug= domain=dev.dell.lr-projects.de gateway=18080 max=86400
while (($#)); do
  (($# >= 2)) || die "$1 needs a value"
  case $1 in
    --slug) slug=$2 ;; --domain-suffix) domain=$2 ;; --gateway-port) gateway=$2 ;; --max-seconds) max=$2 ;;
    *) die "$usage" ;;
  esac
  shift 2
done
[[ $action =~ ^(start|restart|status|stop)$ ]] || die "$usage"
[[ $slug =~ ^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$ ]] || die 'the slug must be lowercase, DNS-safe and at most 48 characters'
[[ $domain =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die 'invalid domain'
[[ $gateway == 18080 ]] || die 'the shared gateway uses port 18080'
[[ $max =~ ^[0-9]+$ ]] && ((max > 30 && max <= 86400)) || die 'max-seconds must be between 31 and 86400'

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
root=${DEV_PREVIEW_ROOT:-/tmp/serve-dev-worktree}
state=$root/kassensturz/$slug
nginx_dir=$root/nginx
conf=$nginx_dir/nginx.conf
route=$nginx_dir/worktrees/$slug.conf
owner=$nginx_dir/worktrees/$slug.owner
host=web-$slug.$domain
url=https://$host/

read_state() { cat "$state/$1" 2>/dev/null || true; }
launcher_runs() {
  local pid; pid=$(read_state launcher.pid)
  [[ $pid =~ ^[0-9]+$ ]] && tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q "preview.sh .*--slug $slug\b"
}
stop_launcher() {
  launcher_runs || return 0
  kill -TERM "$(read_state launcher.pid)" 2>/dev/null || true
  for _ in $(seq 100); do launcher_runs || return 0; sleep 0.1; done
  die 'the running preview did not stop'
}
gateway_reload() { nginx -t -q -p "$nginx_dir" -c "$conf" && nginx -s reload -p "$nginx_dir" -c "$conf"; }

case $action in
  status)
    if launcher_runs; then
      printf 'PREVIEW_STATE %s running\nPREVIEW_REVISION %s\n' "$slug" "$(read_state revision)"
      printf 'PREVIEW_URL web %s\n' "$url"
    elif [[ -d $state ]]; then printf 'PREVIEW_STATE %s stopped\n' "$slug"
    else printf 'PREVIEW_STATE %s absent\n' "$slug"; fi
    exit 0 ;;
  stop)
    stop_launcher
    printf 'PREVIEW_STATE %s stopped\n' "$slug"
    exit 0 ;;
  restart)
    [[ -d $state ]] || die "there is no preview called $slug"
    stop_launcher
    # A launcher that was killed could not remove its route.
    rm -f -- "$route" "$owner" ;;
  start)
    [[ ! -e $state ]] || die "the slug $slug was used before; choose another or use restart" ;;
esac

for tool in node npm nginx curl flock; do command -v $tool >/dev/null || die "$tool is missing"; done
[[ -f $conf && -d $nginx_dir/worktrees ]] || die "the shared gateway is not set up in $nginx_dir"
[[ ! -e $route && ! -e $owner ]] || die "the gateway already has a route for $slug"

umask 077
mkdir -p "$state"
echo $$ > "$state/launcher.pid"
revision=$(git -C "$repo" rev-parse --short HEAD 2>/dev/null) || revision='uncommitted'
echo "$revision" > "$state/revision"

server= timer= token=$slug-$$-$RANDOM
cleanup() {
  trap - EXIT INT TERM HUP
  exec 9>"$nginx_dir/nginx.lock"
  flock 9
  if [[ $(cat "$owner" 2>/dev/null) == "$token" ]]; then rm -f -- "$route" "$owner"; gateway_reload 2>/dev/null || true; fi
  flock -u 9
  if [[ -n $server ]]; then kill -TERM "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  [[ -z $timer ]] || kill "$timer" 2>/dev/null || true
  rm -f -- "$state/launcher.pid"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

cd "$repo"
[[ -d node_modules ]] || npm ci --silent
node_modules/.bin/vite build --logLevel warn

port=$(node -p 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()});""' | grep -m1 '[0-9]')
env -u APP_PASSWORD -u APP_PASSWORD_FILE AUTH=proxy DEMO=1 HOST=127.0.0.1 PORT="$port" DATA_DIR="$state/data" \
  node src/server/main.ts >> "$state/server.log" 2>&1 9>&- &
server=$!
ready=
for _ in $(seq 60); do
  curl -fs --max-time 2 "http://127.0.0.1:$port/health" >/dev/null && ready=yes && break
  kill -0 "$server" 2>/dev/null || break
  sleep 0.5
done
[[ $ready ]] || { tail -n 30 "$state/server.log" >&2; die 'the server did not start'; }

exec 9>"$nginx_dir/nginx.lock"
flock 9
grep -Fqs "server_name $host;" "$nginx_dir"/worktrees/*.conf && die "$host is already routed"
echo "$token" > "$owner"
cat > "$route" <<EOF
server {
    listen $gateway;
    server_name $host;
    client_max_body_size 100m;
    location / {
        proxy_pass http://127.0.0.1:$port;
        proxy_http_version 1.1;
        proxy_read_timeout 180s;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_set_header X-Forwarded-Proto \$dev_forwarded_proto;
        proxy_set_header Connection "";
    }
}
EOF
if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$gateway/"; then
  gateway_reload || die 'the gateway refused the route'
else
  # The gateway belongs to all previews, so it keeps running when this one stops.
  nginx -t -q -p "$nginx_dir" -c "$conf" || die 'the gateway refused the route'
  setsid nginx -p "$nginx_dir" -c "$conf" -g 'daemon off;' >> "$nginx_dir/logs/nginx.log" 2>&1 9>&- < /dev/null &
fi
flock -u 9

for _ in $(seq 20); do
  curl -fs -o /dev/null --max-time 2 -H "Host: $host" "http://127.0.0.1:$gateway/health" && routed=yes && break
  sleep 0.25
done
[[ ${routed:-} ]] || die 'the gateway does not reach the server'
if curl -fs -o /dev/null --max-time 10 "${url}health"; then printf 'PREVIEW_URL web %s\n' "$url"
else printf 'PREVIEW_GATEWAY web http://127.0.0.1:%s/ Host: %s (not reachable at %s)\n' "$gateway" "$host" "$url"; fi

sleep $((max - 30)) 9>&- &
timer=$!
wait -n "$server" "$timer" || true

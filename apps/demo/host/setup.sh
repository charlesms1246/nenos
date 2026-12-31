#!/bin/bash
# Turns an empty Debian server into the public demo. Runs on the server as root, and can be run again for a new version.
#   setup.sh <site name>...   expects app.tgz next to it, and SIGNER_KEY and DEMO_KEY the first time. Test money only.
# What visitors sign names the first site name.
# The two keys are read by the user that also runs the website. Never use keys here that hold anything of value.
set -euo pipefail
umask 022
cd "$(dirname "$0")"
NODE=v22.24.0
for name in "${@:-}"; do [[ "$name" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || { echo "Give the name of the site, such as demo.example.org" >&2; exit 1; }; done
SITE="$1"
[ -f app.tgz ] || { echo "app.tgz is missing" >&2; exit 1; }

# First, so that a failure further on does not leave the keys lying here. Without new ones the old ones stay.
if [ -e SIGNER_KEY ] || [ -e DEMO_KEY ]; then
  chmod 600 SIGNER_KEY DEMO_KEY
  install -d -m 700 /etc/nenos
  (umask 077; : > /etc/nenos/env.new)
  for name in SIGNER_KEY DEMO_KEY; do
    key="$(tr -d ' \r\n' < "$name")"
    [[ "$key" =~ ^\[([0-9]{1,3},){63}[0-9]{1,3}\]$ ]] || { echo "$name is not a key file" >&2; rm /etc/nenos/env.new; exit 1; }
    echo "$name=$key" >> /etc/nenos/env.new
  done
  mv /etc/nenos/env.new /etc/nenos/env
  rm SIGNER_KEY DEMO_KEY
fi
# A Solana node of our own. Its address holds a key, so it is kept like one. Without it the public node is used.
if [ -e RPC_URL ]; then
  chmod 600 RPC_URL
  url="$(tr -d ' \r\n' < RPC_URL)"
  [[ "$url" =~ ^https://[A-Za-z0-9./?=_-]+$ ]] || { echo "RPC_URL is not an address" >&2; exit 1; }
  (umask 077; echo "SOLANA_RPC_URL=$url" > /etc/nenos/rpc)
  rm RPC_URL
fi
[ -s /etc/nenos/env ] || { echo "SIGNER_KEY and DEMO_KEY are missing" >&2; exit 1; }

# The free server has 1 GB of memory. This keeps a busy moment from stopping it.
if ! swapon --show=NAME --noheadings | grep -qx /swap; then
  rm -f /swap; fallocate -l 2G /swap; chmod 600 /swap; mkswap /swap; swapon /swap
fi
grep -q '^/swap ' /etc/fstab || echo "/swap none swap sw 0 0" >> /etc/fstab
if ! { command -v caddy && command -v curl && command -v xz; } >/dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q; apt-get install -yq caddy curl xz-utils
fi
if [ "$(/opt/node/bin/node -v 2>/dev/null || true)" != "$NODE" ]; then
  name="node-$NODE-linux-x64.tar.xz"
  curl -fsSLO "https://nodejs.org/dist/$NODE/$name"
  curl -fsSL "https://nodejs.org/dist/$NODE/SHASUMS256.txt" | grep " $name\$" | sha256sum -c -
  rm -rf /opt/node.new; mkdir /opt/node.new; tar xJf "$name" -C /opt/node.new --strip-components=1 --no-same-owner; rm "$name"
  rm -rf /opt/node; mv /opt/node.new /opt/node
fi
export PATH="/opt/node/bin:$PATH"
id nenos >/dev/null 2>&1 || useradd --system --home-dir /var/lib/nenos --shell /usr/sbin/nologin nenos
install -d -m 700 -o nenos -g nenos /var/lib/nenos

# Made next to the running version, which goes on until the end. All of it belongs to root, so the demo cannot change its own code.
rm -rf /opt/nenos.new; mkdir /opt/nenos.new; tar xzf app.tgz -C /opt/nenos.new --no-same-owner
chmod 755 /opt/nenos.new # The pack brings the private mode of the temporary folder it was made in.
(cd /opt/nenos.new && npx --yes pnpm@9.15.0 install --frozen-lockfile --prod --ignore-scripts)

cat > /etc/systemd/system/nenos.service <<UNIT
[Unit]
Description=Nenos demo, test money only
After=network-online.target
Wants=network-online.target
[Service]
User=nenos
WorkingDirectory=/opt/nenos
EnvironmentFile=/etc/nenos/env
EnvironmentFile=-/etc/nenos/rpc
Environment=PATH=/opt/node/bin:/usr/bin:/bin DATA=/var/lib/nenos PORT=3000 HOST=127.0.0.1 TRUSTED_PROXIES=1 SITE_ADDRESS=https://$SITE
Environment=SOLANA_RPC_URL=https://api.devnet.solana.com USDC_MINT=AE4KE6UtQam7D9Z82vqsa2b5cCY83DcBtGsqkLiuhVRe
Environment=WORLDS_PER_DAY=60 WORLDS_READY=3 FULL_SWEEP_SECONDS=60
ExecStart=/opt/node/bin/node apps/demo/src/all.ts
Restart=always
RestartSec=10
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/var/lib/nenos
PrivateTmp=yes
ProtectHome=yes
[Install]
WantedBy=multi-user.target
UNIT
# Caddy drops the X-Forwarded-For that a visitor sends and writes the address it saw. TRUSTED_PROXIES=1 counts on that.
printf '%s {\n\theader Strict-Transport-Security max-age=2592000\n\treverse_proxy 127.0.0.1:3000\n}\n' "$(printf '%s, ' "$@" | sed 's/, $//')" > /etc/caddy/Caddyfile

# True when the website answers. It is the last part to start, and waits for all the others.
answers() {
  for _ in $(seq 60); do sleep 5; if curl -fso /dev/null http://127.0.0.1:3000/; then return 0; fi; done
  return 1
}
systemctl stop nenos 2>/dev/null || true
rm -rf /opt/nenos.old
if [ -d /opt/nenos ]; then mv /opt/nenos /opt/nenos.old; fi
mv /opt/nenos.new /opt/nenos
systemctl daemon-reload; systemctl enable nenos; systemctl start nenos; systemctl restart caddy
if ! answers; then
  journalctl -u nenos -n 30 --no-pager >&2 || true
  systemctl stop nenos
  if [ -d /opt/nenos.old ]; then rm -rf /opt/nenos; mv /opt/nenos.old /opt/nenos; systemctl start nenos; echo "The new version did not start. The one before is back." >&2
  else echo "The demo did not start." >&2; fi
  exit 1
fi
echo "https://$SITE"

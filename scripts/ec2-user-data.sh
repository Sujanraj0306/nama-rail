#!/bin/bash
# Nama Rail server setup for Amazon Linux 2023 (paste into EC2 "User data").
# Downloads the ready-built app from GitHub and keeps it updated every 5 minutes.
set -e
ARCH=$(uname -m); [ "$ARCH" = aarch64 ] && NA=arm64 || NA=x64
curl -fsSL https://nodejs.org/dist/v22.12.0/node-v22.12.0-linux-$NA.tar.xz | tar xJ -C /opt
ln -sf /opt/node-v22.12.0-linux-$NA/bin/node /usr/local/bin/node
mkdir -p /opt/nama
cat > /opt/nama/env <<'ENV'
TABLE=nama-rail
AWS_REGION=ap-southeast-2
PORT=80
WEB_DIR=/opt/nama/app/web
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=PASTE_YOUR_ANTHROPIC_APP_KEY_HERE
RAPIDAPI_KEY=
GOOGLE_MAPS_KEY=
SEARCH_API_KEY=
WA_TOKEN=
WA_PHONE_ID=1590480854138212
WA_NUMBER=+15556465795
WA_VERIFY=nama-rail-verify
# Meta app secret: without it the WhatsApp webhook stays shut (it cannot tell Meta from anyone else).
WA_APP_SECRET=
# The app's public https URL (the CloudFront address): every WhatsApp and alert link starts with it.
APP_URL=
ENV
chmod 600 /opt/nama/env
cat > /opt/nama/update.sh <<'UPD'
#!/bin/bash
# Pull the newest build from the repo's deploy branch when it changes.
cd /opt/nama
SHA=$(curl -fsS https://api.github.com/repos/Sujanraj0306/nama-rail/commits/deploy | grep -m1 '"sha"' | cut -d'"' -f4) || exit 0
[ -z "$SHA" ] && exit 0
[ "$SHA" = "$(cat .sha 2>/dev/null)" ] && exit 0
rm -rf next && mkdir next && curl -fsSL "https://codeload.github.com/Sujanraj0306/nama-rail/tar.gz/$SHA" | tar xz -C next --strip-components=1 || exit 0
rm -rf app && mv next app && echo "$SHA" > .sha && systemctl restart nama
UPD
chmod +x /opt/nama/update.sh
cat > /etc/systemd/system/nama.service <<'SVC'
[Unit]
Description=Nama Rail
After=network-online.target
[Service]
WorkingDirectory=/opt/nama/app
EnvironmentFile=/opt/nama/env
ExecStart=/usr/local/bin/node /opt/nama/app/server/index.mjs
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
SVC
cat > /etc/systemd/system/nama-update.service <<'SVC'
[Service]
Type=oneshot
ExecStart=/opt/nama/update.sh
SVC
cat > /etc/systemd/system/nama-update.timer <<'SVC'
[Timer]
OnBootSec=10
OnUnitActiveSec=300
[Install]
WantedBy=timers.target
SVC
systemctl daemon-reload
systemctl enable nama
/opt/nama/update.sh
systemctl enable --now nama-update.timer

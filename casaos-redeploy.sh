#!/bin/sh
# Rebuild the CRM from the source in this folder and replace the running container.
# Run on the server:  sh /DATA/AppData/business-crm-src/casaos-redeploy.sh
# The data folder /DATA/AppData/business-crm/data and the key folder /DATA/AppData/business-crm/keys are kept.
# Without the key file the encrypted data cannot be read, so back up keys/crm.key somewhere safe too.
set -e
cd "$(dirname "$0")"
docker build -q -t business-crm:latest .
docker rm -f business-crm >/dev/null 2>&1 || true
docker run -d --name business-crm --restart unless-stopped -p 18792:18792 \
  -v /DATA/AppData/business-crm/data:/data \
  -v /DATA/AppData/business-crm/keys:/keys \
  --label com.docker.compose.project=business-crm --label com.docker.compose.service=business-crm \
  business-crm:latest >/dev/null
echo "Hearthside restarted on port 18792"

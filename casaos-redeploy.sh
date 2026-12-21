#!/bin/sh
# Rebuild the CRM from the source in this folder and replace the running container.
# Run on the server:  sh /DATA/AppData/business-crm-src/casaos-redeploy.sh
# The data folder /DATA/AppData/business-crm/data and the key folder /DATA/AppData/business-crm/keys are kept.
# Without the key file the encrypted data cannot be read, so back up keys/crm.key somewhere safe too.
# The CasaOS labels on the running container are copied to the new one, so CasaOS keeps managing the app.
set -e
cd "$(dirname "$0")"
ICON=https://hearthside.joelvwebb.com/icon-512.png

# Labels from the running container, one key=value per line (empty on the first run).
LABELS=$(docker inspect -f '{{range $k, $v := .Config.Labels}}{{$k}}={{$v}}
{{end}}' business-crm 2>/dev/null | grep -v '^icon=' | grep -v '^$' || true)

docker build -q -t business-crm:latest .
docker rm -f business-crm >/dev/null 2>&1 || true

# Label arguments go in the positional parameters: one --label per line above.
set -- --label "icon=$ICON" --label "com.docker.compose.project=business-crm" --label "com.docker.compose.service=business-crm"
if [ -n "$LABELS" ]; then
  while IFS= read -r line; do
    set -- "$@" --label "$line"
  done <<LABELLIST
$LABELS
LABELLIST
fi

docker run -d --name business-crm --restart unless-stopped -p 18792:18792 \
  -v /DATA/AppData/business-crm/data:/data \
  -v /DATA/AppData/business-crm/keys:/keys \
  "$@" \
  business-crm:latest >/dev/null
echo "Hearthside restarted on port 18792."

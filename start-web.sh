#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18 or newer is required. Install the current LTS release from:"
  echo "https://nodejs.org/en/download"
  exit 1
fi

major_version="$(node -p "process.versions.node.split('.')[0]")"
if [ "$major_version" -lt 18 ]; then
  echo "Node.js 18 or newer is required; found $(node --version)."
  echo "Install the current LTS release from https://nodejs.org/en/download"
  exit 1
fi

nohup node server.js >server.log 2>&1 &

app_url=""
attempt=0
while [ "$attempt" -lt 45 ]; do
  app_url="$(node -e "(async()=>{for(let p=8767;p<=8799;p++){try{const r=await fetch('http://127.0.0.1:'+p+'/api/health',{signal:AbortSignal.timeout(800)});const j=await r.json();if(j.app==='joi-and-livers'){console.log('http://127.0.0.1:'+p+'/index.html');return}}catch{}}})()")"
  [ -n "$app_url" ] && break
  attempt=$((attempt + 1))
  sleep 1
done

if [ -z "$app_url" ]; then
  echo "The server did not become ready. See server.log for details."
  exit 1
fi

echo "Opening $app_url"
case "$(uname -s)" in
  Darwin) open "$app_url" ;;
  Linux) command -v xdg-open >/dev/null 2>&1 && xdg-open "$app_url" || echo "$app_url" ;;
  *) echo "$app_url" ;;
esac

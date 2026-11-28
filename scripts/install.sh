#!/bin/zsh
# Builds Job Hunter and installs the runtime OUTSIDE ~/Desktop (launchd cannot read Desktop
# without Full Disk Access). Re-run any time to upgrade; your data is never touched.
#   app : ~/Library/Application Support/JobHunter/app
#   data: ~/Library/Application Support/JobHunter/data   (CV, facts, DB, screenshots, logs)
set -euo pipefail
umask 077
REPO=${0:A:h:h}
BASE="$HOME/Library/Application Support/JobHunter"
APP="$BASE/app"
DATA="$BASE/data"
LA="$HOME/Library/LaunchAgents"

NODE=$(command -v node || true)
[[ -x /opt/homebrew/opt/node@22/bin/node ]] && NODE=/opt/homebrew/opt/node@22/bin/node
[[ -z "$NODE" ]] && { echo "Node 22 not found (brew install node@22)"; exit 1; }
NODE_DIR=${NODE:h}
export PATH="$NODE_DIR:$PATH"
major=$("$NODE" -p 'process.versions.node.split(".")[0]')
(( major >= 22 )) || { echo "Node >= 22 required (found $major)"; exit 1; }

echo "==> build"
cd "$REPO"
npm ci --no-audit --no-fund >/dev/null
npm run build >/dev/null

echo "==> install runtime to $APP"
mkdir -p "$APP" "$DATA"/{cv,logs,screenshots,letters,summaries}
chmod 700 "$BASE" "$DATA"
STAGE="$BASE/.stage-$$"
mkdir -p "$STAGE/web"
cp -R dist "$STAGE/dist"
cp -R web/dist "$STAGE/web/dist"
cp package.json package-lock.json LICENSE "$STAGE/"
cp -R examples "$STAGE/examples"
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null && npm rebuild better-sqlite3 >/dev/null)
if [[ -d "$APP" ]]; then mv "$APP" "$BASE/.old-app-$(date +%s)"; fi
mv "$STAGE" "$APP"
# keep only the latest previous app as backup
ls -dt "$BASE"/.old-app-* 2>/dev/null | tail -n +2 | while read -r d; do mv "$d" "${TMPDIR:-/tmp}/jobhunter-old-$(basename "$d")"; done

if [[ ! -f "$DATA/profile-facts.yaml" ]]; then
  cp examples/profile-facts.example.yaml "$DATA/profile-facts.yaml"
  chmod 600 "$DATA/profile-facts.yaml"
  echo "==> created $DATA/profile-facts.yaml — FILL IT IN before going live"
fi

echo "==> launchd agents"
mkdir -p "$LA"
LPATH="$NODE_DIR:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
HOUR=$("$NODE" -e 'try{const s=require(process.argv[1]);console.log(s.scheduleHour??9)}catch{console.log(9)}' "$DATA/settings.json")
MIN=$("$NODE" -e 'try{const s=require(process.argv[1]);console.log(s.scheduleMinute??30)}catch{console.log(30)}' "$DATA/settings.json")
for name in daily evening server; do
  label="com.jobhunter.$name"
  dst="$LA/$label.plist"
  launchctl bootout "gui/$UID/$label" 2>/dev/null || true
  sed -e "s#__NODE__#$NODE#g" -e "s#__APP__#$APP#g" -e "s#__DATA__#$DATA#g" -e "s#__PATH__#$LPATH#g" \
      -e "s#__HOUR__#$HOUR#g" -e "s#__MINUTE__#$MIN#g" "launchd/$label.plist.tmpl" > "$dst"
  plutil -lint "$dst" >/dev/null
  launchctl bootstrap "gui/$UID" "$dst"
done

echo
echo "Installed. Dashboard: http://127.0.0.1:4310"
echo "Data dir:  $DATA"
"$NODE" "$APP/dist/src/cli.js" doctor || true

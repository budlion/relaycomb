#!/bin/bash
# Standalone Team with optional local monitor. No reporter service or Sparkle feed.
set -euo pipefail
umask 022
cd "$(dirname "$0")/.."
out=$(cd "${1:?Supply an empty output directory}" && pwd)
app="$out/RelayComb Team.app"
[[ ! -e "$app" ]]
res="$app/Contents/Resources"
mkdir -p "$app/Contents/MacOS" "$res/src" "$res/ui/team"
cp macOS/TeamPreview/Info.plist "$app/Contents/"
cp src/RelayComb.icns Demo.html LICENSE NOTICE "$res/"
cp src/fs_{sync,team,team_preview,team_model,team_resources,team_worker,team_verify,team_parallel,team_redaction,team_store,team_profiles,team_plugins,team_modes,team_scope,team_roles,team_control,team_intent,team_skills,team_learning,team_knowledge,team_semantic,team_github,team_release,team_tunnel}.py "$res/src/"
mkdir -p "$res/docs/Godot"
cp docs/Godot/templates.{zh,en}.json "$res/docs/Godot/"
cp -R ui/team/examples "$res/ui/team/"
cp ui/team/{page.html,relaycomb-release.yml,release.js,plugins.js,plugins.css,drafts.js,review-insights.js,workspace.js,lanes.js,workspace.css,viewer.js,viewer.css,preferences.js,preferences.css,marks.svg,delivery.js,delivery.css,marked.esm.js,Marked-LICENSE.txt,ask.css,ask.js,ask-data.js,app.css,graph.css,brief.css,studio.css,setup.css,learning.css,command.css,setup.js,learning.js,command.js,client.js,directory.js,brief.js,graph.js} "$res/ui/team/"
cp src/monitor.py src/fs_{sync,harness,extra,usage,engineering,ops,history}.py src/index.html src/bridge.js "$res/"
cp ui/NOTICE.txt ui/brands/{claude,codex}.png ui/brands/antigravity-color.svg "$res/"
cp ui/vendor/LICENSE "$res/Vendor-LICENSE.txt"
cp ui/brands/LICENSE "$res/Icons-LICENSE.txt"
(cd macOS/TeamSSH && CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -mod=readonly -trimpath -buildvcs=false -o "$app/Contents/MacOS/RelayTeamSSH" .)
for module in crypto sys; do
    module_dir=$(cd macOS/TeamSSH && go list -m -f '{{.Dir}}' "golang.org/x/$module")
    cp "$module_dir/LICENSE" "$res/Go-$module-LICENSE.txt"
done
swiftc -parse-as-library -target arm64-apple-macos14 -O -D TEAM_PREVIEW \
    -module-cache-path "${TMPDIR:-/tmp}/RelayCombTeamModules" \
    src/RelayComb.swift iPad/App/{CloudProfile,LinkedProfile,Server,CloudControls,Pairing,DeviceCenter,ConnectionPanel}.swift \
    macOS/TeamPreview/{Preview,Remote}.swift -o "$app/Contents/MacOS/RelayCombTeam"
chmod -R a+rX "$app"
if [[ -n "${RELAYCOMB_SIGN_IDENTITY:-}" ]]; then
    codesign --force --options runtime --timestamp --sign "$RELAYCOMB_SIGN_IDENTITY" "$app/Contents/MacOS/RelayTeamSSH"
    codesign --force --options runtime --timestamp --sign "$RELAYCOMB_SIGN_IDENTITY" "$app"
else
    codesign --force --sign - "$app/Contents/MacOS/RelayTeamSSH"
    codesign --force --sign - "$app"
fi
codesign --verify --deep --strict "$app"

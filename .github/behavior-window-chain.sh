#!/usr/bin/env bash
# Runs inside the GitHub Actions linux-package job after the behavior
# process is listening and the desktop binary path is in DESKTOP_BIN.
# openbox supplies _NET_ACTIVE_WINDOW. Bare Xvfb does not, so xdotool
# windowactivate cannot deliver a Tauri Focused event without it.
set -euo pipefail

test -n "${DESKTOP_BIN:-}"
export DESKTOP_BIN

cat > /tmp/window-session.sh << 'SESSION'
#!/usr/bin/env bash
set -euo pipefail
openbox >/tmp/openbox.log 2>&1 &
sleep 1
xterm -geometry 40x10+0+0 -e "sleep 180" >/tmp/xterm.log 2>&1 &
sleep 1
launch() {
  env \
    GDK_CORE_DEVICE_EVENTS=1 \
    LUCKYAGENT_BEHAVIOR_E2E=1 \
    LUCKYAGENT_BEHAVIOR_URL=http://127.0.0.1:8766 \
    LUCKYAGENT_BEHAVIOR_TOKEN=ci-behavior-token \
    "$DESKTOP_BIN" >/tmp/desktop.log 2>&1 &
  echo $! >/tmp/desktop.pid
  sleep 8
}
# The packaged window comes up at 10x10. GTK ignores focus-in until it has a
# real size. Resize it, give focus to xterm, then give focus back.
show_main() {
  wid=$(xdotool search --name luckyagent-desktop | head -n 1)
  test -n "$wid"
  xdotool windowmap "$wid"
  xdotool windowmove "$wid" 40 40
  xdotool windowsize "$wid" 960 640
  echo "sized $wid"
  xwininfo -id "$wid" | awk '/Width:|Height:|Map State:|Absolute/'
}
focus_main() {
  wid=$(xdotool search --name luckyagent-desktop | head -n 1)
  test -n "$wid"
  xterm_id=$(xdotool search --class XTerm | head -n 1 || true)
  if [ -n "$xterm_id" ]; then
    xdotool windowfocus --sync "$xterm_id" || true
    sleep 1
  fi
  xdotool windowactivate --sync "$wid" || true
  xdotool windowfocus --sync "$wid" || true
  xdotool mousemove --window "$wid" 200 200
  xdotool click --window "$wid" 1
  echo "focused $wid now=$(xdotool getwindowfocus)"
}
launch
show_main
sleep 1
focus_main
sleep 2
focus_main
sleep 2
python3 - << 'PY'
import sqlite3
db = sqlite3.connect("/tmp/behavior-e2e/runtime/behavior.db")
n = db.execute("select count(*) from behavior_events").fetchone()[0]
print("unauthorized events", n)
if n != 0:
    raise SystemExit("unauthorized window focus recorded an event")
PY
curl -sf -H "Authorization: Bearer ci-behavior-token" -H "Content-Type: application/json" \
  -d '{"source":"own_focus","device_id":"desktop","confirm":true}' \
  http://127.0.0.1:8766/behavior/grant
echo
show_main
focus_main
sleep 3
echo "under-n ready"
show_main
focus_main
sleep 6
SESSION

chmod +x /tmp/window-session.sh
xvfb-run -a bash /tmp/window-session.sh

python3 - << 'PY'
import json, sqlite3, pathlib
db = sqlite3.connect("/tmp/behavior-e2e/runtime/behavior.db")
events = list(db.execute("select event_id, summary, grant_generation from behavior_events"))
proposals = list(db.execute("select proposal_id from behavior_proposals"))
snaps = list(db.execute("select snapshot_id from intent_snapshots"))
calls = pathlib.Path("/tmp/behavior-e2e/calls.jsonl")
lines = calls.read_text().splitlines() if calls.exists() else []
print(json.dumps({
    "events": events,
    "proposals": proposals,
    "snapshots": snaps,
    "model_calls": lines,
}, ensure_ascii=False))
if len(events) < 2 or len(proposals) < 1 or len(lines) != 1:
    raise SystemExit("window focus did not complete one batch")
if any(row[2] == 0 for row in events):
    raise SystemExit("an event was stored with generation 0")
PY

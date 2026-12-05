#!/usr/bin/env bash
# Real-window regression. The trigger is a GTK FocusIn on the top-level
# window named luckyagent-desktop, not a child and not an HTTP event post.
# GitHub-hosted Xvfb has already failed to emit that FocusIn (run 47483704381).
# This script records the window PID, WM_CLASS, and the tree, then asserts
# six states. It does not retry sizes or sleep lengths.
set -euo pipefail

test -n "${DESKTOP_BIN:-}"
export DESKTOP_BIN
HOME_DIR="${LUCKYAGENT_E2E_HOME:-/tmp/behavior-e2e}"
export HOME_DIR
DB="$HOME_DIR/runtime/behavior.db"

cat > /tmp/window-session.sh << 'SESSION'
#!/usr/bin/env bash
set -euo pipefail
HOME_DIR="${LUCKYAGENT_E2E_HOME:-/tmp/behavior-e2e}"
DB="$HOME_DIR/runtime/behavior.db"
openbox >/tmp/openbox.log 2>&1 &
sleep 1
launch() {
  if [ -f /tmp/desktop.pid ] && kill -0 "$(cat /tmp/desktop.pid)" 2>/dev/null; then
    kill "$(cat /tmp/desktop.pid)" 2>/dev/null || true
    sleep 1
  fi
  : > /tmp/desktop.log
  env \
    GDK_BACKEND=x11 \
    GDK_CORE_DEVICE_EVENTS=1 \
    LUCKYAGENT_BEHAVIOR_E2E=1 \
    LUCKYAGENT_BEHAVIOR_URL="${LUCKYAGENT_BEHAVIOR_URL:-http://127.0.0.1:8766}" \
    LUCKYAGENT_BEHAVIOR_TOKEN="${LUCKYAGENT_BEHAVIOR_TOKEN:-ci-behavior-token}" \
    "$DESKTOP_BIN" >>/tmp/desktop.log 2>&1 &
  echo $! >/tmp/desktop.pid
  sleep 6
}
# Identify the top-level window by PID and WM_CLASS. A WebKit child is not
# the window the Focused handler is attached to.
identify() {
  local pid wid class
  pid=$(cat /tmp/desktop.pid)
  wid=$(xdotool search --pid "$pid" --class luckyagent-desktop 2>/dev/null | head -n 1 || true)
  if [ -z "$wid" ]; then
    wid=$(xdotool search --pid "$pid" --name luckyagent-desktop 2>/dev/null | head -n 1 || true)
  fi
  test -n "$wid"
  class=$(xprop -id "$wid" WM_CLASS 2>/dev/null || true)
  echo "main pid=$pid wid=$wid $class"
  case "$class" in
    *uckyagent-desktop*) ;;
    *) echo "refusing a window that is not the desktop main window"; exit 1 ;;
  esac
  echo "$wid" >/tmp/desktop.wid
  xwininfo -root -tree | awk -v id="$wid" 'index($0,id){print}'
}
# Map once. On a real display GTK emits FocusIn here. Do not retune this.
show_once() {
  local wid
  wid=$(cat /tmp/desktop.wid)
  xdotool windowmap "$wid" || true
  xdotool windowmove "$wid" 40 40 || true
  xdotool windowsize "$wid" 960 640 || true
  sleep 2
}
stop_desktop() {
  if [ -f /tmp/desktop.pid ]; then
    kill "$(cat /tmp/desktop.pid)" 2>/dev/null || true
    sleep 1
  fi
}
launch
identify
show_once
python3 - << PY
import sqlite3
db = sqlite3.connect("$DB")
n = db.execute("select count(*) from behavior_events").fetchone()[0]
print("assert unauthorized", n)
if n != 0:
    raise SystemExit("unauthorized window focus recorded an event")
PY
# The product command is authorize_own_window_focus. The acceptance process
# has no page, so this POST is the same body that command sends.
curl -sf -H "Authorization: Bearer ${LUCKYAGENT_BEHAVIOR_TOKEN:-ci-behavior-token}" \
  -H "Content-Type: application/json" \
  -d '{"source":"own_focus","device_id":"desktop","confirm":true}' \
  "${LUCKYAGENT_BEHAVIOR_URL:-http://127.0.0.1:8766}/behavior/grant"
echo
stop_desktop
launch
identify
show_once
python3 - << PY
import pathlib, sqlite3
db = sqlite3.connect("$DB")
n = db.execute("select count(*) from behavior_events").fetchone()[0]
focused = db.execute("select count(*) from behavior_events where summary = 'LuckyAgent window focused'").fetchone()[0]
batch = int("${LUCKYAGENT_BEHAVIOR_E2E_BATCH:-2}")
calls = pathlib.Path("${LUCKYAGENT_BEHAVIOR_E2E_PROVIDER:-/tmp/behavior-e2e/calls.jsonl}")
lines = calls.read_text().splitlines() if calls.exists() else []
print("assert under N", n, "focused", focused, "calls", len(lines), "batch", batch)
# One map emits Focused and may also emit Blurred. Both are real events.
# Under N means the batch is not full yet, so the model has not been called.
if focused != 1 or n >= batch or lines:
    raise SystemExit("authorized under N called the model or missed the focus")
PY
BEFORE=$(python3 - << PY
import sqlite3
db = sqlite3.connect("$DB")
print(db.execute("select count(*) from behavior_events").fetchone()[0])
PY
)
FIRST=$(python3 - << PY
import sqlite3
db = sqlite3.connect("$DB")
print(db.execute("select event_id from behavior_events where summary = 'LuckyAgent window focused'").fetchone()[0])
PY
)
# Same event_id again, through the running window, not a new HTTP client.
kill -USR1 "$(cat /tmp/desktop.pid)"
sleep 2
if ! grep -q "behavior-e2e replay=$FIRST" /tmp/desktop.log; then
  echo "duplicate replay did not leave the window process"
  exit 1
fi
python3 - << PY
import sqlite3
db = sqlite3.connect("$DB")
n = db.execute("select count(*) from behavior_events").fetchone()[0]
print("assert duplicate", n, "before", $BEFORE)
if n != $BEFORE:
    raise SystemExit("replaying the same focus event_id changed the stored count")
PY
stop_desktop
launch
identify
show_once
sleep 4
python3 - << PY
import sqlite3, pathlib
db = sqlite3.connect("$DB")
n = db.execute("select count(*) from behavior_events").fetchone()[0]
proposals = db.execute("select count(*) from behavior_proposals").fetchone()[0]
calls = pathlib.Path("${LUCKYAGENT_BEHAVIOR_E2E_PROVIDER:-/tmp/behavior-e2e/calls.jsonl}")
lines = calls.read_text().splitlines() if calls.exists() else []
batch = int("${LUCKYAGENT_BEHAVIOR_E2E_BATCH:-2}")
print("assert full N", n, proposals, len(lines), "batch", batch)
if n < batch or proposals < 1 or len(lines) != 1:
    raise SystemExit("full batch did not produce one model call and one proposal")
pathlib.Path("/tmp/full-count.txt").write_text(str(n))
if any(row[0] == 0 for row in db.execute("select grant_generation from behavior_events")):
    raise SystemExit("an event was stored with generation 0")
PY
curl -sf -H "Authorization: Bearer ${LUCKYAGENT_BEHAVIOR_TOKEN:-ci-behavior-token}" \
  -H "Content-Type: application/json" \
  -d '{"source":"own_focus","device_id":"desktop","confirm":true,"revoke":true}' \
  "${LUCKYAGENT_BEHAVIOR_URL:-http://127.0.0.1:8766}/behavior/grant"
echo
stop_desktop
launch
identify
show_once
python3 - << PY
import sqlite3
db = sqlite3.connect("$DB")
n = db.execute("select count(*) from behavior_events").fetchone()[0]
print("assert revoke", n, "before", int(open("/tmp/full-count.txt").read()))
if n != int(open("/tmp/full-count.txt").read()):
    raise SystemExit("revoke did not stop new events")
PY
if [ -n "${BEHAVIOR_PID_FILE:-}" ]; then
  kill "$(cat "$BEHAVIOR_PID_FILE")" 2>/dev/null || true
  sleep 1
  nohup /tmp/behavior-e2e-bin >>/tmp/behavior-runtime.log 2>&1 &
  echo $! > "$BEHAVIOR_PID_FILE"
  sleep 3
fi
python3 - << PY
import sqlite3
db = sqlite3.connect("$DB")
events = db.execute("select count(*) from behavior_events").fetchone()[0]
proposals = db.execute("select count(*) from behavior_proposals").fetchone()[0]
grant = list(db.execute("select generation, authorized from behavior_grants"))
print("assert restart", events, proposals, grant)
if events != int(open("/tmp/full-count.txt").read()) or proposals < 1:
    raise SystemExit("restart lost the batch")
if not grant or grant[0][1] not in (0, False):
    raise SystemExit("restart restored a revoked grant")
PY
stop_desktop
SESSION

chmod +x /tmp/window-session.sh
if [ -n "${DISPLAY:-}" ] && [ "${WINDOW_CHAIN_DISPLAY:-}" = "real" ]; then
  bash /tmp/window-session.sh
else
  xvfb-run -a bash /tmp/window-session.sh
fi

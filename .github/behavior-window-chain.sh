#!/usr/bin/env bash
# Real-window regression. The trigger is a GTK FocusIn on the top-level
# window named luckyagent-desktop, not a child and not an HTTP event post.
# This script records the window PID, WM_CLASS, and the tree while DISPLAY is
# live, then verifies: unauthorized -> authorize -> under N -> duplicate replay
# -> pause -> resume -> full batch -> revoke -> runtime restart.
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
PROVIDER_FILE="${LUCKYAGENT_BEHAVIOR_E2E_PROVIDER:-/tmp/behavior-e2e/calls.jsonl}"
BATCH="${LUCKYAGENT_BEHAVIOR_E2E_BATCH:-2}"
BEHAVIOR_URL="${LUCKYAGENT_BEHAVIOR_URL:-http://127.0.0.1:8766}"
BEHAVIOR_TOKEN="${LUCKYAGENT_BEHAVIOR_TOKEN:-ci-behavior-token}"

stop_desktop() {
  if [ -f /tmp/desktop.pid ]; then
    kill "$(cat /tmp/desktop.pid)" 2>/dev/null || true
    sleep 1
  fi
}

# Capture X11 window tree and diagnostics while DISPLAY is still live inside xvfb-run.
capture_failure() {
  local code=$?
  if [ "$code" -ne 0 ]; then
    mkdir -p /tmp/behavior-failure
    xwininfo -root -tree > /tmp/behavior-failure/window-tree.txt 2>&1 || true
    xdotool search --class luckyagent-desktop getwindowpid %@ > /tmp/behavior-failure/window-pid.txt 2>&1 || true
    cp /tmp/desktop.log /tmp/behavior-failure/desktop.log 2>/dev/null || true
    cp /tmp/behavior-runtime.log /tmp/behavior-failure/behavior-runtime.log 2>/dev/null || true
    cp /tmp/openbox.log /tmp/behavior-failure/openbox.log 2>/dev/null || true
    cp "$PROVIDER_FILE" /tmp/behavior-failure/calls.jsonl 2>/dev/null || true
    if [ -f "$DB" ]; then
      sqlite3 "$DB" '.dump' > /tmp/behavior-failure/behavior.sql 2>&1 || true
    fi
  fi
  stop_desktop
}
trap capture_failure EXIT

if ! gdbus introspect --session --dest org.a11y.Bus --object-path /org/a11y/bus >/dev/null 2>&1; then
  /usr/libexec/at-spi-bus-launcher >/tmp/at-spi.log 2>&1 &
  sleep 1
fi
openbox >/tmp/openbox.log 2>&1 &
sleep 1

launch() {
  if [ -f /tmp/desktop.pid ] && kill -0 "$(cat /tmp/desktop.pid)" 2>/dev/null; then
    kill "$(cat /tmp/desktop.pid)" 2>/dev/null || true
    sleep 1
  fi
  : > /tmp/desktop.log
  : > /tmp/behavior-e2e-click
  : > /tmp/behavior-e2e-replay
  env \
    GDK_BACKEND=x11 \
    GDK_CORE_DEVICE_EVENTS=1 \
    WEBKIT_DISABLE_DMABUF_RENDERER=1 \
    WEBKIT_DISABLE_COMPOSITING_MODE=1 \
    LUCKYAGENT_BEHAVIOR_E2E=1 \
    LUCKYAGENT_BEHAVIOR_URL="$BEHAVIOR_URL" \
    LUCKYAGENT_BEHAVIOR_TOKEN="$BEHAVIOR_TOKEN" \
    "$DESKTOP_BIN" >>/tmp/desktop.log 2>&1 &
  echo $! >/tmp/desktop.pid
  sleep 2
}

# Identify the viewable top-level window. The process also owns a 10x10 / 20x20
# InputOnly stub window with the same WM_CLASS while GTK initializes. Poll with
# a bounded timeout instead of failing after one fixed sleep.
identify() {
  local pid wid class width height attempt
  pid=$(cat /tmp/desktop.pid)
  wid=""
  width=0
  height=0
  for attempt in $(seq 1 25); do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "desktop process pid=$pid exited early before window appeared"
      tail -n 80 /tmp/desktop.log || true
      exit 1
    fi
    for candidate in $(xdotool search --pid "$pid" --class luckyagent-desktop 2>/dev/null || true); do
      class=$(xprop -id "$candidate" WM_CLASS 2>/dev/null || true)
      case "$class" in
        *uckyagent-desktop*) ;;
        *) continue ;;
      esac
      width=$(xwininfo -id "$candidate" 2>/dev/null | awk '/Width:/{print $2}')
      height=$(xwininfo -id "$candidate" 2>/dev/null | awk '/Height:/{print $2}')
      if [ "${width:-0}" -lt 100 ] || [ "${height:-0}" -lt 100 ]; then
        echo "skip stub wid=$candidate ${width:-0}x${height:-0} (attempt $attempt)"
        continue
      fi
      wid=$candidate
      break
    done
    if [ -n "$wid" ]; then
      break
    fi
    sleep 1
  done
  if [ -z "$wid" ]; then
    echo "no viewable luckyagent-desktop window found for pid=$pid within 25s"
    tail -n 80 /tmp/desktop.log || true
    exit 1
  fi
  class=$(xprop -id "$wid" WM_CLASS 2>/dev/null || true)
  echo "main pid=$pid wid=$wid $class ${width}x${height}"
  echo "$wid" >/tmp/desktop.wid
  xwininfo -id "$wid" | awk '/Absolute|Width:|Height:|Map State|Class:/'
}

# Map the viewable window once and ensure GTK FocusIn fired after Tauri's run
# loop is live (page-loaded=1). Do not synthesize a second focus when show()
# already emitted one.
show_once() {
  local wid attempt
  wid=$(cat /tmp/desktop.wid)
  for attempt in $(seq 1 30); do
    if grep -q "behavior-e2e page-loaded=1" /tmp/desktop.log 2>/dev/null; then
      break
    fi
    sleep 0.5
  done
  xdotool windowmap "$wid" || true
  xdotool windowactivate --sync "$wid" || true
  xdotool windowmove "$wid" 40 40 || true
  xdotool windowsize "$wid" 960 640 || true
  sleep 2
  if ! grep -q "behavior-e2e focused=true" /tmp/desktop.log 2>/dev/null; then
    xdotool windowunmap "$wid" || true
    sleep 0.5
    xdotool windowmap "$wid" || true
    xdotool windowactivate --sync "$wid" || true
    sleep 2
  fi
}

# The grant buttons live in the connection popover. The shell reads the label
# and runs that button's onClick. A direct POST to /behavior/grant is not this path.
click_button() {
  local label="$1" marker="$2"
  local before after attempt
  for attempt in $(seq 1 20); do
    if grep -q "behavior-e2e page-loaded=1" /tmp/desktop.log 2>/dev/null; then
      break
    fi
    sleep 0.5
  done
  before=$(grep -c "$marker" /tmp/desktop.log || true)
  printf '%s\n' "$label" > /tmp/behavior-e2e-click
  for attempt in $(seq 1 24); do
    sleep 0.5
    after=$(grep -c "$marker" /tmp/desktop.log || true)
    if [ "$after" -gt "$before" ]; then
      return 0
    fi
  done
  echo "button $label did not run in the window"
  tail -n 80 /tmp/desktop.log || true
  exit 1
}

wait_grant_state() {
  local want_auth="$1" want_paused="$2" want_gen="${3:-}"
  python3 - "$DB" "$want_auth" "$want_paused" "$want_gen" << 'PY'
import sqlite3, sys, time
db_path, want_auth, want_paused, want_gen = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
deadline = time.time() + 6.0
last = None
while time.time() < deadline:
    db = sqlite3.connect(db_path)
    rows = list(db.execute("select generation, authorized, paused from behavior_grants where source = 'own_focus' and device_id = 'desktop'"))
    db.close()
    if rows:
        gen, auth, paused = rows[0]
        last = rows[0]
        if auth == want_auth and paused == want_paused and (not want_gen or gen == int(want_gen)):
            print(gen)
            sys.exit(0)
    time.sleep(0.25)
raise SystemExit(f"grant did not reach auth={want_auth} paused={want_paused} gen={want_gen or 'any'} (last={last})")
PY
}

event_count() {
  python3 - "$DB" << 'PY'
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
print(db.execute("select count(*) from behavior_events").fetchone()[0])
PY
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

click_button "授权本窗口焦点" "behavior-e2e authorize=clicked"
GRANT_GEN=$(wait_grant_state 1 0)
echo "assert authorized generation=$GRANT_GEN"

stop_desktop
launch
identify
show_once
python3 - << PY
import pathlib, sqlite3
db = sqlite3.connect("$DB")
n = db.execute("select count(*) from behavior_events").fetchone()[0]
focused = db.execute("select count(*) from behavior_events where summary = 'LuckyAgent window focused'").fetchone()[0]
batch = int("$BATCH")
calls = pathlib.Path("$PROVIDER_FILE")
lines = calls.read_text().splitlines() if calls.exists() else []
print("assert under N", n, "focused", focused, "calls", len(lines), "batch", batch)
# One map emits Focused and may also emit Blurred. Both are real events.
# Under N means the batch is not full yet, so the model has not been called.
if focused != 1 or n >= batch or lines:
    raise SystemExit("authorized under N called the model or missed the focus")
PY

BEFORE=$(event_count)
FIRST=$(python3 - << PY
import sqlite3
db = sqlite3.connect("$DB")
print(db.execute("select event_id from behavior_events where summary = 'LuckyAgent window focused'").fetchone()[0])
PY
)
# Same event_id again, through the running window, not a new HTTP client.
printf 'replay\n' > /tmp/behavior-e2e-replay
for _ in $(seq 1 16); do
  if grep -q "behavior-e2e replay=$FIRST" /tmp/desktop.log; then
    break
  fi
  sleep 0.5
done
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

# Pause regression: pause via UI button, verify generation unchanged and new focus ignored.
click_button "暂停本窗口焦点" "behavior-e2e pause=clicked"
PAUSED_GEN=$(wait_grant_state 1 1 "$GRANT_GEN")
PAUSED_BEFORE=$(event_count)
echo "assert paused generation=$PAUSED_GEN events_before=$PAUSED_BEFORE"
stop_desktop
launch
identify
show_once
python3 - << PY
import pathlib, sqlite3
db = sqlite3.connect("$DB")
n = db.execute("select count(*) from behavior_events").fetchone()[0]
calls = pathlib.Path("$PROVIDER_FILE")
lines = calls.read_text().splitlines() if calls.exists() else []
print("assert paused focus ignored", n, "before", $PAUSED_BEFORE, "calls", len(lines))
if n != $PAUSED_BEFORE or lines:
    raise SystemExit("paused window focus still recorded an event or called the model")
PY

# Resume regression: resume via UI button under the same generation, then fill one batch.
click_button "恢复本窗口焦点" "behavior-e2e resume=clicked"
RESUMED_GEN=$(wait_grant_state 1 0 "$GRANT_GEN")
echo "assert resumed generation=$RESUMED_GEN"

for _ in 1 2 3 4; do
  stop_desktop
  launch
  identify
  show_once
  cur=$(event_count)
  echo "after resume show_once events=$cur batch=$BATCH"
  if [ "$cur" -ge "$BATCH" ]; then
    break
  fi
done

python3 - << PY
import pathlib, sqlite3, time
deadline = time.time() + 10.0
proposals = 0
lines = []
n = 0
while time.time() < deadline:
    db = sqlite3.connect("$DB")
    n = db.execute("select count(*) from behavior_events").fetchone()[0]
    proposals = db.execute("select count(*) from behavior_proposals").fetchone()[0]
    db.close()
    calls = pathlib.Path("$PROVIDER_FILE")
    lines = calls.read_text().splitlines() if calls.exists() else []
    if n >= int("$BATCH") and proposals >= 1 and len(lines) >= 1:
        break
    time.sleep(0.5)
db = sqlite3.connect("$DB")
snaps = list(db.execute("select seq, consumed, consume_reason from intent_snapshots order by seq"))
heads = list(db.execute("select seq, snapshot_id from intent_snapshot_head"))
ids = list(db.execute("select proposal_id, snapshot_seq from behavior_proposals"))
batches = list(db.execute("select seq, state from behavior_batches order by seq"))
print("assert full N", n, proposals, len(lines), "batch", "$BATCH")
print("chain events", n, "batches", batches, "snapshots", snaps, "head", heads, "proposals", ids, "calls", len(lines))
if n < int("$BATCH") or proposals < 1 or len(lines) != 1:
    raise SystemExit("full batch did not produce one model call and one proposal")
if any(row[0] == 0 for row in db.execute("select grant_generation from behavior_events")):
    raise SystemExit("an event was stored with generation 0")
PY

# Revoke regression: revoke via UI button, verify new focus stops recording.
click_button "撤销本窗口焦点" "behavior-e2e revoke=clicked"
REVOKED_GEN=$(wait_grant_state 0 1)
echo "assert revoked generation=$REVOKED_GEN"
REVOKE_COUNT=$(event_count)
echo "$REVOKE_COUNT" > /tmp/full-count.txt
if [ "$REVOKE_COUNT" -lt "$BATCH" ]; then
  echo "revoke lost sealed batch events: count=$REVOKE_COUNT batch=$BATCH"
  exit 1
fi
stop_desktop
launch
identify
show_once
python3 - << PY
import sqlite3
db = sqlite3.connect("$DB")
n = db.execute("select count(*) from behavior_events").fetchone()[0]
expected = int(open("/tmp/full-count.txt").read())
print("assert revoke", n, "before", expected)
if n != expected:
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
grant = list(db.execute("select generation, authorized, paused from behavior_grants"))
snaps = list(db.execute("select seq, consumed, consume_reason from intent_snapshots order by seq"))
expected = int(open("/tmp/full-count.txt").read())
print("assert restart", events, proposals, grant, snaps)
if events != expected or proposals < 1:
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

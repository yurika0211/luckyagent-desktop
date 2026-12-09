#!/usr/bin/env bash
# Local acceptance for Desktop PR #19 against frozen Runtime 21667f8.
# The grant and revoke actions are the window buttons. This script does not
# POST /behavior/grant. It stores the test bearer in the session keyring
# first, because the button reads that secret and refuses an empty token.
set -euo pipefail

DESKTOP_BIN="${DESKTOP_BIN:?set DESKTOP_BIN to the desktop executable}"
HOME_DIR="${LUCKYAGENT_E2E_HOME:?set LUCKYAGENT_E2E_HOME}"
BEHAVIOR_URL="${LUCKYAGENT_BEHAVIOR_URL:-http://127.0.0.1:18766}"
TOKEN="${LUCKYAGENT_BEHAVIOR_TOKEN:-m0-accept-bearer}"
BATCH="${LUCKYAGENT_BEHAVIOR_E2E_BATCH:-3}"
DB="$HOME_DIR/runtime/behavior.db"
LOG="${ACCEPT_LOG:-/tmp/m0-accept-desktop.log}"
CLICK=/tmp/behavior-e2e-click

export DISPLAY="${DISPLAY:-:0}"
export GDK_BACKEND=x11
export GDK_CORE_DEVICE_EVENTS=1
export LUCKYAGENT_BEHAVIOR_E2E=1
export LUCKYAGENT_BEHAVIOR_URL="$BEHAVIOR_URL"
unset LUCKYAGENT_BEHAVIOR_TOKEN

python3 - << PY
import os
import dbus
token = os.environ["TOKEN"]
bus = dbus.SessionBus()
service = dbus.Interface(bus.get_object("org.freedesktop.secrets", "/org/freedesktop/secrets"), "org.freedesktop.Secret.Service")
collection = dbus.Interface(bus.get_object("org.freedesktop.secrets", "/org/freedesktop/secrets/aliases/default"), "org.freedesktop.Secret.Collection")
for path in collection.SearchItems({"luckyagent-desktop": "api-key"}):
    dbus.Interface(bus.get_object("org.freedesktop.secrets", path), "org.freedesktop.Secret.Item").Delete()
output, session = service.OpenSession("plain", dbus.String("", variant_level=1))
props = dbus.Dictionary({
    "org.freedesktop.Secret.Item.Label": "LuckyAgent desktop API key",
    "org.freedesktop.Secret.Item.Attributes": dbus.Dictionary({"luckyagent-desktop": "api-key"}, signature="ss"),
}, signature="sv")
secret = dbus.Struct((dbus.ObjectPath(session), dbus.ByteArray(b""), dbus.ByteArray(token.encode()), "text/plain"), signature="oayays")
item, prompt = collection.CreateItem(props, secret, True)
dbus.Interface(bus.get_object("org.freedesktop.secrets", session), "org.freedesktop.Secret.Session").Close()
print("keyring item", item, "prompt", prompt)
PY

launch() {
  if [ -f /tmp/m0-accept-desk.pid ] && kill -0 "$(cat /tmp/m0-accept-desk.pid)" 2>/dev/null; then
    kill "$(cat /tmp/m0-accept-desk.pid)" 2>/dev/null || true
    sleep 1
  fi
  : > "$LOG"
  HOME="$HOME_DIR" XDG_CONFIG_HOME="$HOME_DIR/.config" XDG_DATA_HOME="$HOME_DIR/.local/share" \
    "$DESKTOP_BIN" >>"$LOG" 2>&1 &
  echo $! >/tmp/m0-accept-desk.pid
  sleep 6
}

click_button() {
  local label="$1" marker="$2" before after
  before=$(grep -c "$marker" "$LOG" || true)
  printf '%s\n' "$label" > "$CLICK"
  sleep 2
  after=$(grep -c "$marker" "$LOG" || true)
  if [ "$after" -le "$before" ]; then
    echo "layer button: $label did not run"
    exit 1
  fi
  echo "layer button: $label ran"
}

count_events() {
  python3 - << PY
import sqlite3
print(sqlite3.connect("$DB").execute("select count(*) from behavior_events").fetchone()[0])
PY
}

echo "layer runtime: $BEHAVIOR_URL"
launch
echo "layer window: pid $(cat /tmp/m0-accept-desk.pid)"
unauthorized=$(count_events)
echo "assert unauthorized $unauthorized"
test "$unauthorized" = 0

click_button "授权本窗口焦点" "behavior-e2e authorize=clicked"
if ! grep -q "behavior-e2e authorize=clicked" "$LOG"; then
  echo "layer invoke: authorize command did not run"
  exit 1
fi
echo "layer invoke: authorize command ran"
# The command log is emitted before the keyring read and the HTTP call.
sleep 1
python3 - << PY
import json, sqlite3, urllib.request
db = sqlite3.connect("$DB")
rows = list(db.execute("select generation, authorized from behavior_grants"))
print("assert grant", rows)
if not rows or rows[0][1] not in (1, True):
    raise SystemExit("layer http: button click did not authorize")
print("layer http: grant stored")
PY

# Fill one batch by mapping the real window. Focused is the product callback.
# This loop stops at the batch size. It does not post events.
for i in 1 2 3 4 5 6; do
  n=$(count_events)
  echo "events $n"
  if [ "$n" -ge "$BATCH" ]; then
    break
  fi
  # Hide and show the top-level window so GTK emits another FocusIn.
  wid=$(xdotool search --pid "$(cat /tmp/m0-accept-desk.pid)" --class luckyagent-desktop | head -1 || true)
  if [ -n "${wid:-}" ]; then
    xdotool windowunmap "$wid" || true
    sleep 1
    xdotool windowmap "$wid" || true
    sleep 2
  fi
done

python3 - << PY
import pathlib, sqlite3
db = sqlite3.connect("$DB")
n = db.execute("select count(*) from behavior_events").fetchone()[0]
proposals = db.execute("select count(*) from behavior_proposals").fetchone()[0]
calls = pathlib.Path("$HOME_DIR/calls.jsonl")
lines = calls.read_text().splitlines() if calls.exists() else []
print("assert full", n, "proposals", proposals, "calls", len(lines))
if n < $BATCH or proposals != 1 or len(lines) < 1:
    raise SystemExit("full batch did not produce one proposal")
ids = list(db.execute("select proposal_id from behavior_proposals"))
print("proposal", ids)
PY

before=$(count_events)
click_button "撤销本窗口焦点" "behavior-e2e revoke=clicked"
sleep 2
after=$(count_events)
echo "assert revoke before $before after $after"
test "$before" = "$after"

echo "accept script reached revoke"

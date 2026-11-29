#!/usr/bin/env bash
# Live check of the phenix VNC recording and playback routes (sandialabs/sceptre-phenix#575)
# on the vnc-demo experiment of this directory. It needs a running phenix ui built from the
# feature branch, minimega 3.4.0 or later on every node, curl and jq.
#
#   PHENIX_URL      phenix ui base URL                (default http://localhost:3000)
#   ADMIN_TOKEN     token of a user with Experiment User or more on vnc-demo (required)
#   VIEWER_TOKEN    token of a user with the vnc-recording-viewer role (optional)
#   EXP             experiment name                     (default vnc-demo)
#
# The script prints each step and stops at the first check that fails. It changes only the
# vnc-demo experiment: it starts and stops recordings of rec-src and plays one to rec-dst.
set -euo pipefail

PHENIX_URL="${PHENIX_URL:-http://localhost:3000}"
EXP="${EXP:-vnc-demo}"
: "${ADMIN_TOKEN:?set ADMIN_TOKEN, for example ADMIN_TOKEN=\$(phenix admin token create admin)}"
OUT="${OUT:-./vnc-recording-results}"
mkdir -p "$OUT"

api="$PHENIX_URL/api/v1/experiments/$EXP/vms"

# call TOKEN METHOD PATH [BODY] prints the status code and leaves the body in $OUT/body
call() {
  local token=$1 method=$2 path=$3 body=${4:-}
  local args=(-s -o "$OUT/body" -w '%{http_code}' -X "$method" -H "X-Phenix-Auth-Token: Bearer $token")
  if [[ -n $body ]]; then
    args+=(-H 'Content-Type: application/json' --data "$body")
  fi
  curl "${args[@]}" "$api/$path"
}

# expect WHAT WANT GOT fails the script unless GOT is WANT
expect() {
  if [[ $3 != "$2" ]]; then
    echo "FAIL: $1: got HTTP $3, want $2: $(cat "$OUT/body")" >&2
    exit 1
  fi
  echo "ok:   $1 (HTTP $3)"
}

step() { echo; echo "== $*"; }

step "1. the experiment runs (open the rec-src console in the UI now: step 2)"
expect "list rec-src recordings" 200 "$(call "$ADMIN_TOKEN" GET rec-src/vnc/recordings)"
jq -e '.running == true' "$OUT/body" > /dev/null || { echo "FAIL: $EXP is not running" >&2; exit 1; }

step "3. start a keyboard recording of rec-src"
expect "start kb" 201 "$(call "$ADMIN_TOKEN" POST rec-src/vnc/recordings '{"type":"kb"}')"
KB=$(jq -r .id "$OUT/body")
echo "      recording $KB at $(jq -r .path "$OUT/body") on $(jq -r .host "$OUT/body")"
expect "a second kb start is a conflict" 409 "$(call "$ADMIN_TOKEN" POST rec-src/vnc/recordings '{"type":"kb"}')"
expect "a download while it records is a conflict" 409 "$(call "$ADMIN_TOKEN" GET "rec-src/vnc/recordings/$KB")"

step "4. type in the rec-src console now (for example: echo phenix-vnc-recording-test, then Enter)"
read -r -p "      press Enter here when done typing in the console " _

step "5. stop the keyboard recording"
expect "stop kb" 200 "$(call "$ADMIN_TOKEN" DELETE 'rec-src/vnc/recordings?type=kb')"
jq -e '.stopped == ["kb"]' "$OUT/body" > /dev/null
expect "a second stop is a conflict" 409 "$(call "$ADMIN_TOKEN" DELETE 'rec-src/vnc/recordings?type=kb')"

step "6. download the keyboard recording"
expect "download kb" 200 "$(call "$ADMIN_TOKEN" GET "rec-src/vnc/recordings/$KB")"
cp "$OUT/body" "$OUT/rec-src_$KB"
echo "      $(wc -l < "$OUT/rec-src_$KB") events in $OUT/rec-src_$KB (KeyEvent lines: $(grep -c KeyEvent "$OUT/rec-src_$KB" || true))"
if grep -qvE '^(#.*|[0-9]+:(KeyEvent|PointerEvent),.*|)$' "$OUT/rec-src_$KB"; then
  echo "FAIL: the recording has lines other than key and pointer events" >&2
  exit 1
fi

step "7. play the recording to rec-dst"
expect "play to rec-dst" 204 "$(call "$ADMIN_TOKEN" POST rec-dst/vnc/playback "{\"recording\":\"$KB\",\"vm\":\"rec-src\"}")"
expect "rec-dst lists its playback" 200 "$(call "$ADMIN_TOKEN" GET rec-dst/vnc/recordings)"
jq '.playback' "$OUT/body"
echo "      watch the rec-dst console type the recorded keys"
sleep 5
call "$ADMIN_TOKEN" DELETE rec-dst/vnc/playback > /dev/null || true

step "8. start and stop a framebuffer recording of rec-src"
expect "start fb" 201 "$(call "$ADMIN_TOKEN" POST rec-src/vnc/recordings '{"type":"fb"}')"
FB=$(jq -r .id "$OUT/body")
echo "      recording the screen for 10 s; move a window or type in the rec-src console"
sleep 10
expect "stop fb" 200 "$(call "$ADMIN_TOKEN" DELETE 'rec-src/vnc/recordings?type=fb')"
expect "download fb" 200 "$(call "$ADMIN_TOKEN" GET "rec-src/vnc/recordings/$FB")"
cp "$OUT/body" "$OUT/rec-src_$FB"
gzip -t "$OUT/rec-src_$FB" && echo "ok:   $FB is a complete gzip stream ($(stat -c %s "$OUT/rec-src_$FB") bytes)"
expect "a framebuffer playback is refused" 400 "$(call "$ADMIN_TOKEN" POST rec-src/vnc/playback "{\"recording\":\"$FB\"}")"

step "9. list the recordings"
expect "list rec-src recordings" 200 "$(call "$ADMIN_TOKEN" GET rec-src/vnc/recordings)"
jq -r '.recordings[] | "      \(.type) \(.state) \(.id) \(.size) bytes"' "$OUT/body"

step "10. permission checks"
expect "an unknown VM is not found" 404 "$(call "$ADMIN_TOKEN" GET missing/vnc/recordings)"
expect "an ID that is not one is refused" 400 "$(call "$ADMIN_TOKEN" GET 'rec-src/vnc/recordings/a.pcap')"
expect "a VM target is refused" 400 "$(call "$ADMIN_TOKEN" POST rec-dst/vnc/playback "{\"recording\":\"$KB\",\"vm\":\"all\"}")"
if [[ -n ${VIEWER_TOKEN:-} ]]; then
  expect "the viewer lists" 200 "$(call "$VIEWER_TOKEN" GET rec-src/vnc/recordings)"
  expect "the viewer downloads" 200 "$(call "$VIEWER_TOKEN" GET "rec-src/vnc/recordings/$KB")"
  expect "the viewer may not start" 403 "$(call "$VIEWER_TOKEN" POST rec-src/vnc/recordings '{"type":"kb"}')"
  expect "the viewer may not stop" 403 "$(call "$VIEWER_TOKEN" DELETE rec-src/vnc/recordings)"
  expect "the viewer may not play" 403 "$(call "$VIEWER_TOKEN" POST rec-dst/vnc/playback "{\"recording\":\"$KB\",\"vm\":\"rec-src\"}")"
else
  echo "      VIEWER_TOKEN not set: skipped the checks of the vnc-recording-viewer role"
fi

echo
echo "All checks passed. Recordings saved in $OUT."

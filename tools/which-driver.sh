#!/bin/bash
# Safari's driver on a Mac with Xcode 27: which Xcode does it find the phone with? Then the camera check with that one, and
# a look at Device Hub, which took the Simulator's place. A tool for one question, to be taken away when it is answered.
phone=$1
mkdir -p pictures/hub
say() { printf '%4s s  %s\n' "$SECONDS" "$*"; }
most() { perl -e 'alarm shift; exec @ARGV' "$@"; }
use() { sudo xcode-select -s "/Applications/Xcode_$1.app"; }
ls -d /Applications/Xcode*.app; ls "$(xcode-select -p)/Applications"; safaridriver --version; sw_vers | tr '\n' ' '; echo
use 27.2; xcrun simctl list runtimes | grep iOS
most 60 xcrun devicectl help device orientation set 2>&1 | head -20
number() {
  xcrun simctl list devices available -j | node -e '
    const { devices } = JSON.parse(require("fs").readFileSync(0, "utf8")), [name, os] = process.argv.slice(1);
    console.log(devices[`com.apple.CoreSimulator.SimRuntime.iOS-${os.replace(".", "-")}`]?.find((one) => one.name === name)?.udid || "");' "$phone" "$1"
}
ask() { # what is asked for besides Safari
  safaridriver -p 4456 >/dev/null 2>&1 & local driver=$!
  for look in $(seq 60); do curl -s -m 5 -o /dev/null http://127.0.0.1:4456/status && break; sleep 0.5; done
  curl -s -m 170 -X POST -H 'content-type: application/json' http://127.0.0.1:4456/session \
    -d "{\"capabilities\":{\"alwaysMatch\":{\"browserName\":\"safari\",\"safari:diagnose\":true$1}}}" | tr -d '\n' | cut -c1-300
  kill $driver; wait $driver 2>/dev/null
}
found=
for os in 27.2 27.0; do
  use 27.2; id=$(number "$os")
  [ -n "$id" ] || { say "no $phone with iOS $os"; continue; }
  xcrun simctl bootstatus "$id" -b >/dev/null 2>&1; say "$phone with iOS $os is on"
  xcrun simctl launch "$id" com.apple.mobilesafari; sleep 60
  for kit in 27.2 27.1 27.3 27.0; do
    use "$kit" || continue
    said=$(ask ",\"platformName\":\"iOS\",\"safari:useSimulator\":true,\"safari:deviceUDID\":\"$id\"")
    say "iOS $os, Xcode $kit, by its number: $said"
    case $said in *sessionId*) found=$os; break 2;; esac
    said=$(ask ',"platformName":"iOS","safari:useSimulator":true')
    say "iOS $os, Xcode $kit, any phone: $said"
    case $said in *sessionId*) break;; esac
  done
  say "nothing on iOS $os"
  [ "$os" = 27.0 ] || xcrun simctl shutdown "$id"
done
if [ -z "$found" ]; then
  for log in $(find ~/Library/Logs/com.apple.WebDriver -type f 2>/dev/null | tail -2); do echo "== $log"; head -c 6000 "$log" | cut -c1-400; done
fi
s=1
if [ -n "$found" ]; then
  pkill -x safaridriver; sleep 3
  node tools/check-try-aamio-iphone.mjs "$phone" "$found" pictures; s=$?
fi
say "Device Hub"
open "devices://device/open?id=$id" || open -a DeviceHub; sleep 60
for ask in 'name of every process whose background only is false' \
  'tell process "DeviceHub" to get {name, position, size} of every window' \
  'tell process "DeviceHub" to get name of every menu bar item of menu bar 1' \
  'tell process "DeviceHub" to get name of every menu item of menu 1 of every menu bar item of menu bar 1' \
  'tell process "DeviceHub" to get {role, description, position, size} of every UI element of window 1'; do
  echo "- $(most 60 osascript -e "tell application \"System Events\" to $ask" 2>&1 | cut -c1-2500)"
done
screencapture -x pictures/hub/hub.png
sips -Z 1600 -s format jpeg pictures/hub/hub.png --out pictures/hub/hub.jpg >/dev/null; rm -f pictures/hub/hub.png
exit $s

#!/bin/bash
# Which Xcode, and which iOS, does Safari's driver find a phone with? For machines with more than one of each.
# A tool for one question, to be taken away when it is answered.
phone=$1
say() { printf '%4s s  %s\n' "$SECONDS" "$*"; }
ls -d /Applications/Xcode*.app; xcode-select -p; safaridriver --version; sw_vers | tr '\n' ' '; echo
xcrun simctl list runtimes | grep iOS
number() {
  xcrun simctl list devices available -j | node -e '
    const { devices } = JSON.parse(require("fs").readFileSync(0, "utf8")), [name, os] = process.argv.slice(1);
    console.log(devices[`com.apple.CoreSimulator.SimRuntime.iOS-${os.replace(".", "-")}`]?.find((one) => one.name === name)?.udid || "");' "$phone" "$1"
}
ask() { # what is asked for besides Safari
  safaridriver -p 4455 >/dev/null 2>&1 & local driver=$!
  for look in $(seq 40); do curl -s -m 5 -o /dev/null http://127.0.0.1:4455/status && break; sleep 0.5; done
  curl -s -m 170 -X POST -H 'content-type: application/json' http://127.0.0.1:4455/session \
    -d "{\"capabilities\":{\"alwaysMatch\":{\"browserName\":\"safari\",\"safari:diagnose\":true$1}}}" | tr -d '\n' | cut -c1-420
  echo
  kill $driver; wait $driver 2>/dev/null
}
for os in 27.2 27.0; do
  id=$(number "$os")
  [ -n "$id" ] || { say "no $phone with iOS $os"; continue; }
  xcrun simctl bootstatus "$id" -b >/dev/null 2>&1; say "$phone with iOS $os is on"
  xcrun simctl launch "$id" com.apple.mobilesafari; sleep 60
  for kit in 27.2 27.1 27.3 27.0; do
    sudo xcode-select -s "/Applications/Xcode_$kit.app" || continue
    say "iOS $os, Xcode $kit: $(xcrun simctl list devices booted | grep -c Booted) phone on"
    say "  its number:   $(ask ",\"platformName\":\"iOS\",\"safari:useSimulator\":true,\"safari:deviceUDID\":\"$id\"")"
    say "  any phone:    $(ask ',"platformName":"iOS","safari:useSimulator":true')"
  done
  xcrun simctl shutdown "$id"
done
for log in $(ls -t ~/Library/Logs/com.apple.WebDriver/* 2>/dev/null | head -3); do echo "== $log"; grep -iE "host|simul|device|match|error" "$log" | head -40 | cut -c1-300; done

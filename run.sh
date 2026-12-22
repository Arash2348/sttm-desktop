#!/bin/bash
# usage: run.sh <case>   stable-only | exp-only | stable-then-exp | stable-then-exp-resigned | stable-then-exp-fixed
set -u
CASE=$1; HERE=$(cd "$(dirname "$0")" && pwd); O=$HERE/out; mkdir -p "$O"
S=https://sttm-releases.s3.us-west-2.amazonaws.com/mac-arm64
sw_vers; csrutil status; whoami
GW=$(route -n get default | awk '/gateway/{print $2}'); echo "router $GW"
get() { # url sha512(base64)
  curl -sSfL -o /tmp/a.zip "$S/$1"
  [ "$(openssl dgst -sha512 -binary /tmp/a.zip | base64 | tr -d '\n')" = "$2" ] && echo "sha512 ok $1" || { echo "sha512 MISMATCH"; exit 1; }
  sudo ditto -xk /tmp/a.zip /Applications; rm /tmp/a.zip; }
state() { # what macOS has recorded for local network access: names, bundle ids, UUIDs
  echo "--- state: $1"
  sudo plutil -p /Library/Preferences/com.apple.networkextension.plist 2>/dev/null | grep -iE "sttm|sikhi|4c4c442a|MulticastPreference|DenyMulticast" | sort | uniq -c
  sudo cp /Library/Preferences/com.apple.networkextension*.plist "$O/" 2>/dev/null; sudo chmod -R a+r "$O"
  for f in "$O"/com.apple.networkextension*.plist; do [ -f "$f" ] && cp "$f" "$O/$1-$(basename "$f")"; done; }
allow() { osascript -e 'tell application "System Events"
 set r to ""
 repeat with p in {"UserNotificationCenter","CoreServicesUIAgent"}
  if exists process p then
   repeat with w in windows of process p
    try
     set r to r & p & ": " & (value of static texts of w as text) & " | buttons: " & (name of buttons of w as text) & linefeed
     if exists button "Allow" of w then click button "Allow" of w
    end try
   end repeat
  end if
 end repeat
 return r
end tell' 2>&1; }
probe() { # app-name tag
  local A="/Applications/$1.app"; echo "=== $2: $1"
  dwarfdump --uuid "$A/Contents/MacOS/$1"; codesign -dv "$A" 2>&1 | grep -E "^Identifier|^Signature|^TeamIdentifier"; codesign --verify --strict "$A" && echo "signature valid"
  rm -f /tmp/$2.log
  open -n -a "$A" --env ELECTRON_RUN_AS_NODE=1 --args "$HERE/probe.js" "/tmp/$2.log" "$GW"
  sleep 9; screencapture -x "$O/$2-prompt.png"; echo "prompt on screen: $(allow)"
  sleep 24; screencapture -x "$O/$2-after.png"
  cat /tmp/$2.log | cut -d' ' -f2- ; cp /tmp/$2.log "$O/"; state "$2"; }
STABLE=SikhiToTheMax; EXP="SikhiToTheMax Experimental"
state before
case $CASE in exp-only) ;; *) get SikhiToTheMax-9.3.3-mac-arm64.zip "wpVDUbMdSqIfFnWTmrMHTY9zp1hw1jfVL6ktsDjEaFKuXK8iFjG7fczKqn6JPwhANA7E5PMta8ixGB3xBdiyDg=="; probe "$STABLE" stable;; esac
case $CASE in stable-only) exit 0;; esac
get SikhiToTheMax-9.3.3-experimental.26-mac-arm64.zip "eFyL8XK2M0Bt5GYinYvFYy8+CHTdpeCdum+qA5R4oXyHl1Ex2UjPCbKMjr4n32ZD8KWR5CW6qaS9vHbCnCWCig=="
sudo chown -R "$(whoami)" "/Applications/$EXP.app"
A="/Applications/$EXP.app"
[ "$CASE" = upgrade-to-fixed ] && probe "$EXP" expold
OLD=$A; mkdir -p /tmp/new; ditto "$OLD" "/tmp/new/$EXP.app"; A="/tmp/new/$EXP.app"
codesign -d --entitlements :- "$A" > /tmp/ent.plist 2>/dev/null
case $CASE in stable-then-exp-fixed|upgrade-to-fixed|next-new-id|next-same-id)
  node -e "require('$HERE/after-pack-mac-uuid.js').default({electronPlatformName:'darwin',arch:3,appOutDir:'/tmp/new',packager:{appInfo:{productFilename:'$EXP',id:'org.khalisfoundation.sttm.experimental',version:'9.3.3-experimental.26'}}})"
  plutil -insert NSLocalNetworkUsageDescription -string "STTM uses the local network to find and cast to Chromecasts, and so a phone on the same Wi-Fi can be the microphone for Voice Autopilot" "$A/Contents/Info.plist"
  plutil -insert NSBonjourServices -json '["_googlecast._tcp"]' "$A/Contents/Info.plist";;
esac
case $CASE in stable-then-exp-resigned|stable-then-exp-fixed|upgrade-to-fixed|next-new-id|next-same-id) codesign -f -s - --options runtime --entitlements /tmp/ent.plist "$A";; esac
sudo rm -rf "$OLD"; mv "$A" "$OLD"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$OLD"
ids() { echo "ids macOS holds:"; sudo plutil -convert json -o - /Library/Preferences/com.apple.networkextension.uuidcache.plist >/dev/null 2>&1; sudo python3 - <<'P'
import plistlib,uuid
p=plistlib.load(open('/Library/Preferences/com.apple.networkextension.uuidcache.plist','rb'))
for k,v in p.get('uuid-mappings',{}).items():
    if 'sttm' in k: print('  ',k,[str(uuid.UUID(bytes=x)) if isinstance(x,bytes) else x for x in (v if isinstance(v,list) else [v])])
P
}
probe "$EXP" exp; ids
probe "$EXP" exp-reopened; ids
case $CASE in next-*) # a later update of an app that is already fixed and allowed
  mkdir -p /tmp/next; A="/tmp/next/$EXP.app"; ditto "$OLD" "$A"
  plutil -replace CFBundleShortVersionString -string 9.3.3-experimental.27 "$A/Contents/Info.plist"
  plutil -replace CFBundleVersion -string 9.3.3-experimental.27 "$A/Contents/Info.plist"
  [ "$CASE" = next-new-id ] && node -e "require('$HERE/after-pack-mac-uuid.js').default({electronPlatformName:'darwin',arch:3,appOutDir:'/tmp/next',packager:{appInfo:{productFilename:'$EXP',id:'org.khalisfoundation.sttm.experimental',version:'9.3.3-experimental.27'}}})"
  codesign -f -s - --options runtime --entitlements /tmp/ent.plist "$A"
  sudo rm -rf "$OLD"; mv "$A" "$OLD"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$OLD"
  probe "$EXP" next; ids
  probe "$EXP" next-reopened; ids
  exit 0;; esac
sudo killall nehelper nesessionmanager cfprefsd; sleep 5
probe "$EXP" exp-after-service-restart; ids
# further ways to clear an old id, each tried only if searches are still blocked
blocked() { ! tail -1 "/tmp/$1.log" | grep -q sent; }
if blocked exp-after-service-restart; then
  ditto "$OLD" "/tmp/keep/$EXP.app"; sudo rm -rf "$OLD"; sleep 5; ditto "/tmp/keep/$EXP.app" "$OLD"
  probe "$EXP" exp-reinstalled; ids
  if blocked exp-reinstalled; then
    sudo mv /Library/Preferences/com.apple.networkextension.uuidcache.plist /tmp/; sudo killall cfprefsd nehelper nesessionmanager; sleep 5
    probe "$EXP" exp-after-cache-reset; ids
  fi
fi
sudo ls -la /Library/Preferences | grep networkextension

#!/usr/bin/env python3
"""Bans Roblox players from the Minecraft server (Lanterndrift bridge). Works at once, also on someone who is playing.

  bridge-ban.py NAME          ban a Roblox username (or a user id)
  bridge-ban.py unban NAME    let them back in
  bridge-ban.py list          show the bans
"""
import json, os, sys, time, urllib.request

FILE = os.environ.get("BANS_FILE", os.path.expanduser("~/lanterndrift-bridge/banned.json"))
bans = json.load(open(FILE)) if os.path.exists(FILE) else {}


def find(who):
    who = who.lstrip("@+")
    if who.isdigit():
        return who, who
    r = urllib.request.Request("https://users.roblox.com/v1/usernames/users", headers={"Content-Type": "application/json"},
                               data=json.dumps({"usernames": [who], "excludeBannedUsers": False}).encode())
    found = json.load(urllib.request.urlopen(r, timeout=15))["data"]
    if not found:
        sys.exit(f"There is no Roblox user called {who}. Use the Roblox name, without the + in front.")
    return str(found[0]["id"]), found[0]["name"]


args = sys.argv[1:]
if args == ["list"]:
    for i, b in bans.items():
        print(b["name"], i, "since", b["since"])
    sys.exit(None if bans else "Nobody is banned.")
if len(args) == 2 and args[0] == "unban":
    i = next((i for i, b in bans.items() if b["name"].lower() == args[1].lstrip("@+").lower()), None) or find(args[1])[0]
    if not bans.pop(i, None):
        sys.exit(f"{args[1]} is not banned.")
    text = f"{args[1]} can join again."
elif len(args) == 1 and args[0] not in ("unban", "-h", "--help"):
    i, name = find(args[0])
    bans[i] = {"name": name, "since": time.strftime("%Y-%m-%d")}
    text = f"Banned {name} (Roblox id {i})."
else:
    sys.exit(__doc__)
with open(FILE + ".new", "w") as f:
    json.dump(bans, f, indent=2)
os.replace(FILE + ".new", FILE)
print(text)

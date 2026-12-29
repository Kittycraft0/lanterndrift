# Lanterndrift bridge: setup guide for an AI assistant

Your user runs a Minecraft Java server on this machine (Qubes OS). They also have a Roblox game,
Lanterndrift, on a different PC. Roblox can only make web requests, so this small Node.js program
sits next to the Minecraft server and translates. It logs each Roblox player in as a normal
Minecraft player named `rb_<name>`. It is not a plugin and changes no Minecraft files.

    Roblox game --https--> tunnel --> bridge (127.0.0.1:8787) --> Minecraft server (25565)

**When you finish, give your user two things: the public `https://` address and the bridge key.**

Read the source before running it; it is about 900 lines in `src/`.

## Ask your user before you

- restart the Minecraft server, install plugins, or edit `server.properties`
- open the tunnel, since it makes the bridge reachable from the internet
- change a Qubes template, another qube, or firewall rules

## 1. Look at the Minecraft server first

Find its folder and read (don't change) `server.properties`, the version, and `plugins/`.

- `server-port`: goes in `port` below.
- `online-mode=false`: use `"auth": "offline"`. `online-mode=true`: see "Online mode".
- `white-list=true`: each `rb_<name>` must be whitelisted.
- Version 1.8.8 to 26.1 works directly. Newer than 26.1 needs both the **ViaVersion** and
  **ViaBackwards** plugins.

Run the bridge in the **same qube** as the Minecraft server. Then no Qubes networking needs to
change: the tunnel is an outgoing connection.

## 2. Install

In a Qubes app qube only `/home`, `/usr/local` and `/rw` survive a restart, so keep everything
in the home folder. Node.js 22 or newer is needed. If `node -v` is missing or older, unpack the
official Linux build from https://nodejs.org/dist/ into `~/node`, check it against the
`SHASUMS256.txt` published beside it, and add `~/node/bin` to `PATH`.

From the folder holding this file:

    npm ci
    npm test

Both tests should pass. They use a pretend Minecraft server on port 39517, not the real one.

## 3. Configure

Run `node src/index.js` once and stop it with Ctrl+C. That creates `config.json` with a random
`key`. Then edit it:

| Setting | Value |
|---|---|
| `host`, `port` | `127.0.0.1` and the port from step 1 |
| `version` | leave `""` to detect it |
| `auth` | `offline` or `microsoft` |
| `allowedUserIds` | Roblox user ids allowed to join, e.g. `[12345]`. Ask your user. Empty means anyone in their game |
| `viewDistance` | `4` is a good start (2 to 8) |
| `listenHost` | leave `127.0.0.1` |

Then `chmod 600 config.json`. Don't post the key anywhere except in your reply to your user.

## 4. Run it and open the tunnel

Start the bridge and check it:

    node src/index.js
    curl http://127.0.0.1:8787/        # {"ok":true,"name":"Lanterndrift bridge"}

Install `cloudflared` from https://github.com/cloudflare/cloudflared/releases into `~/bin`, then:

    cloudflared tunnel --url http://127.0.0.1:8787

It prints an address like `https://some-words.trycloudflare.com`. That address **changes each
time cloudflared restarts**. If your user has a domain on Cloudflare, a named tunnel gives a
permanent address; offer that.

Only tunnel port 8787. Never tunnel the Minecraft port or the server's console (RCON).

Check from outside, with the real address and key:

    curl https://ADDRESS/                       # ok:true
    curl -X POST https://ADDRESS/sync -d '{}'   # 401, wrong bridge key: this is correct
    curl -X POST https://ADDRESS/sync -H "x-bridge-key: KEY" -d '{}'   # 400, bad request: the key works

## 5. Keep it running

`tmux` is enough for a first try. To start with the qube, add lines like these to
`/rw/config/rc.local` (it runs as root at boot), using the real user, paths and `node` location:

    su - user -c 'cd ~/lanterndrift-bridge && nohup ~/node/bin/node src/index.js >> bridge.log 2>&1 &'
    su - user -c 'nohup ~/bin/cloudflared tunnel --url http://127.0.0.1:8787 >> ~/tunnel.log 2>&1 &'

The current address is then the last `trycloudflare.com` line in `~/tunnel.log`. Units added under
`/etc/systemd` in an app qube disappear on restart.

## 6. Report back

Tell your user, in this form:

    Address: https://...
    Key: ...

They enter both in `connect-game.bat` on their PC. Also tell them what you changed, whether the
address is permanent, and how to stop the bridge.

## Online mode

With `online-mode=true` every Roblox player needs their own paid Minecraft account. Set
`"auth": "microsoft"` and map Roblox user ids to account emails in `accounts`, for example
`{"12345": "name@example.com"}`. On first join the bridge prints a Microsoft sign-in code for that
person to enter themselves. Don't switch a server to `online-mode=false` to avoid this: it lets
anyone join under any name, including an operator's.

## If something goes wrong

| Message | Cause |
|---|---|
| Nothing is answering at ... | Minecraft server is stopped, or `host`/`port` is wrong |
| You are not whitelisted | Whitelist the `rb_` name |
| Kicked for an outdated client or version | ViaVersion and ViaBackwards are missing |
| The bridge key doesn't match (in the game) | The key in the game is not the one in `config.json` |
| Port 8787 is already in use | It is already running, or change `listenPort` and the tunnel |

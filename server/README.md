# The Minecraft server's own parts

Made for a Purpur 26.3 server behind a Velocity proxy. Every plugin is a few Java files without a build system.

| Plugin | What it does |
|---|---|
| `arcade` | Minigames: Duel, Sumo, Spleef, TNT Run, SkyWars, BedWars and Block Hunt. Every match gets a newly made map, and players return to where they were with their own items. Also the skill trials: timed courses for people and bots, see [`trials`](../trials/HELPER.md) |
| `deathchest` | Puts a dead player's items into a chest, and also items that would burn, despawn or fall into the void |
| `funkit` | Ride players and creatures, turn into blocks, see your own disguise |
| `moveguard` | Keeps bots with imperfect movement packets from being kicked |
| `noreports` | Drops the chat signing keys, so chat cannot be reported to Mojang |
| `offlineprefix` | Velocity plugin. Checks real accounts with Mojang, and marks other names: `.` for players without an account, `+` for Roblox |
| `servertools` | Help, ranks, `/world`, `/deaths`, `/vanish`, areas without bots, scores for the web map |
| `wild` | `/wild` and `/spawn`, which leave your items in a chest where you stood |

| Tool | What it does |
|---|---|
| `mc` | Runs a console command and shows the answer |
| `backup.sh` | Backups with restic while the server runs |
| `bridge-ban.py` | Bans a Roblox player from the bridge |
| `mcping.py`, `bedping.py` | Ask a Java or Bedrock server for its status |

## Building a plugin

```
javac -cp "<server jar>:<jars of the plugins it needs>" -d out src/*.java
cp plugin.yml out/ && (cd out && jar cf ../name.jar *)
```

`plugin.yml` names the plugins each one needs. The server jar is the one under `versions/`, not the starter.
Paths such as `~/mcserver` are the ones on our machine; change them for yours.

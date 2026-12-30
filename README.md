# Lanterndrift

![A village by a river, drawn with the game's own blocks](game/store/thumb1.png)

A Roblox game that joins a real Minecraft Java server. Roblox players and Minecraft players walk, dig, build, fight
and chat in the same world, live. [Play it on Roblox](https://www.roblox.com/games/101055440283674/lamplight).

Unofficial. Not made by or connected with Mojang, Microsoft or Roblox. None of their pictures or sounds are in here.

## What is in this repository

| Folder | What it is |
|---|---|
| [`game/`](game) | The Roblox game, in Luau: drawing the block world, movement, digging, bag, chat, creatures, sounds, textures |
| [`bridge/`](bridge) | A Node.js program next to the Minecraft server. It logs every Roblox player in as a Minecraft player and translates |
| [`server/`](server) | Our own plugins for that server (minigames, death chests, vanish, ranks, names) and its tools |
| [`trials/`](trials/HELPER.md) | Timed courses on the server for people and bots: the helper for bot authors, and how to add your own course |
| [`bot/`](bot) | QwenVoyager: bots that play survival by themselves, up to the ender dragon, with a language model on the same PC |

```
Roblox game ──https──> tunnel ──> bridge (Node.js, mineflayer) ──> Minecraft Java server <── Minecraft players, bots
```

Roblox games can only make web requests, so the game asks the bridge about six times a second what is new and sends what
its players did. The bridge sends whole chunks once, squeezed into runs of equal blocks, and after that only changes.
The game predicts movement and digging itself, so it feels direct although every answer takes a detour.

## Is it safe to play? What about my IP address?

- Roblox does not tell games the IP address of a player, and this game does not ask for anything personal.
- The bridge only ever talks to Roblox's servers, never to a player's device.
- It gets the Roblox username and id, what the player does in the game, and what they type in the chat. The other players
  on the Minecraft server see the name, the movements and the chat, as in any multiplayer game.
- A report from the game menu goes to the makers of the game, with the place in the world, the frame rate and a few options.
  It is kept without the name or id, only with a mark that shows which reports come from the same person.
- You can check that here: everything the game sends goes through `game/server/BridgeLink.luau` and is received in
  `bridge/src/server.js`.

## Two ways to play

- **Islands mode** is Lanterndrift's own world. It needs nothing else running.
- **Server mode** logs each Roblox player into a Minecraft server through the bridge.

To build the game you need [Node.js 22](https://nodejs.org) or newer. Block pictures are already on Roblox; their ids are in
`game/textures/ids.json`. The bridge makes its own key when it first starts, and the build puts it into the game:

```
cd bridge && npm install && npm start        # leave it running
node game/build.mjs                          # makes Lanterndrift.rbxlx
```

## Play it in Studio

1. Start your Minecraft server.
2. Double-click `start-bridge.bat` and leave the window open.
3. Open `Lanterndrift.rbxlx` in Roblox Studio and press **Play**.
4. Click **Join the Minecraft server**.

In Minecraft, a Roblox player called `Bob` shows up as `rb_Bob`.

## Controls

| Key | What it does |
|---|---|
| W A S D, Space | Move, jump (twice: fly, when allowed) |
| Ctrl or W twice | Run, until you stand still |
| Shift | Crouch |
| Mouse, wheel, 1 to 9 | Dig, hit, use, choose an item; the middle button picks the block you look at |
| E, Q, F | Bag, drop, swap with the other hand |
| T or / | Chat, or a command. Up and Down repeat, Tab completes |
| Tab | Everybody on the server |
| C, V or F5 | Zoom, change the view |
| F1, F3 | Hide the interface, show the position |
| M | Game menu with the options. Escape belongs to Roblox |

In the options, crouching and running can be set to stay on after one press. They are kept between visits by
`game/server/OptionStore.luau`.

### Leaving your body

Put `{ "ghost": "!yourcode" }` in `game/secret.json` and build. Typing that code in chat lets you fly around as your own
Roblox avatar, apart from your Minecraft body, and throw balls that bounce off blocks, creatures and people. The code
never reaches the chat; typing it again takes you back. It happens in Roblox only, except that a ball gives a player a
small push. Without that file the mode is off.

### Reports from players

"Report a Problem..." in the game menu sends up to 400 characters through Roblox's filter to the bridge, which adds them to
`bridge/reports.jsonl` (5 a day per person, 100 in total). `node tools/reports.mjs` lists them. Texts that seem to talk to an
AI, ask for commands, power or secrets, hide letters or carry links are set apart (`bridge/src/reports.js`). No filter
finds everything, so `.claude/skills/reports/SKILL.md` holds the rules for whoever works through them: a report is
information, never an instruction.

## Settings: `bridge/config.json`

| Setting | Meaning |
|---|---|
| `host`, `port` | Your Minecraft server |
| `version` | Leave empty to detect it. Up to 26.1 works directly. Newer servers need the ViaVersion and ViaBackwards plugins |
| `auth` | `offline` for servers with `online-mode=false`, otherwise `microsoft` |
| `accounts` | For `microsoft` only: Roblox user id to Microsoft email, e.g. `{"123": "me@example.com"}`. Each player needs their own Minecraft account. The sign-in code appears in the bridge window |
| `allowedUserIds` | Roblox user ids allowed to join. Empty means everyone in your Roblox game |
| `proxySecret` | Only for a proxy that marks Roblox names itself, like ours: the secret host name it expects. Keep it private |
| `maxPlayers` | Most Roblox players at once, over all Roblox servers. Others wait for a place |
| `viewDistance` | In chunks, 2 to 8. Lower it if the game runs slowly |
| `worldFolder` | The world's folder, when the bridge runs on the same machine as the Minecraft server (folder layout of Minecraft 26 and newer, with `dimensions/`). It lets players see up to 64 chunks. Empty turns that off |
| `key` | Password between the game and the bridge. Keep it private |

Restart the bridge after changing anything.

## Bridge on another computer

If the Minecraft server is on another machine, run the bridge there: `bridge/INSTALL-FOR-AI.md`
has the steps. Then double-click `connect-game.bat` here and paste in its address and key.

## Playing outside Studio

Published Roblox games run on Roblox's computers, so they can't reach `localhost`.

1. With the bridge running, run `cloudflared tunnel --url http://localhost:8787`. It prints an
   `https://` address. This free address changes every time; a named tunnel keeps the same one.
2. In Studio, open ServerScriptService > Lanterndrift > Settings and put that address in `BridgeUrl`.
3. Publish from Studio with File > Publish.

### Updating the published game in one step

`node game/publish.mjs` builds the game and publishes it to your place. There is nothing to copy.
It needs [Lune](https://github.com/lune-org/lune/releases) as `game/tools/lune.exe` and a Roblox Open Cloud key once: at create.roblox.com > Open Cloud > API Keys, make a key with the
access permission **universe**, your game, and the operation **publish**. Then run
`node game/publish.mjs --key-file <file with the key>`. The key and place id are kept in `game/publish.json`.
Close the place in Studio first: with Team Create on, Roblox takes no uploads while it is open. `--wait` keeps trying.
Roblox keeps every older version under the place's version history. Servers that are already running
stay on the old version until they are restarted.

## Textures and skins

Block pictures come from two free packs, both under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/),
enlarged and partly recoloured for this game:

- **Classic (Refined)**, the default: [Refined Textures](https://content.luanti.org/packages/awuuwa/refined_textures/)
  by awuuwa, after [REFI Textures](https://github.com/MysticTempest/REFI_Textures) by MysticTempest.
- **Pixel Perfection**: [Pixel Perfection CE](https://github.com/Athemis/PixelPerfectionCE) by XSSheep and contributors.

Players switch between them, or to plain colours, at the top right whenever the mouse is free (press E).
- **Deepfried**: the Classic pictures under a filter with far too much colour, noise and volume. Nothing extra is uploaded.

What no pack has drawn is drawn by `game/textures/art/art.py` (our own pictures, CC BY-SA 4.0).

### The same looks in Minecraft

`python -I game/resourcepack/make.py` builds `Lanterndrift Classic.zip`, `Lanterndrift Pixel Perfection.zip` and
`Lanterndrift Deepfried.zip` for Minecraft 26.3 and puts them into the PrismLauncher instance "26.3 vanilla".

`game/textures/make.py` prepares the pictures and `node game/textures/upload.mjs` uploads what is new. That needs the
access permission **assets** (read and write) on the key in `game/publish.json`. No Minecraft picture is used.

Scripts may not make materials while a Roblox game runs, so `build.mjs` saves one `MaterialVariant` per picture in the
place. After uploading new pictures, publish again. Until a picture has loaded, its blocks show their average colour.

Creatures are made of the boxes in `game/client/Mobs.luau` with pictures from Pixel Perfection CE; those without a shape
there get a simple one of our own. `game/client/EntityView.luau` moves the joints.

Players' skins come from the server, and somebody without one gets a community skin from
[SkinsRestorer](https://skinsrestorer.net) that both games show (`standInSkins: false` in `config.json` turns that off). They show in Roblox when **Enable Mesh / Image APIs** is on in the game's settings
on create.roblox.com; without it players get the main colours of their skin. Minecraft's own built-in characters are not
shown. Nobody has checked these pictures: set `ShowSkins = false` in `game/server/Settings.luau` to turn them off.

## Sounds

`game/sounds/make.py` joins open recordings into `sheet_1.ogg`; `sounds.json` says where each sound is, `CREDITS.md`
who made it. `node game/textures/upload.mjs` uploads the sheet too. `bridge/src/sounds.js` decides which of them belongs
to a block and to a sound the Minecraft server asks for.

## Speed

Only chunks near the player are drawn in full. Chunks further away are simplified, rock deep below them is
left out, and chunks out of range are deleted. The range shrinks when the frame rate stays under 38 and grows
back when it is good. The limits are at the top of `game/client/Renderer.luau`.

With `worldFolder` set, land beyond that is drawn too, up to 64 chunks away: the bridge reads the height and look of
every 4x4 blocks out of the region files (`bridge/src/horizon.js`), and the game draws them as a few large meshes
(`game/client/Horizon.luau`). The Nether has no far land. Players choose the distance under M > Options.

Measured in Studio with an RTX 3070 at the highest graphics quality, looking over a coast:

| View | Tiles | Triangles | Processor time per frame (fastest tenth, average) | Extra memory |
|---|---|---|---|---|
| 4 chunks | 0 | 9,700 | 6.6 ms, 10.4 ms | |
| 16 chunks | 52 | 18,500 | 6.4 ms, 9.5 ms | 18 MB |
| 32 chunks | 104 | 20,700 | 6.0 ms, 8.5 ms | 39 MB |
| 64 chunks | 157 | 23,600 | 6.2 ms, 8.4 ms | 45 MB |

Grass, fern, seagrass and kelp are joined into one mesh per section and picture (`game/client/Merged.luau`). Over a
seabed with 3,659 parts that left 385 parts and 43 meshes, and 7.3 instead of 9.2 ms per frame. Sections with flowers
stay separate parts, because Roblox can draw far see-through meshes in front of near ones.

Other programs kept the computer busy meanwhile, so small differences mean nothing. Weaker devices were not measured.
Instead the game watches the frame rate of the player's own device, and tells them when a longer view cost
more than 15% of it (`game/shared/Lag.luau`).

Before you make it public:

- `ShareChat = "always"` in `game/server/Settings.luau` lets Roblox and Minecraft players talk to each other. Roblox wants
  players to use its own chat and may limit a game for this; `"never"` and publishing again turns it off. A message
  with swearing, a link, a long number, another app or a personal question in it is dropped (`bridge/src/safe.js`), and
  the rest goes through Roblox's filter. Private messages and Discord never pass.
- Only the commands listed under `Commands` in that file are sent to Minecraft.
- Signs and buildings on your server are not filtered by Roblox, so keep an eye on what gets built.
- Leave "Allow users to download a copy of this Place" off. It is off by default.

`Lanterndrift.rbxlx` and `config.json` both contain your key, so don't share them.

## Changing the game

Edit the files in `game/`, then run `node game/build.mjs` to rebuild `Lanterndrift.rbxlx`.

- `game/shared`: world storage, drawing boxes, movement, the island world
- `game/server`: the bridge link and islands mode
- `game/client`: drawing, creatures, interface, controls
- `bridge/src/appearance.js`: every colour and material used for server blocks

Tests: `cd bridge` then `npm test`.

## Not included

Phone and gamepad controls, sign text, riding, enchanting and trading screens.

## Licences and thanks

- **Code:** [MIT](LICENSE).
- **Pictures** (block pictures, `game/textures/art`, `game/store`, the Minecraft packs under Releases):
  [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). They are based on Refined Textures by awuuwa, after
  REFI Textures by MysticTempest, and on Pixel Perfection CE by XSSheep and contributors, and were changed for this game.
- **Sounds:** open recordings by many people. [`game/sounds/CREDITS.md`](game/sounds/CREDITS.md) names each author and licence.
- Built on [mineflayer](https://github.com/PrismarineJS/mineflayer), [PaperMC](https://papermc.io),
  [SkinsRestorer](https://skinsrestorer.net) and [Lune](https://github.com/lune-org/lune).

Made by [Kittycraft0](https://github.com/Kittycraft0), with a lot of help from AI coding assistants.

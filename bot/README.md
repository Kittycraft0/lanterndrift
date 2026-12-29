# QwenVoyager

Bots that play Minecraft survival on their own, day and night: wood, iron, diamonds, the Nether, blaze rods, the
stronghold and the ender dragon, and farms at home meanwhile. Most of it is hand-written planning on top of
[mineflayer](https://github.com/PrismarineJS/mineflayer). A language model on the same PC (Huihui-Qwen4-35B-A3B-abliterated,
through llama.cpp) decides when the plan is stuck or somebody talks to it.

This is a copy of a project that is still changing. World memory and logs are left out, and a few tests need a
Minecraft test server in `testserver/`. Set `MC_HOST` and `MC_PORT` to your server, and ask the
owner of a server before you bring bots there.

- **Start:** double-click `start.bat`. **Stop:** `stop.bat`.
- **Watch:** `logs/minecraft.log` (combined), `logs/QwenVoyager*.log` (per bot), `memory/swarm-status.json`, and `memory/swarm-alerts.json`.
- **Swarm:** `run.js minecraft` runs 4 bots configured in `memory/swarm-config.json` — `QwenVoyager` (speedrunner) and `QwenVoyager2`/`3`/`4` (estate farmers in `worlds/minecraft/farmer.js`).
- **Talk to it:** say "qwen" or "voyager" in game chat. It hears you and picks its next action with that in mind; it does not chat back (bot chat gets kicked).
- **Other jobs:** both share one model, so it slows the game bot: `node run.js workspace "your goal"`.

| File | What it is |
|---|---|
| `start-model.ps1` | runs the model (file is in `C:\AI-models`) |
| `supervisor.js` | restarts the model or the bot if either stops |
| `agent/core.js` | the general agent: no Minecraft in it |
| `agent/brain.js` | talks to the model; refuses any other model |
| `worlds/workspace.js` | example of a non-Minecraft job |
| `worlds/minecraft/body.js` | connection, movement, fighting, eating |
| `worlds/minecraft/skills.js` | mining, crafting, portals, Nether, dragon |
| `worlds/minecraft/farmer.js` | spawn estate farmer: well, water relocation, farms, lighting, fortification |
| `worlds/minecraft/index.js` | what the model sees, and its tools |
| `memory/` | notes, learned skills, known places |

To teach it a new job, copy `worlds/workspace.js` and change its tools.

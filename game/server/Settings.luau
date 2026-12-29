-- Server-only settings. Players can never read this file.
return {
	-- Shows the skins Minecraft players wear. They are pictures made by players that nobody has checked.
	ShowSkins = true,

	-- Where the bridge is. localhost works when you press Play in Studio.
	-- For the published game, put your public https:// address here.
	BridgeUrl = "http://localhost:8787",

	-- The "key" from bridge/config.json. For a published game you can instead add a secret
	-- named BridgeKey in the Creator Dashboard and leave this as it is.
	BridgeKey = "__BRIDGE_KEY__",

	-- Roblox allows 500 web requests a minute; 0.16 uses about 375.
	SyncSeconds = 0.16,

	-- Who may talk between Roblox and Minecraft: "always", "never", or "studio" (only while testing in Studio).
	-- Roblox wants players to use its own chat, and may limit a game that carries other conversations.
	-- The owner decided for "always" on 28 December 2026. If Roblox complains, set "never" and publish: then
	-- only game messages, the commands and the ready-made phrases below pass.
	-- Everything said goes through bridge/src/safe.js and Roblox's filter, and only reaches players whom
	-- Roblox lets chat.
	ShareChat = "always",
	Phrases = { "hi", "hello", "bye", "yes", "no", "thanks", "sorry", "gg", "good game", "nice", "help", "wait", "ready", "follow me" },
	Commands = { "game", "duel", "leave", "shop", "world", "help", "deaths", "score", "wild", "spawn", "playerstats", "list", "crawl", "skin" },
	-- Typed in the chat, this lets a player fly around as their avatar and throw balls (GhostMode). It has to
	-- start with "!", because such lines never reach the chat. build.mjs takes it from game/secret.json; without
	-- that file nobody can do it.
	GhostCode = "__GHOST_CODE__",
	-- These leave the player's items in a chest where they stand, so they have to be typed twice.
	Confirm = { "spawn", "wild" },
}

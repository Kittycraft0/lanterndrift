--!strict
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local StarterGui = game:GetService("StarterGui")
local UserInputService = game:GetService("UserInputService")
local Workspace = game:GetService("Workspace")

local Physics = require(ReplicatedStorage.Shared.Physics)
local VoxelWorld = require(ReplicatedStorage.Shared.VoxelWorld)
local Textures = require(ReplicatedStorage.Shared.Textures)
local Lag = require(ReplicatedStorage.Shared.Lag)
local Renderer = require(script.Parent.Renderer)
local Horizon = require(script.Parent.Horizon)
local EntityView = require(script.Parent.EntityView)
local Hud = require(script.Parent.Hud)
local Hand = require(script.Parent.Hand)
local Sky = require(script.Parent.Sky)
local Effects = require(script.Parent.Effects)
local Sounds = require(script.Parent.Sounds)
local Ambience = require(script.Parent.Ambience)
local Options = require(script.Parent.Options)
local ChatBox = require(script.Parent.ChatBox)
local PlayerList = require(script.Parent.PlayerList)
local Ui = require(script.Parent.Ui)
local Ghost = require(script.Parent.Ghost)

local down = ReplicatedStorage:WaitForChild("Down") :: RemoteEvent
local up = ReplicatedStorage:WaitForChild("Up") :: RemoteEvent
local world = Renderer.world()
local B = Renderer.BLOCK
local SELF = -1 -- creature id for our own body in third person
local TURN = 2 * math.pi

for _, item in { Enum.CoreGuiType.Backpack, Enum.CoreGuiType.Health, Enum.CoreGuiType.EmotesMenu, Enum.CoreGuiType.PlayerList } do
	pcall(function()
		StarterGui:SetCoreGuiEnabled(item, false)
	end)
end

local me = Physics.new(0, 0, 0)
local before = { x = 0, y = 0, z = 0 }
local yaw, pitch = 0, 0
local epoch: number? = nil
local mode = "" -- "server", "island", or "" on the menu
local playing, dead = false, false
local mayFly = false
local view = 0 -- 0 through our eyes, 1 from behind, 2 from the front
local zoomed, showFacts = false, false
local eye = Physics.EYE
local outbox: { any } = {}
local samples: { any } = {}
local lastSample: { number }? = nil
local windowOpen = false

local function say(...: any)
	table.insert(outbox, { ... })
end

local ownSkin: { any }? = nil
local pose = false -- the server says we lie flat (/crawl)
local roofed, under = false, false
local walked, pace = 0, 0
local usingSince: number? = nil

-- Our hand, or what it holds.
local function refreshHand()
	local item = Hud.item()
	local there = type(item) == "table"
	Hand.hold(if there then item[1] else "", if there then item[4] else "ffffff", if ownSkin then ownSkin[1] else nil, if ownSkin then ownSkin[2] else false, Textures.current)
	EntityView.hold(SELF, if there then item[1] else "")
end

local function setSky(time: number, raining: boolean, place: string, speed: number?)
	Renderer.setRoofed(string.find(place, "nether", 1, true) ~= nil)
	Sky.set(time, raining, place, speed)
end

-- Options --------------------------------------------------------------------
local lag = Lag.new(Options.view)
local farTiles, farSince = 0, 0 -- how many tiles of far land there are, and since when
local focused = true
UserInputService.WindowFocusReleased:Connect(function()
	focused = false
end)
UserInputService.WindowFocused:Connect(function()
	focused = true
end)
local askView: number? = nil -- when to tell the bridge how far we want to see
Options.onChange = function(name: string)
	if name == "pack" then
		local known = false
		for _, pack in Textures.packs do
			known = known or pack.id == Options.pack
		end
		if known and Options.pack ~= Textures.current then
			Renderer.setPack(Options.pack)
			Horizon.repaint()
			Sky.fry(Options.pack == "fried")
			Sounds.fry(Options.pack == "fried")
			Hud.repaint()
			refreshHand()
		end
	elseif name == "view" then
		Renderer.setFarthest(math.min(Options.view, 4))
		askView = os.clock() + 0.5
	elseif name == "bright" then
		Sky.setBright(Options.bright)
	elseif name == "volume" then
		Sounds.volume = Options.volume
	end
end
Options.save = function(all)
	up:FireServer("options", all)
end
Ui.onClick = function()
	Sounds.play("ui.click", 0.4)
end

-- What a kind of block sounds like.
local function soundOf(id: number): string
	local kind = world.kinds[id]
	return kind and kind.s or "stone"
end
local function middle(x: number, y: number, z: number): Vector3
	return Renderer.toStuds(x + 0.5, y + 0.5, z + 0.5)
end

-- Selection outline ----------------------------------------------------------
local target = Instance.new("Part")
target.Anchored = true
target.CanCollide = false
target.CanQuery = false
target.CanTouch = false
target.CastShadow = false
target.Transparency = 1
target.Parent = Workspace
local outline = Instance.new("SelectionBox")
outline.LineThickness = 0.012
outline.Color3 = Color3.fromHex("101010")
outline.Transparency = 0.35
outline.Adornee = target
outline.Visible = false
outline.Parent = target

-- Messages from the server ---------------------------------------------------
type Dig = { x: number, y: number, z: number, kind: number, key: string, started: number, seconds: number? }
local digging: Dig? = nil

local function stopDigging()
	if digging then
		say("undig", digging.x, digging.y, digging.z)
		digging = nil
	end
	Effects.crack(target, nil)
end

local function resetPlace()
	Hud.titleClear()
	Renderer.clear()
	Horizon.clear()
	Ghost.clear()
	EntityView.clear()
	Effects.clear()
end

local on: { [string]: (...any) -> () } = {}

on.kinds = Renderer.setKinds
on.col = Renderer.addColumn
on.unl = Renderer.dropColumn
-- What we clicked a moment ago. The server leaves the sound of our own building and door opening to us.
local clicked: { x: number, y: number, z: number, nx: number, ny: number, nz: number, kind: number, at: number }? = nil
local ajar: { [string]: boolean } = {}
local FACES = { [0] = { 0, -1, 0 }, { 0, 1, 0 }, { 0, 0, -1 }, { 0, 0, 1 }, { -1, 0, 0 }, { 1, 0, 0 } }
local function hearClick(x: number, y: number, z: number, id: number)
	local c = clicked
	if not c or os.clock() - c.at > 0.8 then
		return
	end
	if id ~= 0 and (x == c.nx and y == c.ny and z == c.nz or x == c.x and y == c.y and z == c.z) then
		clicked = nil
		local label = string.lower(world.kinds[id] and world.kinds[id].n or "")
		for _, word in { "trapdoor", "door", "gate", "lever", "button" } do
			if id ~= c.kind and x == c.x and y == c.y and z == c.z and string.find(label, word, 1, true) then
				local key = `{x},{y},{z}`
				ajar[key] = not ajar[key] or nil
				Sounds.play(if word == "lever" or word == "button" then word else `{word}.{if ajar[key] then "open" else "close"}`, 0.8, 1, middle(x, y, z))
				return
			end
		end
		if world:get(x, y, z) ~= id then
			Sounds.play("place." .. soundOf(id), 0.8, 0.9, middle(x, y, z))
		end
	end
end
function on.blk(flat: { number })
	for i = 1, #flat, 4 do
		hearClick(flat[i], flat[i + 1], flat[i + 2], flat[i + 3])
	end
	Renderer.setBlocks(flat)
end
function on.snd(name: string, x: number, y: number, z: number, volume: number, pitch: number)
	Sounds.play(name, volume, pitch, Renderer.toStuds(x, y, z))
end
-- Somebody else broke a block.
function on.brk(x: number, y: number, z: number)
	local id = world:get(x, y, z)
	if id and id ~= 0 and world.kinds[id] then
		local kind = world.kinds[id]
		Sounds.play("break." .. soundOf(id), 0.9, 0.9, middle(x, y, z))
		Effects.crumble(middle(x, y, z), (Textures.sides(kind.x)), Color3.fromHex(kind.c or "888888"), 20)
	end
end
function on.crk(who: number, x: number, y: number, z: number, stage: number)
	local id = world:get(x, y, z)
	if stage < 0 or not id or id == 0 then
		Effects.crackFor(who, -1)
		return
	end
	local low, high = Vector3.one * 9, Vector3.zero
	for _, b in world:shapeBoxes(id) do
		low = low:Min(Vector3.new(b[1], b[2], b[3]))
		high = high:Max(Vector3.new(b[4], b[5], b[6]))
	end
	Effects.crackFor(who, stage, Renderer.toStuds(x, y, z) + (low + high) / 2 * B, (high - low) * B + Vector3.one * 0.03)
end
on.clr = function()
	resetPlace()
	askView = 0
end
on.far = Horizon.add
on.farx = Horizon.drop
on.name = EntityView.rename
on.skin = EntityView.skin
on.act = EntityView.act
on.hold = EntityView.hold
on.who = PlayerList.set
on.face = PlayerList.face
on.pose = function(flat: boolean)
	pose = flat
end
on.myskin = function(hash: string, slim: boolean)
	ownSkin = { hash, slim }
	refreshHand()
end
on.wear = function(...)
	local ok, problem = pcall(EntityView.wear, ...)
	if not ok then
		warn("A skin could not be put on: " .. tostring(problem))
	end
end
on.hp = Hud.setHealth
on.xp = Hud.setLevel
on.time = setSky
on.bar9 = function(items: { any })
	Hud.setBar(items)
	refreshHand()
end
on.bar = Hud.toast
on.title = Hud.title
on.titlet = Hud.titleTimes
on.titlex = Hud.titleClear
on.side = Hud.sidebar
on.boss = Hud.bosses

local lastPick = 0
function on.sel(index: number)
	if os.clock() - lastPick > 1 then -- our own choice is newer than the server's news
		Hud.select(index)
		refreshHand()
	end
end

-- The bridge went quiet for a moment, and came back.
function on.wait(words: string)
	Hud.screen("wait", words)
end
function on.waitx()
	Hud.screen(if playing then "play" else "wait", if playing then nil else "Joining...")
end

function on.status(state: string, words: string)
	playing = state == "playing"
	if playing then
		Hud.screen("play")
	else
		epoch = nil
		Hud.screen("wait", words, state == "error")
	end
end

function on.tp(newEpoch: number, x: number, y: number, z: number, newYaw: number, newPitch: number)
	local first = epoch == nil
	epoch = newEpoch
	me.x, me.y, me.z = x, y, z
	me.vx, me.vy, me.vz = 0, 0, 0
	me.ground = false
	before.x, before.y, before.z = x, y, z
	-- Small corrections should not jerk the view around.
	local turned = math.abs((newYaw - yaw + math.pi) % TURN - math.pi)
	if first or turned > 0.35 or math.abs(newPitch - pitch) > 0.35 then
		yaw, pitch = newYaw, newPitch
	end
	table.clear(samples)
	lastSample = nil
	if Renderer.recentre(x, z) then
		Horizon.moved()
		Ghost.clear() -- the balls would be somewhere else now
	end
	dead = false
	Hud.fallen(false)
end

function on.vel(x: number, y: number, z: number)
	me.vx, me.vy, me.vz = x, y, z
	me.ground = false
end

function on.ent(id: number, kind: string, label: string, w: number, h: number, hex: string, x: number, y: number, z: number, turn: number, tilt: number, name: string?)
	EntityView.add(id, kind, label, w, h, hex, x, y, z, turn, tilt, name)
end

function on.entm(flat: { number })
	for i = 1, #flat, 6 do
		EntityView.move(flat[i], flat[i + 1], flat[i + 2], flat[i + 3], flat[i + 4], flat[i + 5])
	end
end

function on.entx(ids: { number })
	for _, id in ids do
		EntityView.remove(id)
	end
end

function on.mode(name: string, fly: boolean)
	mayFly = fly
	if not fly then
		me.flying = false
	end
	Hud.setMeters(name == "survival" or name == "adventure")
end

function on.win(open: boolean, kind: string, start: number, slots: { any }, cursor: any)
	if open and not windowOpen then
		Hud.showWindow(true)
		stopDigging()
	end
	windowOpen = open
	Hud.window(kind, start, slots, cursor)
end

function on.winx()
	windowOpen = false
	Hud.showWindow(false)
end

local digTimes: { [string]: number } = {} -- how long each kind of block took with each tool
function on.digt(x: number, y: number, z: number, ms: number)
	local d = digging
	if d and d.x == x and d.y == y and d.z == z then
		-- The time counts from the click; it takes as long to get here as the answer took to come back.
		d.seconds = if ms < 0 then math.huge else ms / 1000
		digTimes[d.key] = d.seconds
	end
end

function on.hurt(id: number)
	if id == 0 then
		Hud.hurt()
		Sounds.play("player.hurt", 0.9)
	else
		EntityView.hurt(id)
	end
end

function on.dead()
	dead = true
	stopDigging()
	Hud.showWindow(false)
	Hud.fallen(true)
end

on.chat = ChatBox.note

down.OnClientEvent:Connect(function(events: { any })
	if events[1] and events[1][1] == "options" then
		Options.load(events[1][2])
		return
	elseif mode == "" then
		return
	end
	for _, event in events do
		local handler = on[event[1]]
		if handler then
			handler(table.unpack(event, 2))
		end
	end
end)

-- The server decides what of this may reach Minecraft.
ChatBox.onSay = function(words: string)
	if mode == "server" and playing then
		say("say", words)
	end
end

ChatBox.onSecret = function(words: string)
	if playing then
		Ghost.try(words)
	end
end

-- Menu -----------------------------------------------------------------------
local function toMenu()
	Ghost.leave(true)
	mode = ""
	playing, dead = false, false
	epoch = nil
	up:FireServer("play", "none")
	resetPlace()
	table.clear(outbox)
	Hud.screen("menu")
end

Hud.onPlay = function(which: string)
	mode = which
	table.clear(outbox)
	Hud.screen("wait", if which == "server" then "Reaching the bridge..." else "Lighting the lanterns...")
	up:FireServer("play", which)
end
Hud.onMenu = toMenu
local smoothStep = 1 / 60 -- how long a picture takes lately
Hud.onReport = function(kind: string, words: string): (boolean, string)
	local remote = ReplicatedStorage:WaitForChild("Report", 5) :: RemoteFunction?
	if not remote then
		return false, "Reports do not work right now."
	end
	return remote:InvokeServer(kind, words, { x = me.x, y = me.y, z = me.z, fps = 1 / smoothStep, mode = if mode == "" then "menu" else mode, pack = Options.pack, far = Options.view })
end
Hud.onRetry = function()
	Hud.screen("wait", "Trying again...")
	say("retry")
end
Hud.onRespawn = function()
	say("respawn")
end
Hud.onHotbar = function(index: number)
	lastPick = os.clock()
	Hud.select(index)
	say("slot", index)
	usingSince = nil
	refreshHand()
end
Hud.onSlot = function(slot: number, which: number, shift: boolean)
	say("click", slot, which, shift)
end

-- Actions --------------------------------------------------------------------
local held: { [string]: boolean } = {}
local running, alwaysRun, crouched = false, false, false -- the last two are for keys that toggle
local usingItem = false

local function itemUse(): any -- "eat", "hold" or nothing
	local item = Hud.item()
	return if type(item) == "table" then item[6] else nil
end
local nextUse, nextDig, nextHit, nextMunch = 0, 0, 0, 0

local function aim(): (VoxelWorld.Hit?, number?)
	local level = math.cos(pitch)
	local x, y, z = me.x, me.y + eye, me.z
	local dx, dy, dz = -math.sin(yaw) * level, math.sin(pitch), -math.cos(yaw) * level
	local hit = world:raycast(x, y, z, dx, dy, dz, 4.5)
	local creature = EntityView.raycast(x, y, z, dx, dy, dz, if hit then math.min(3, hit.distance) else 3)
	if creature then
		return nil, creature
	end
	return hit, nil
end

local function use()
	-- Eating and drawing a bow go on for as long as the button is down; clicking again would start over.
	local how = itemUse()
	local lasting = how == "eat" or how == "hold"
	nextUse = os.clock() + (if lasting then 1.75 else 0.22)
	local hit, creature = aim()
	usingSince = if lasting and not creature then os.clock() else nil
	if not lasting then
		Hand.swing()
		EntityView.act(SELF, "swing")
	end
	if creature then
		say("usee", creature)
	elseif hit then
		local face = FACES[hit.face]
		clicked = { x = hit.x, y = hit.y, z = hit.z, nx = hit.x + face[1], ny = hit.y + face[2], nz = hit.z + face[3], kind = hit.kind, at = os.clock() }
		say("use", hit.x, hit.y, hit.z, hit.face, math.clamp(hit.cx, 0, 1), math.clamp(hit.cy, 0, 1), math.clamp(hit.cz, 0, 1))
		usingItem = true
	else
		say("useitem")
		usingItem = true
	end
end

local function strike()
	local hit, creature = aim()
	Hand.swing()
	EntityView.act(SELF, "swing")
	if creature then
		say("atk", creature)
		Sounds.play("player.attack", 0.6)
	elseif not hit then
		say("swing")
	end
end

local function keepDigging(hit: VoxelWorld.Hit?)
	local now = os.clock()
	if not hit then
		stopDigging()
		return
	end
	local d = digging
	local seconds = d and d.seconds
	local same = d ~= nil and d.x == hit.x and d.y == hit.y and d.z == hit.z
	-- Start again if the block is still there well after it should have broken.
	local overdue = d ~= nil and seconds ~= nil and now > d.started + seconds + 1.5
	if not same or overdue then
		if now >= nextDig then
			nextDig = now + 0.12
			local item = Hud.item()
			local key = `{hit.kind}/{if type(item) == "table" then item[1] .. item[2] else ""}/{me.ground}/{under}`
			digging = { x = hit.x, y = hit.y, z = hit.z, kind = hit.kind, key = key, started = now, seconds = digTimes[key] }
			say("dig", hit.x, hit.y, hit.z, hit.face)
		end
	elseif d and seconds then
		if now >= d.started + seconds + 0.03 then
			-- Done, as far as we know. The block goes at once; if the server disagrees it comes back.
			digging = nil
			Effects.crack(target, nil)
			local kind = world.kinds[d.kind]
			Effects.crumble(Renderer.toStuds(d.x + 0.5, d.y + 0.5, d.z + 0.5), Textures.sides(kind.x), Color3.fromHex(kind.c or "888888"), 22)
			Sounds.play("break." .. soundOf(d.kind), 0.9, 0.9, middle(d.x, d.y, d.z))
			Renderer.setBlocks({ d.x, d.y, d.z, 0 })
			nextDig = now + 0.05
			return
		end
		Effects.crack(target, if seconds == math.huge then nil else (now - d.started) / math.max(seconds, 0.05))
	end
	if digging and now > nextHit then
		nextHit = now + 0.26
		Hand.swing()
		EntityView.act(SELF, "swing")
		local kind = world.kinds[hit.kind]
		Sounds.play("dig." .. soundOf(hit.kind), 0.35, 0.6, middle(hit.x, hit.y, hit.z))
		Effects.crumble(Renderer.toStuds(hit.x + hit.cx, hit.y + hit.cy, hit.z + hit.cz), Textures.sides(kind.x), Color3.fromHex(kind.c or "888888"), 3)
	end
end

local function active(): boolean
	return playing and not dead and not Hud.needsMouse() and UserInputService:GetFocusedTextBox() == nil
end

local MOVES = {
	[Enum.KeyCode.W] = "w",
	[Enum.KeyCode.A] = "a",
	[Enum.KeyCode.S] = "s",
	[Enum.KeyCode.D] = "d",
	[Enum.KeyCode.Space] = "jump",
	[Enum.KeyCode.LeftShift] = "sneak",
	[Enum.KeyCode.LeftControl] = "sprint",
}
local DIGITS = {
	Enum.KeyCode.One, Enum.KeyCode.Two, Enum.KeyCode.Three, Enum.KeyCode.Four, Enum.KeyCode.Five,
	Enum.KeyCode.Six, Enum.KeyCode.Seven, Enum.KeyCode.Eight, Enum.KeyCode.Nine,
}
local lastTap: { [string]: number } = {}

UserInputService.InputBegan:Connect(function(input, taken)
	local key = input.KeyCode
	if ChatBox.isOpen() then
		ChatBox.key(key)
		return
	elseif UserInputService:GetFocusedTextBox() then
		return
	end
	if key == Enum.KeyCode.M and playing and not dead then
		Hud.showOptions(false)
		Hud.toggleRest()
		return
	end
	if Hud.windowShown() then
		if key == Enum.KeyCode.E then
			Hud.showWindow(false)
			windowOpen = false
			say("close")
		end
		local slot = Hud.hovered()
		local number = table.find(DIGITS, key)
		if slot and number then
			say("swap", slot, number - 1)
		elseif slot and key == Enum.KeyCode.Q then
			say("toss", slot, UserInputService:IsKeyDown(Enum.KeyCode.LeftControl))
		end
		return
	end
	if taken or not active() then
		return
	end
	if Ghost.on then
		-- Out of our body: the keys fly us, and the mouse throws balls.
		if MOVES[key] then
			held[MOVES[key]] = true
		elseif input.UserInputType == Enum.UserInputType.MouseButton1 then
			Ghost.trigger(true)
			Ghost.fire(false)
		elseif input.UserInputType == Enum.UserInputType.MouseButton2 then
			Ghost.fire(true)
		elseif key == Enum.KeyCode.T then
			ChatBox.open("")
		elseif key == Enum.KeyCode.Slash then
			ChatBox.open("/")
		elseif key == Enum.KeyCode.F1 then
			Hud.toggleBare()
		elseif key == Enum.KeyCode.F3 then
			showFacts = not showFacts
		elseif key == Enum.KeyCode.C then
			zoomed = true
		end
		return
	end
	local name = MOVES[key]
	if name then
		held[name] = true
		local now = os.clock()
		local double = now - (lastTap[name] or 0) < 0.3
		lastTap[name] = now
		if name == "sprint" and Options.sprint == "toggle" then
			alwaysRun = not alwaysRun
			if not alwaysRun then
				running = false
			end
			held.sprint = false
			Hud.toast(if alwaysRun then "Running: on" else "Running: off")
		elseif name == "sneak" and Options.sneak == "toggle" then
			crouched = not crouched
			held.sneak = false
		elseif double and name == "w" then
			running = true
		elseif double and name == "jump" and mayFly then
			me.flying = not me.flying
			say("fly", me.flying)
			lastTap[name] = 0
		end
		return
	end
	local digit = table.find(DIGITS, key)
	if digit then
		Hud.onHotbar(digit - 1)
	elseif key == Enum.KeyCode.E then
		if mode == "island" then
			Hud.toast("On the islands, everything you carry is in the bar below")
		else
			stopDigging()
			Hud.showWindow(true)
		end
	elseif key == Enum.KeyCode.Q then
		say("drop", UserInputService:IsKeyDown(Enum.KeyCode.LeftControl))
	elseif key == Enum.KeyCode.V or key == Enum.KeyCode.F5 then
		view = (view + 1) % 3
	elseif key == Enum.KeyCode.F1 then
		Hud.toggleBare()
	elseif key == Enum.KeyCode.F3 then
		showFacts = not showFacts
	elseif key == Enum.KeyCode.Tab then
		if mode == "island" then
			local list = {}
			for _, player in Players:GetPlayers() do
				table.insert(list, { player.Name, 5, "" })
			end
			PlayerList.set(list)
		end
		PlayerList.show(true)
	elseif key == Enum.KeyCode.C then
		zoomed = true
	elseif key == Enum.KeyCode.Z then
		if mode == "server" then
			say("say", "/crawl")
		else
			pose = not pose
		end
	elseif key == Enum.KeyCode.F then
		say("hands")
	elseif input.UserInputType == Enum.UserInputType.MouseButton3 then
		local hit = (aim())
		local place = if hit then Hud.find(world.kinds[hit.kind].n) else nil
		if place then
			Hud.onHotbar(place)
		end
	elseif key == Enum.KeyCode.T then
		ChatBox.open("")
	elseif key == Enum.KeyCode.Slash then
		ChatBox.open("/")
	elseif input.UserInputType == Enum.UserInputType.MouseButton1 then
		held.dig = true
		strike()
	elseif input.UserInputType == Enum.UserInputType.MouseButton2 then
		held.use = true
		use()
	end
end)

UserInputService.InputEnded:Connect(function(input)
	local name = MOVES[input.KeyCode]
	if name then
		held[name] = false
	elseif input.KeyCode == Enum.KeyCode.Tab then
		PlayerList.show(false)
	elseif input.KeyCode == Enum.KeyCode.C then
		zoomed = false
	elseif input.UserInputType == Enum.UserInputType.MouseButton1 then
		held.dig = false
		Ghost.trigger(false)
		stopDigging()
	elseif input.UserInputType == Enum.UserInputType.MouseButton2 then
		held.use = false
		usingSince = nil
		if usingItem then
			usingItem = false
			say("release")
		end
	end
end)

UserInputService.InputChanged:Connect(function(input, taken)
	if input.UserInputType == Enum.UserInputType.MouseWheel and not taken and active() and not Ghost.on then
		Hud.onHotbar((Hud.selected() - math.sign(input.Position.Z)) % 9)
	end
end)

UserInputService.WindowFocusReleased:Connect(function()
	zoomed = false
	usingSince = nil
	PlayerList.show(false)
	Ghost.trigger(false)
	table.clear(held) -- keys let go while another window is in front are never reported
	stopDigging()
end)

-- Every frame ----------------------------------------------------------------
local clock, sendClock = 0, 0
local lastSprint, lastSneak = false, false
local swum = 0
local nextLook, frameRate = 0, 60

local function tick()
	before.x, before.y, before.z = me.x, me.y, me.z
	local free = active() and not Ghost.on
	local forward = (if free and held.w then 1 else 0) - (if free and held.s then 1 else 0)
	local side = (if free and held.d then 1 else 0) - (if free and held.a then 1 else 0)
	local length = math.max(1, math.sqrt(forward * forward + side * side))
	forward /= length
	side /= length
	local sin, cos = math.sin(yaw), math.cos(yaw)
	-- Once started, a run lasts until we stand still, whether or not the key is still down.
	local going = forward ~= 0 or side ~= 0
	if not going then
		running = false
	elseif forward > 0 and (held.sprint or Options.sprint == "toggle" and alwaysRun) then
		running = true
	end
	local sneak = free and (held.sneak == true or Options.sneak == "toggle" and crouched)
	local sprint = free and running and forward > 0 and (me.flying or not sneak and (me.height >= Physics.HEIGHT or me.inFluid))
	local wasFlying, wasWet, wasGround, fall = me.flying, me.inFluid, me.ground, me.vy
	Physics.step(world, me, {
		mx = -sin * forward + cos * side,
		mz = -cos * forward - sin * side,
		jump = free and held.jump == true,
		sneak = sneak,
		sprint = sprint,
		crawl = pose,
		rise = math.sin(pitch),
	})
	local moved = math.sqrt((me.x - before.x) ^ 2 + (me.z - before.z) ^ 2)
	pace = if me.ground then math.min(moved * 5, 1) else 0
	if me.ground then
		local steps = walked // 1.7
		walked += moved
		if not wasGround and fall < -0.75 then
			Sounds.play(if fall < -1.1 then "player.fall_big" else "player.fall_small", 0.6)
		elseif (walked // 1.7 ~= steps or not wasGround and fall < -0.35) and not sneak then
			-- Snow layers and carpets are heard rather than what they lie on.
			local fx, fy, fz = math.floor(me.x), math.floor(me.y + 0.01), math.floor(me.z)
			local on_ = world:get(fx, fy, fz)
			local floor = if on_ and on_ ~= 0 and world.kinds[on_] and (world.kinds[on_].s == "snow" or world.kinds[on_].s == "wool") then on_ else world:get(fx, math.floor(me.y - 0.2), fz)
			if floor and floor ~= 0 then
				Sounds.play("step." .. soundOf(floor), 0.18)
			end
		end
	end
	if me.inFluid and not wasWet and fall < -0.2 then
		Sounds.play("player.splash", math.clamp(-fall, 0.2, 0.8))
	elseif me.inFluid and moved > 0.03 then
		swum += moved
		if swum > 2.5 then
			swum = 0
			Sounds.play("player.swim", 0.25)
		end
	end
	if wasFlying and not me.flying then
		say("fly", false)
	end
	if sprint ~= lastSprint or sneak ~= lastSneak then
		lastSprint, lastSneak = sprint, sneak
		say("ctl", sprint, sneak)
	end
	local sample = { me.x, me.y, me.z, yaw, pitch, if me.ground then 1 else 0 }
	local changed = lastSample == nil
	if lastSample then
		for i, value in sample do
			changed = changed or lastSample[i] ~= value
		end
	end
	if changed then
		lastSample = sample
		table.insert(samples, sample)
	end
end

local function send()
	if #samples > 0 and epoch then
		-- Position first, so the server knows where we stood when we acted.
		table.insert(outbox, 1, { "mv", epoch, samples })
		samples = {}
	end
	if #outbox > 0 and mode ~= "" then
		up:FireServer(outbox)
		outbox = {}
	end
end

local function ready_(): boolean
	return playing and epoch ~= nil and not dead
end

RunService.RenderStepped:Connect(function(dt)
	smoothStep += (dt - smoothStep) * 0.05
	local around = if Ghost.on then Ghost.state else me
	Renderer.step(0.004, dt, around.x, around.y, around.z)
	Horizon.step(0.002)
	if askView and playing and os.clock() > askView then
		askView = nil
		say("see", Options.view)
	end
	local tiles = Horizon.count()
	if tiles ~= farTiles or Horizon.busy() or askView then
		farTiles, farSince = tiles, os.clock()
	end
	local warning = Lag.step(lag, os.clock(), dt, Options.view, playing and focused and os.clock() - farSince > 4)
	if warning then
		Hud.toast(warning, 8)
	end
	Hud.step(dt)
	Sounds.step(dt)
	local free = active()
	UserInputService.MouseBehavior = if free then Enum.MouseBehavior.LockCenter else Enum.MouseBehavior.Default
	UserInputService.MouseIconEnabled = not free
	if free then
		local move = UserInputService:GetMouseDelta() * (if zoomed then 0.0012 else 0.004) * Options.turn
		if Ghost.on then
			Ghost.yaw = (Ghost.yaw - move.X) % TURN
			Ghost.pitch = math.clamp(Ghost.pitch - move.Y, -1.5, 1.5)
		else
			yaw = (yaw - move.X) % TURN
			pitch = math.clamp(pitch - move.Y, -1.55, 1.55)
		end
	end
	Ghost.step(dt, free, held, me, lastSneak, ready_())
	free = free and not Ghost.on

	-- Wait for the ground before moving, or everyone would fall through it on arrival.
	local ready = playing and epoch ~= nil and world:get(math.floor(me.x), math.floor(me.y), math.floor(me.z)) ~= nil
	if ready and not dead then
		clock = math.min(clock + dt, Physics.STEP * 5)
		while clock >= Physics.STEP do
			clock -= Physics.STEP
			tick()
		end
	end
	sendClock += dt
	if sendClock >= 0.1 then
		sendClock = 0
		send()
	end

	EntityView.step(dt)
	Sky.setFar(if Horizon.count() > 0 then Options.view else Renderer.radius())
	Sky.step(dt, under and playing, roofed and playing)
	frameRate += (1 / math.max(dt, 0.001) - frameRate) * 0.05
	if not playing then
		Ambience.silence()
		outline.Visible = false
		Hand.step(CFrame.identity, dt, false, 0, 0, nil, false)
		return
	end

	local hit: VoxelWorld.Hit? = nil
	if free then
		hit = (aim())
		if held.dig then
			keepDigging(hit)
		end
		if held.use and os.clock() > nextUse and (hit or itemUse() == "eat") then
			use()
		end
		if usingSince and itemUse() == "eat" and os.clock() > nextMunch then
			nextMunch = os.clock() + 0.22
			Sounds.play(if string.find(Hud.item()[1], "potion", 1, true) or string.find(Hud.item()[1], "bucket", 1, true) then "player.drink" else "player.eat", 0.5)
		end
	elseif digging then
		stopDigging()
	end
	if hit then
		local low, high = Vector3.one * 9, Vector3.zero
		for _, b in world:shapeBoxes(hit.kind) do
			low = low:Min(Vector3.new(b[1], b[2], b[3]))
			high = high:Max(Vector3.new(b[4], b[5], b[6]))
		end
		target.Size = (high - low) * B + Vector3.one * 0.03
		target.CFrame = CFrame.new(Renderer.toStuds(hit.x, hit.y, hit.z) + (low + high) / 2 * B)
	end
	outline.Visible = hit ~= nil and not Hud.isBare()

	local blend = math.clamp(clock / Physics.STEP, 0, 1)
	local x = before.x + (me.x - before.x) * blend
	local y = before.y + (me.y - before.y) * blend
	local z = before.z + (me.z - before.z) * blend
	local wanted = if me.height < 1 then Physics.CRAWL_EYE elseif me.height < 1.7 then Physics.SNEAK_EYE else Physics.EYE
	eye += (wanted - eye) * math.min(1, dt * 14)
	local frame = CFrame.new(Renderer.toStuds(x, y + eye, z)) * CFrame.Angles(0, yaw, 0) * CFrame.Angles(pitch, 0, 0)
	local look = frame
	if Ghost.on then
		EntityView.move(SELF, x, y, z, yaw, pitch)
		frame, x, y, z = Ghost.camera()
		eye = 1.7
	elseif view > 0 then
		local back = if view == 1 then -frame.LookVector else frame.LookVector
		local wall = world:raycast(x, y + eye, z, back.X, back.Y, back.Z, 4)
		frame += back * ((if wall then math.max(0.3, wall.distance - 0.3) else 4) * B)
		if view == 2 then
			frame = CFrame.lookAt(frame.Position, look.Position)
		end
		EntityView.move(SELF, x, y, z, yaw, pitch)
	else
		local swing = walked * math.pi * 0.6
		local pace = if Options.bob then pace else 0
		frame *= CFrame.new(math.sin(swing) * 0.06 * pace, -math.abs(math.cos(swing)) * 0.07 * pace, 0)
	end
	local camera = Workspace.CurrentCamera
	if camera then
		camera.CameraType = Enum.CameraType.Scriptable
		camera.CFrame = frame
		camera.Focus = frame
		camera.FieldOfView += ((if zoomed then 22 elseif lastSprint then Options.fov * 1.1 else Options.fov) - camera.FieldOfView) * math.min(1, dt * 8)
	end
	local using = if usingSince and itemUse() == "eat" or itemUse() == "hold" and usingSince then os.clock() - usingSince else nil
	Hand.step(frame, dt, view == 0 and not Ghost.on and not dead and not Hud.isBare(), walked, if Options.bob then pace else 0, using, itemUse() == "eat")

	-- What is around our head only needs a look now and then.
	if os.clock() > nextLook then
		nextLook = os.clock() + 0.25
		local hx, hy, hz = math.floor(x), math.floor(y + eye), math.floor(z)
		local id = world:get(hx, hy, hz)
		under = id ~= nil and hy + world:depth(id) > y + eye
		local thick = 0
		for up = 1, 60 do
			local above = world:get(hx, hy + up, hz)
			if above and world:has(above, VoxelWorld.OPAQUE) and not string.find(world.kinds[above].n, "Lea[fv]") then
				thick += 1
			end
		end
		roofed = thick >= 4
		Ambience.listen(world, hx, hy, hz, if not Sky.raining() then 0 elseif thick > 0 then 0.12 else 0.3)
		if showFacts then
			local seen = if hit then world.kinds[hit.kind].n else "nothing"
			local ticks = Sky.ticks()
			local compass = { "north", "west", "south", "east" }
			Hud.facts(table.concat({
				"Lanterndrift, created by kittycraft0", `{math.round(frameRate)} frames a second, drawing {Renderer.radius()} chunks`,
				string.format("Position %.2f / %.2f / %.2f", me.x, me.y, me.z), `Chunk {math.floor(me.x) // 16} {math.floor(me.z) // 16}, height {math.floor(me.y) // 16}`,
				`Facing {compass[math.round(yaw / TURN * 4) % 4 + 1]}`, string.format("Time %02d:%02d", (ticks / 1000 + 6) % 24 // 1, ticks % 1000 * 60 // 1000), `Looking at {seen}`,
			}, "\n"))
		else
			Hud.facts(nil)
		end
	end
end)

local lastPose = "stand"
-- Our own body only exists while it can be seen.
RunService.Heartbeat:Connect(function()
	local want = (view > 0 or Ghost.on) and playing and not dead
	if want and not EntityView.has(SELF) then
		EntityView.add(SELF, "player", Players.LocalPlayer.Name, 0.6, 1.8, "5fc2ac", me.x, me.y, me.z, yaw, pitch)
		if ownSkin then
			on.wear(SELF, ownSkin[1], ownSkin[2])
		end
		refreshHand()
	elseif not want then
		EntityView.remove(SELF)
	end
	if want then
		local now = if me.height < 1 then "flat" elseif lastSneak then "sneak" else "stand"
		if now ~= lastPose then
			lastPose = now
			EntityView.act(SELF, now)
		end
	else
		lastPose = "stand"
	end
end)

Ghost.onChange = function(_on: boolean)
	table.clear(held)
	stopDigging()
end
Ghost.start(function()
	return me, yaw, pitch
end)
Effects.start()
Sounds.start()
ChatBox.start()
up:FireServer("options") -- asks for what was kept

-- Straight to the Minecraft server. The menu (M) also offers the practice isles.
Hud.onPlay("server")

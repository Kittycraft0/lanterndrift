--!strict
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local BridgeLink = require(script.Parent.BridgeLink)
local GhostMode = require(script.Parent.GhostMode)
local IslandMode = require(script.Parent.IslandMode)
local OptionStore = require(script.Parent.OptionStore)
local Reports = require(script.Parent.Reports)
local Settings = require(script.Parent.Settings)

Players.CharacterAutoLoads = false -- the client draws and moves its own character

local down = Instance.new("RemoteEvent")
down.Name = "Down"
down.Parent = ReplicatedStorage
local up = Instance.new("RemoteEvent")
up.Name = "Up"
up.Parent = ReplicatedStorage

local function send(player: Player, events: { any })
	if player.Parent then
		down:FireClient(player, events)
	end
end
-- What the chat window offers.
ReplicatedStorage:SetAttribute("Commands", table.concat(Settings.Commands, ","))
ReplicatedStorage:SetAttribute("Phrases", table.concat(Settings.Phrases, ","))
ReplicatedStorage:SetAttribute("SharesChat", Settings.ShareChat == "always" or Settings.ShareChat == "studio" and RunService:IsStudio())
OptionStore.start()
BridgeLink.start(send)
IslandMode.start(send)
GhostMode.start()
Reports.start()

local ALLOWED = {}
for _, name in { "mv", "ctl", "fly", "dig", "undig", "use", "useitem", "release", "atk", "usee", "swing", "slot", "drop", "click", "swap", "toss", "hands", "close", "respawn", "retry", "see", "say" } do
	ALLOWED[name] = true
end

local modes: { [Player]: any } = {}
local lastJoin: { [Player]: number } = {}
local joinTicket: { [Player]: number } = {}
local budget: { [Player]: { left: number, at: number } } = {}

local function plain(value: any): boolean
	local kind = type(value)
	return kind == "boolean" or (kind == "number" and value == value and math.abs(value) < 1e9)
end

-- Rebuilds each message from checked values, so nothing odd is passed along.
local function clean(message: any): { any }?
	if type(message) ~= "table" or not ALLOWED[message[1]] or #message > 9 then
		return nil
	end
	if message[1] == "say" then
		local text = message[2]
		if type(text) ~= "string" or #text > 256 or not utf8.len(text) or string.match(text, "^%s*$") then
			return nil
		end
		return { "say", text }
	elseif message[1] == "mv" then
		local samples = message[3]
		if not plain(message[2]) or type(samples) ~= "table" or #samples > 40 then
			return nil
		end
		local out = {}
		for i = 1, #samples do
			local s = samples[i]
			if type(s) ~= "table" or not (plain(s[1]) and plain(s[2]) and plain(s[3]) and plain(s[4]) and plain(s[5]) and plain(s[6])) then
				return nil
			end
			table.insert(out, { s[1], s[2], s[3], s[4], s[5], s[6] })
		end
		return { "mv", message[2], out }
	end
	local out: { any } = { message[1] }
	for i = 2, #message do
		if not plain(message[i]) then
			return nil
		end
		out[i] = message[i]
	end
	return out
end

up.OnServerEvent:Connect(function(player: Player, first: any, second: any)
	if first == "play" then
		if modes[player] then
			modes[player].leave(player)
		end
		modes[player] = nil
		local ticket = (joinTicket[player] or 0) + 1
		joinTicket[player] = ticket
		local mode = if second == "server" then BridgeLink elseif second == "island" then IslandMode else nil
		if not mode then
			return
		end
		-- Every join logs in to the Minecraft server, so quick repeats have to wait.
		local delay = (lastJoin[player] or -math.huge) + 3 - os.clock()
		if delay > 0 then
			task.wait(delay)
			if joinTicket[player] ~= ticket or not player.Parent then
				return
			end
		end
		lastJoin[player] = os.clock()
		modes[player] = mode
		mode.join(player)
		return
	end
	if first == "options" then
		if type(second) == "table" then
			OptionStore.keep(player, second)
		else
			local kept = OptionStore.read(player)
			if kept then
				send(player, { { "options", kept } })
			end
		end
		return
	end
	local mode = modes[player]
	if not mode or type(first) ~= "table" then
		return
	end
	local purse = budget[player]
	local now = os.clock()
	if not purse then
		purse = { left = 200, at = now }
		budget[player] = purse
	end
	purse.left = math.min(200, purse.left + (now - purse.at) * 60)
	purse.at = now
	for i = 1, math.min(#first, 40) do
		local message = clean(first[i])
		if message and purse.left >= 1 then
			purse.left -= if message[1] == "say" then 20 else 1
			mode.handle(player, message)
		end
	end
end)

Players.PlayerRemoving:Connect(function(player)
	modes[player] = nil
	budget[player] = nil
	lastJoin[player] = nil
	joinTicket[player] = nil
end)

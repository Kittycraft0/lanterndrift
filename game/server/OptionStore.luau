--!strict
-- Keeps what each player chose in the options, between visits.
local DataStoreService = game:GetService("DataStoreService")
local Players = game:GetService("Players")

local OptionStore = {}
type Kept = { [string]: any }
local CHOICES: { [string]: { string } } = { sneak = { "hold", "toggle" }, sprint = { "hold", "toggle" } }
local RANGES: { [string]: { number } } = { turn = { 0.2, 3 }, fov = { 50, 110 }, view = { 2, 64 }, volume = { 0, 1 }, bright = { 0, 1 } }
local latest: { [Player]: Kept } = {}
local stored: { [Player]: Kept } = {}
local store: any = nil

-- Only known names with sensible values, so nothing else can be stored.
local function clean(all: Kept): Kept
	local out: Kept = {}
	for name, words in CHOICES do
		if table.find(words, all[name]) then
			out[name] = all[name]
		end
	end
	for name, range in RANGES do
		local value = all[name]
		if type(value) == "number" and value >= range[1] and value <= range[2] then
			out[name] = value
		end
	end
	for _, name in { "bob", "hints" } do
		if type(all[name]) == "boolean" then
			out[name] = all[name]
		end
	end
	if type(all.pack) == "string" and #all.pack <= 12 and string.match(all.pack, "^%l+$") then
		out.pack = all.pack
	end
	return out
end

local function write(player: Player)
	local all = latest[player]
	if not store or not all or stored[player] == all then
		return
	end
	stored[player] = all
	pcall(function()
		store:SetAsync(tostring(player.UserId), all)
	end)
end

function OptionStore.start()
	pcall(function()
		store = DataStoreService:GetDataStore("Options")
	end)
	Players.PlayerRemoving:Connect(function(player)
		write(player)
		latest[player] = nil
		stored[player] = nil
	end)
	-- The store takes few writes, so changes are gathered.
	task.spawn(function()
		while true do
			task.wait(60)
			for player in latest do
				write(player)
			end
		end
	end)
end

function OptionStore.keep(player: Player, all: Kept)
	latest[player] = clean(all)
end

local asked: { [Player]: boolean } = setmetatable({}, { __mode = "k" }) :: any
function OptionStore.read(player: Player): Kept?
	if asked[player] then
		return latest[player]
	end
	asked[player] = true
	local ok, all = pcall(function()
		return store:GetAsync(tostring(player.UserId))
	end)
	if ok and type(all) == "table" then
		return clean(all)
	end
	return nil
end

return OptionStore

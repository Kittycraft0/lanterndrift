--!strict
-- A secret code typed in the chat lets a player leave their body: they fly around as their own Roblox
-- avatar and throw bouncing balls. All of it stays in Roblox; Minecraft never hears about it.
-- The balls roll on every player's own computer, because that is where the blocks are.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Settings = require(script.Parent.Settings)

local GhostMode = {}

local remote: RemoteEvent
local bodies: Folder
local active: { [Player]: boolean } = {}
local lastTry: { [Player]: number } = {}
local purse: { [Player]: { left: number, at: number } } = {}

local function number(value: any, most: number): boolean
	return type(value) == "number" and value == value and math.abs(value) <= most
end

local function makeBody(player: Player)
	local name = tostring(player.UserId)
	if bodies:FindFirstChild(name) then
		return
	end
	local ok, model = pcall(function(): any
		local look = (Players :: any):GetHumanoidDescriptionFromUserId(math.max(player.UserId, 1))
		return (Players :: any):CreateHumanoidModelFromDescription(look, Enum.HumanoidRigType.R15)
	end)
	if not ok or not model then
		warn("The avatar could not be loaded: " .. tostring(model))
		return
	end
	for _, thing in model:GetDescendants() do
		if thing:IsA("LuaSourceContainer") then
			thing:Destroy()
		elseif thing:IsA("BasePart") then
			thing.CanCollide, thing.CanQuery, thing.CanTouch = false, false, false
		end
	end
	model.Name = name
	if player.Parent and not bodies:FindFirstChild(name) then
		model.Parent = bodies
	else
		model:Destroy()
	end
end

local function toOthers(player: Player, ...: any)
	for _, other in Players:GetPlayers() do
		if other ~= player then
			remote:FireClient(other, ...)
		end
	end
end

local function leave(player: Player)
	if active[player] then
		active[player] = nil
		toOthers(player, "gone", player.UserId)
	end
end

function GhostMode.start()
	bodies = Instance.new("Folder")
	bodies.Name = "Ghosts"
	bodies.Parent = ReplicatedStorage
	remote = Instance.new("RemoteEvent")
	remote.Name = "Ghost"
	remote.Parent = ReplicatedStorage

	remote.OnServerEvent:Connect(function(player: Player, what: any, a: any, b: any, c: any, d: any, e: any, f: any, g: any)
		if what == "code" then
			local now = os.clock()
			if now - (lastTry[player] or -9) < 0.7 then
				return -- so that nobody tries them all
			end
			lastTry[player] = now
			local code = Settings.GhostCode
			if type(a) ~= "string" or #a > 60 or #code < 4 or string.sub(code, 1, 2) == "__" or string.lower(a) ~= string.lower(code) then
				remote:FireClient(player, "no")
			elseif active[player] then
				leave(player)
				remote:FireClient(player, "off")
			else
				active[player] = true
				remote:FireClient(player, "on")
				makeBody(player)
			end
		elseif not active[player] then
			return
		elseif what == "off" then
			leave(player)
		elseif what == "move" then
			if number(a, 4e7) and number(b, 1e4) and number(c, 4e7) and number(d, 100) and number(e, 100) and type(f) == "string" and #f <= 60 then
				toOthers(player, "move", player.UserId, a, b, c, d, e, f)
			end
		elseif what == "ball" then
			local now = os.clock()
			local left = purse[player] or { left = 12, at = now }
			left.left = math.min(12, left.left + (now - left.at) * 8)
			left.at = now
			purse[player] = left
			if left.left < 1 or type(a) ~= "table" or type(b) ~= "string" or #b > 60 then
				return
			end
			for i = 1, 8 do
				if not number(a[i], if i == 1 or i == 3 then 4e7 elseif i == 2 then 1e4 else 100) then
					return
				end
			end
			left.left -= 1
			toOthers(player, "ball", player.UserId, { a[1], a[2], a[3], a[4], a[5], a[6], math.clamp(a[7], 0.2, 1.6), a[8] }, b)
		end
	end)
	Players.PlayerRemoving:Connect(function(player: Player)
		leave(player)
		lastTry[player], purse[player] = nil, nil
		local body = bodies:FindFirstChild(tostring(player.UserId))
		if body then
			body:Destroy()
		end
	end)
end

return GhostMode

--!strict
-- The built-in island world. It speaks the same messages as the bridge, so the client
-- does not need to know which one it is playing on.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local VoxelWorld = require(ReplicatedStorage.Shared.VoxelWorld)
local IslandGen = require(ReplicatedStorage.Shared.IslandGen)

local IslandMode = {}

type Guest = { x: number, y: number, z: number, yaw: number, pitch: number, slot: number, epoch: number, bag: { number }, digging: number, moved: boolean }
local guests: { [Player]: Guest } = {}
local send: (Player, { any }) -> () = function() end
local world: VoxelWorld.World? = nil
local BAG = { 2, 3, 4, 5, 6, 7, 8, 9, 10 }
local REACH = 6.5

local function theWorld(): VoxelWorld.World
	if not world then
		world = IslandGen.generate()
	end
	return world :: VoxelWorld.World
end

local function everyone(events: { any }, except: Player?)
	for player in guests do
		if player ~= except then
			send(player, events)
		end
	end
end

local function showBag(player: Player, guest: Guest)
	local bar: { any } = {}
	for i, id in BAG do
		local kind = IslandGen.KINDS[id]
		bar[i] = if guest.bag[i] > 0 then { kind.n, kind.n, guest.bag[i], kind.c, 1 } else 0
	end
	send(player, { { "bar9", bar } })
end

local function toSpawn(player: Player, guest: Guest)
	guest.epoch += 1
	guest.x, guest.y, guest.z = IslandGen.SPAWN[1], IslandGen.SPAWN[2] + 2, IslandGen.SPAWN[3]
	send(player, { { "tp", guest.epoch, guest.x, guest.y, guest.z, 0, 0 } })
end

local function change(x: number, y: number, z: number, id: number)
	local w = theWorld()
	if not w:set(x, y, z, id) then
		return
	end
	local flat = { x, y, z, w:visibleKind(x, y, z) }
	for face = 0, 5 do
		local d = VoxelWorld.FACES[face]
		local nx, ny, nz = x + d[1], y + d[2], z + d[3]
		if w:get(nx, ny, nz) then
			table.move({ nx, ny, nz, w:visibleKind(nx, ny, nz) }, 1, 4, #flat + 1, flat)
		end
	end
	everyone({ { "blk", flat } })
end

local function inReach(guest: Guest, x: number, y: number, z: number): boolean
	return (Vector3.new(x + 0.5, y + 0.5, z + 0.5) - Vector3.new(guest.x, guest.y + 1.6, guest.z)).Magnitude <= REACH
end

function IslandMode.join(player: Player)
	local guest: Guest = { x = 0, y = 0, z = 0, yaw = 0, pitch = 0, slot = 1, epoch = 0, bag = { 16, 0, 0, 0, 0, 0, 32, 8, 16 }, digging = 0, moved = false }
	guests[player] = guest
	local w = theWorld()
	local list: { any } = { IslandGen.KINDS[0] }
	table.move(IslandGen.KINDS, 1, #IslandGen.KINDS, 2, list)
	send(player, { { "clr" }, { "kinds", 0, list }, { "status", "playing", "" }, { "hp", 20, 20, 20 }, { "mode", "island", false }, { "time", 12600, false, "island" }, { "sel", 0 } })
	toSpawn(player, guest)
	showBag(player, guest)
	for other, theirs in guests do
		if other ~= player then
			send(player, { { "ent", other.UserId, "player", other.DisplayName, 0.6, 1.8, "e8875a", theirs.x, theirs.y, theirs.z, theirs.yaw, theirs.pitch } })
			send(other, { { "ent", player.UserId, "player", player.DisplayName, 0.6, 1.8, "e8875a", guest.x, guest.y, guest.z, 0, 0 } })
		end
	end
	-- Nearest columns first, so the ground is there on arrival.
	local columns: { { number } } = {}
	for cx = -IslandGen.RADIUS, IslandGen.RADIUS - 1 do
		for cz = -IslandGen.RADIUS, IslandGen.RADIUS - 1 do
			table.insert(columns, { cx, cz })
		end
	end
	table.sort(columns, function(a: { number }, b: { number }): boolean
		return a[1] * a[1] + a[2] * a[2] < b[1] * b[1] + b[2] * b[2]
	end)
	task.spawn(function()
		for i, c in columns do
			if guests[player] ~= guest then
				return
			end
			local sections: { any } = {}
			for sy = 0, 6 do
				local data = w:encodeSection(c[1], sy, c[2])
				if data then
					table.insert(sections, { sy, data })
				end
			end
			send(player, { { "col", c[1], c[2], -4, sections } })
			if i % 4 == 0 then
				task.wait()
			end
		end
	end)
end

function IslandMode.leave(player: Player)
	if guests[player] then
		guests[player] = nil
		everyone({ { "entx", { player.UserId } } })
	end
end

function IslandMode.handle(player: Player, message: { any })
	local guest = guests[player]
	if not guest then
		return
	end
	local kind, a, b, c, d = message[1], message[2], message[3], message[4], message[5]
	local w = theWorld()
	if kind == "mv" then
		if a ~= guest.epoch or type(b) ~= "table" then
			return
		end
		local last = b[#b]
		if type(last) ~= "table" then
			return
		end
		for i = 1, 5 do
			if type(last[i]) ~= "number" or last[i] ~= last[i] or math.abs(last[i]) > 1000 then
				return
			end
		end
		guest.x, guest.y, guest.z, guest.yaw, guest.pitch = last[1], last[2], last[3], last[4], last[5]
		guest.moved = true
		if guest.y < -20 then
			toSpawn(player, guest)
		end
	elseif kind == "slot" then
		if type(a) == "number" and a >= 0 and a <= 8 and a % 1 == 0 then
			guest.slot = a + 1
			send(player, { { "sel", a } })
		end
	elseif kind == "undig" then
		guest.digging += 1
	elseif kind == "dig" or kind == "use" then
		if type(a) ~= "number" or type(b) ~= "number" or type(c) ~= "number" or a % 1 ~= 0 or b % 1 ~= 0 or c % 1 ~= 0 or not VoxelWorld.FACES[d] or not inReach(guest, a, b, c) then
			return
		end
		local id = w:get(a, b, c)
		if not id or id == 0 then
			return
		end
		if kind == "dig" then
			guest.digging += 1
			local ticket = guest.digging
			local seconds = if w:has(id, VoxelWorld.PLANT) then 0.05 elseif id == 4 or id == 5 then 0.7 else 0.35
			send(player, { { "digt", a, b, c, seconds * 1000 } })
			task.delay(seconds, function()
				if guests[player] == guest and guest.digging == ticket and w:get(a, b, c) == id then
					change(a, b, c, 0)
					local at = table.find(BAG, id)
					if at then
						guest.bag[at] += 1
						showBag(player, guest)
					end
				end
			end)
		else
			local face = VoxelWorld.FACES[d]
			local x, y, z = a + face[1], b + face[2], c + face[3]
			local there = w:get(x, y, z)
			if guest.bag[guest.slot] < 1 or (there ~= 0 and there ~= 11) then
				return
			end
			for _, other in guests do -- never build inside somebody
				if x + 1 > other.x - 0.3 and x < other.x + 0.3 and z + 1 > other.z - 0.3 and z < other.z + 0.3 and y + 1 > other.y and y < other.y + 1.8 then
					return
				end
			end
			guest.bag[guest.slot] -= 1
			change(x, y, z, BAG[guest.slot])
			showBag(player, guest)
		end
	end
end

function IslandMode.start(sendTo: (Player, { any }) -> ())
	send = sendTo
	task.spawn(function()
		while true do
			task.wait(0.1)
			for player, guest in guests do
				if guest.moved then
					guest.moved = false
					everyone({ { "entm", { player.UserId, guest.x, guest.y, guest.z, guest.yaw, guest.pitch } } }, player)
				end
			end
		end
	end)
end

Players.PlayerRemoving:Connect(IslandMode.leave)

return IslandMode

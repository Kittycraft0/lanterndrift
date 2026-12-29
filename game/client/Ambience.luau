--!strict
-- What goes on around us without a pause: running water, lava, fire, portals and rain.
local VoxelWorld = require(game:GetService("ReplicatedStorage").Shared.VoxelWorld)
local Sounds = require(script.Parent.Sounds)

local Ambience = {}
local NAMES: { [string]: string } = { Water = "water", Lava = "lava", Fire = "fire", Campfire = "fire", ["Nether Portal"] = "portal" }

-- Around the block our eyes are in. rain: how loud it is.
function Ambience.listen(world: VoxelWorld.World, x: number, y: number, z: number, rain: number)
	local near: { [string]: number } = { water = 0, lava = 0, fire = 0, portal = 0 }
	for dx = -4, 4, 2 do
		for dy = -3, 1 do
			for dz = -4, 4, 2 do
				local id = world:get(x + dx, y + dy, z + dz)
				local kind = if id and id ~= 0 then world.kinds[id] else nil
				local what = if kind then NAMES[kind.n] else nil
				-- Still water makes no sound.
				if id and what and not (what == "water" and world:has(id, VoxelWorld.CUBE)) then
					near[what] = math.max(near[what], 1 - math.sqrt(dx * dx + dy * dy + dz * dz) / 7)
				end
			end
		end
	end
	for what, loud in near do
		Sounds.loop(what .. ".loop", loud * 0.35)
	end
	Sounds.loop("rain.loop", rain)
end

function Ambience.silence()
	for _, what in { "water", "lava", "fire", "portal", "rain" } do
		Sounds.loop(what .. ".loop", 0)
	end
end

return Ambience

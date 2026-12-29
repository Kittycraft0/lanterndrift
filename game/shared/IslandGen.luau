--!strict
-- Lanterndrift's own world: mossy islands adrift at dusk, joined by plank walks and lit by
-- glowcap trees. Used when no Minecraft server is connected.
local VoxelWorld = require("./VoxelWorld")

local IslandGen = {}

local S, O, C, G, P = VoxelWorld.SOLID, VoxelWorld.OPAQUE, VoxelWorld.CUBE, VoxelWorld.GLOW, VoxelWorld.PLANT
local BLOCK = S + O + C

IslandGen.KINDS = {
	[0] = { n = "Air", f = 0 },
	{ n = "Drift rock", c = "474259", m = "Slate", f = BLOCK },
	{ n = "Teal moss", c = "4fa391", m = "Grass", f = BLOCK },
	{ n = "Plum soil", c = "745261", m = "Ground", f = BLOCK },
	{ n = "Violet stone", c = "8580a0", m = "Slate", f = BLOCK },
	{ n = "Amber cluster", c = "ffb65c", m = "Neon", f = BLOCK + G },
	{ n = "Glowcap stem", c = "e8dcea", m = "Wood", f = BLOCK },
	{ n = "Glowcap", c = "e98fa6", m = "Fabric", f = BLOCK },
	{ n = "Walk planks", c = "a9785c", m = "WoodPlanks", f = BLOCK },
	{ n = "Lantern", c = "ffd48a", m = "Neon", f = S + G, b = { { 0.25, 0, 0.25, 0.75, 0.7, 0.75 } }, r = { { 0.25, 0, 0.25, 0.75, 0.7, 0.75 } } },
	{ n = "Mist glass", c = "cfe3ef", m = "Glass", t = 0.5, f = S + C },
	{ n = "Duskbloom", c = "b78cf0", m = "SmoothPlastic", f = P },
} :: { [number]: VoxelWorld.Kind }

local MOSS, SOIL, STONE, AMBER, STEM, CAP, PLANK, LANTERN, BLOOM = 2, 3, 4, 5, 6, 7, 8, 9, 11
IslandGen.RADIUS = 5 -- columns each way from the middle
IslandGen.SPAWN = { 0.5, 50, 0.5 }

local ISLANDS = {
	{ 0, 46, 0, 24, 20 }, { 46, 52, 12, 15, 14 }, { -44, 42, 26, 18, 17 }, { 14, 57, -48, 14, 13 },
	{ -34, 54, -40, 12, 12 }, { 34, 38, 52, 16, 15 }, { -66, 58, -8, 9, 9 }, { 64, 64, -34, 10, 10 },
}
local WALKS = { { 1, 2 }, { 1, 3 }, { 1, 4 }, { 3, 6 }, { 4, 5 }, { 5, 7 }, { 2, 8 }, { 1, 6 } }

function IslandGen.generate(): VoxelWorld.World
	local world = VoxelWorld.new()
	world.kinds = IslandGen.KINDS
	local r = IslandGen.RADIUS
	for cx = -r, r - 1 do
		for cz = -r, r - 1 do
			world.columns[VoxelWorld.columnKey(cx, cz)] = { min = 0, sections = {} }
		end
	end
	local random = Random and Random.new(7) or nil
	local seed = 7
	local function roll(): number
		if random then
			return random:NextNumber()
		end
		seed = (seed * 16807) % 2147483647
		return seed / 2147483647
	end

	local tops: { [number]: number } = {}
	local edge = r * 16
	for x = -edge, edge - 1 do
		for z = -edge, edge - 1 do
			for _, island in ISLANDS do
				local dx, dz = x - island[1], z - island[3]
				local reach = island[4] * (1 + 0.28 * math.noise(x / 13, z / 13, island[2]))
				local d = math.sqrt(dx * dx + dz * dz) / reach
				if d < 1 then
					local top = math.floor(island[2] + (1 - d) * 3.2 + 2.2 * math.noise(x / 17, z / 17, 3.5))
					local depth = math.max(2, math.floor((1 - d * d) * island[5] * (0.8 + 0.5 * math.noise(x / 6, z / 6, 9.1))))
					for y = top - depth, top do
						local id = if y == top then MOSS elseif y > top - 3 then SOIL else STONE
						if id == STONE and math.noise(x / 5, y / 5, z / 5) > 0.42 then
							id = AMBER
						end
						world:set(x, y, z, id)
					end
					tops[VoxelWorld.columnKey(x, z)] = top
				end
			end
		end
	end

	for _, walk in WALKS do
		local a, b = ISLANDS[walk[1]], ISLANDS[walk[2]]
		local ax, az, bx, bz = a[1], a[3], b[1], b[3]
		local ay, by = tops[VoxelWorld.columnKey(ax, az)] or a[2], tops[VoxelWorld.columnKey(bx, bz)] or b[2]
		local length = math.max(math.abs(bx - ax), math.abs(bz - az)) * 2
		for i = 0, length do
			local t = i / length
			local x, z = math.floor(ax + (bx - ax) * t + 0.5), math.floor(az + (bz - az) * t + 0.5)
			local y = math.floor(ay + (by - ay) * t - math.sin(t * math.pi) * 2 + 0.5)
			for ox = 0, 1 do
				for oz = 0, 1 do
					if not tops[VoxelWorld.columnKey(x + ox, z + oz)] then
						world:set(x + ox, y, z + oz, PLANK)
					end
				end
			end
			if i % 14 == 0 and not tops[VoxelWorld.columnKey(x, z)] then
				world:set(x, y + 1, z, LANTERN)
			end
		end
	end

	for x = -edge + 4, edge - 5 do
		for z = -edge + 4, edge - 5 do
			local top = tops[VoxelWorld.columnKey(x, z)]
			if not top or math.abs(x) + math.abs(z) < 5 or world:get(x, top, z) ~= MOSS then
				continue
			end
			local chance = roll()
			if chance < 0.012 then
				local tall = 4 + math.floor(roll() * 4)
				for y = 1, tall do
					world:set(x, top + y, z, STEM)
				end
				for dy = 0, 2 do
					local wide = 3 - dy
					for ox = -wide, wide do
						for oz = -wide, wide do
							if ox * ox + oz * oz <= wide * wide + 1 and not (dy == 0 and math.max(math.abs(ox), math.abs(oz)) < wide - 1) then
								world:set(x + ox, top + tall + dy, z + oz, CAP)
							end
						end
					end
				end
				world:set(x + 1, top + tall, z, LANTERN)
			elseif chance < 0.05 and world:get(x, top + 1, z) == 0 then
				world:set(x, top + 1, z, BLOOM)
			end
		end
	end
	return world
end

return IslandGen

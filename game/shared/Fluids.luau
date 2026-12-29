--!strict
-- How water and lava stand and flow. Follows the rules of Minecraft: a surface slopes down towards where
-- the fluid runs, and the corners of neighbouring blocks always meet. No Roblox APIs, so it can be tested.
local VoxelWorld = require("./VoxelWorld")

local Fluids = {}

Fluids.STILL = 0.88 -- an open surface lies a little lower than the blocks around it
local STILL = Fluids.STILL
local SIDES = { { 1, 0 }, { -1, 0 }, { 0, 1 }, { 0, -1 } }

-- 1 water (also with kelp or a fence in it), 2 lava, 0 neither.
function Fluids.of(world: VoxelWorld.World, id: number?): number
	if not id or id <= 1 then
		return 0
	elseif world:waterIn(id) ~= 0 then
		return 1
	end
	return if world:has(id, VoxelWorld.FLUID) then 2 else 0
end

local function solid(world: VoxelWorld.World, id: number?): boolean
	return id == nil or id == 1 or world:has(id, VoxelWorld.SOLID)
end

-- How high this fluid stands in a block: 1 below more of it, 0 in the open, -1 in something solid.
function Fluids.height(world: VoxelWorld.World, fluid: number, x: number, y: number, z: number): number
	local id = world:get(x, y, z)
	if id and Fluids.of(world, id) == fluid then
		return if Fluids.of(world, world:get(x, y + 1, z)) == fluid then 1 else math.min(world:depth(id), STILL)
	end
	return if solid(world, id) then -1 else 0
end

-- The height where four blocks meet. a and b lie beside our block, c across the corner.
function Fluids.corner(own: number, a: number, b: number, c: number): number
	if own >= 1 or a >= 1 or b >= 1 then
		return 1
	end
	local sum, weight = 0, 0
	local function add(h: number)
		if h >= 0.8 then
			sum += h * 10
			weight += 10
		elseif h >= 0 then
			sum += h
			weight += 1
		end
	end
	if a > 0 or b > 0 then
		if c >= 1 then
			return 1
		end
		add(c)
	end
	add(own)
	add(a)
	add(b)
	return sum / weight
end

-- Which way it runs, as a direction of length 1; 0, 0 when it stands still.
function Fluids.flow(world: VoxelWorld.World, x: number, y: number, z: number): (number, number)
	local id = world:get(x, y, z)
	local fluid = Fluids.of(world, id)
	if fluid == 0 then
		return 0, 0
	end
	local own = math.min(world:depth(id :: number), STILL)
	local fx, fz = 0, 0
	for _, side in SIDES do
		local nx, nz = x + side[1], z + side[2]
		local other = world:get(nx, y, nz)
		local kind = Fluids.of(world, other)
		local fall = 0
		if kind == fluid then
			fall = own - math.min(world:depth(other :: number), STILL)
		elseif kind == 0 and not solid(world, other) then
			local below = world:get(nx, y - 1, nz)
			if Fluids.of(world, below) == fluid then
				fall = own - (math.min(world:depth(below :: number), STILL) - STILL)
			end
		end
		fx += side[1] * fall
		fz += side[2] * fall
	end
	local length = math.sqrt(fx * fx + fz * fz)
	if length < 0.001 then
		return 0, 0
	end
	return fx / length, fz / length
end

return Fluids

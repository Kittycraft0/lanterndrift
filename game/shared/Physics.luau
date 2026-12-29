--!strict
-- Player movement at 20 steps a second. The speeds match what Minecraft servers expect, because
-- they reject players who move any other way.
local VoxelWorld = require("./VoxelWorld")
local Fluids = require("./Fluids")

local Physics = {}

Physics.STEP = 1 / 20
Physics.HEIGHT = 1.8
Physics.EYE = 1.62
Physics.SNEAK_EYE = 1.27
Physics.CRAWL_EYE = 0.4
-- Body heights: standing, sneaking, and lying flat to swim or crawl.
local STAND, SNEAK, CRAWL = 1.8, 1.5, 0.6

export type State = { x: number, y: number, z: number, vx: number, vy: number, vz: number, ground: boolean, flying: boolean, inFluid: boolean, blocked: boolean,
	height: number, swimming: boolean }
export type Input = { mx: number, mz: number, jump: boolean, sneak: boolean, sprint: boolean,
	crawl: boolean?, -- lie flat
	rise: number? } -- how far up the view points, for swimming

local floor, abs, max, min = math.floor, math.abs, math.max, math.min
local EPS = 1e-7
-- A hair wider than 0.3. The server rounds our body up, so standing exactly on an edge would make
-- it disagree about whether we can fall, and it would keep pulling us back.
local HALF = 0.3001

function Physics.new(x: number, y: number, z: number): State
	return { x = x, y = y, z = z, vx = 0, vy = 0, vz = 0, ground = false, flying = false, inFluid = false, blocked = false, height = STAND, swimming = false }
end

type Boxes = { { number } }

local function gather(world: VoxelWorld.World, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Boxes
	local out: Boxes = {}
	-- One lower, because fences reach half a block above their own cell.
	for y = floor(y0) - 1, floor(y1) do
		for z = floor(z0), floor(z1) do
			for x = floor(x0), floor(x1) do
				local id = world:get(x, y, z)
				if id == nil then
					table.insert(out, { x, y, z, x + 1, y + 1, z + 1 })
				else
					for _, b in world:collisionBoxes(id) do
						table.insert(out, { x + b[1], y + b[2], z + b[3], x + b[4], y + b[5], z + b[6] })
					end
				end
			end
		end
	end
	return out
end

local tall = STAND -- the height of whoever is moving now

-- How far a box at (x, y, z) can move along one axis before it touches something.
local function clip(boxes: Boxes, axis: number, d: number, x: number, y: number, z: number): number
	if d == 0 then
		return 0
	end
	local low = { x - HALF, y, z - HALF }
	local high = { x + HALF, y + tall, z + HALF }
	local a, b = axis % 3 + 1, (axis + 1) % 3 + 1
	for _, box in boxes do
		if high[a] > box[a] + EPS and low[a] < box[a + 3] - EPS and high[b] > box[b] + EPS and low[b] < box[b + 3] - EPS then
			if d > 0 and high[axis] <= box[axis] + EPS then
				d = max(0, min(d, box[axis] - high[axis]))
			elseif d < 0 and low[axis] >= box[axis + 3] - EPS then
				d = min(0, max(d, box[axis + 3] - low[axis]))
			end
		end
	end
	return d
end

local function slide(boxes: Boxes, x: number, y: number, z: number, dx: number, dy: number, dz: number): (number, number, number)
	local my = clip(boxes, 2, dy, x, y, z)
	y += my
	local mx, mz
	if abs(dx) >= abs(dz) then
		mx = clip(boxes, 1, dx, x, y, z)
		mz = clip(boxes, 3, dz, x + mx, y, z)
	else
		mz = clip(boxes, 3, dz, x, y, z)
		mx = clip(boxes, 1, dx, x, y, z + mz)
	end
	return mx, my, mz
end

local function touching(world: VoxelWorld.World, s: State, flag: number, top: number): boolean
	for y = floor(s.y), floor(s.y + top) do
		for z = floor(s.z - 0.29), floor(s.z + 0.29) do
			for x = floor(s.x - 0.29), floor(s.x + 0.29) do
				local id = world:get(x, y, z)
				if id and (if flag == VoxelWorld.FLUID then y + world:depth(id) > s.y and world:depth(id) > 0 else world:has(id, flag)) then
					return true
				end
			end
		end
	end
	return false
end

local function move(world: VoxelWorld.World, s: State, input: Input)
	local dx, dy, dz = s.vx, s.vy, s.vz
	if input.sneak and s.ground and not s.flying and dy <= 0 then
		-- Sneaking stops at edges.
		local function supported(ox: number, oz: number): boolean
			local boxes = gather(world, s.x + ox - HALF, s.y - 0.6, s.z + oz - HALF, s.x + ox + HALF, s.y, s.z + oz + HALF)
			return clip(boxes, 2, -0.6, s.x + ox, s.y, s.z + oz) > -0.6
		end
		while dx ~= 0 and not supported(dx, 0) do
			dx = if abs(dx) < 0.05 then 0 else dx - math.sign(dx) * 0.05
		end
		while dz ~= 0 and not supported(0, dz) do
			dz = if abs(dz) < 0.05 then 0 else dz - math.sign(dz) * 0.05
		end
		if (dx ~= 0 or dz ~= 0) and not supported(dx, dz) then
			dx, dz = 0, 0
		end
	end
	local boxes = gather(world, s.x - HALF + min(dx, 0), s.y + min(dy, 0), s.z - HALF + min(dz, 0), s.x + HALF + max(dx, 0), s.y + 1.8 + max(dy, 0) + 0.6, s.z + HALF + max(dz, 0))
	local mx, my, mz = slide(boxes, s.x, s.y, s.z, dx, dy, dz)
	local landed = dy < 0 and my ~= dy
	if (mx ~= dx or mz ~= dz) and (s.ground or landed) then
		-- Walk up half-block steps.
		local up = clip(boxes, 2, 0.6, s.x, s.y, s.z)
		local ux, _, uz = slide(boxes, s.x, s.y + up, s.z, dx, 0, dz)
		if ux * ux + uz * uz > mx * mx + mz * mz + EPS then
			local down = clip(boxes, 2, -up, s.x + ux, s.y + up, s.z + uz)
			mx, my, mz = ux, up + down, uz
			landed = true
		end
	end
	s.x += mx
	s.y += my
	s.z += mz
	s.blocked = mx ~= dx or mz ~= dz
	if mx ~= dx then
		s.vx = 0
	end
	if mz ~= dz then
		s.vz = 0
	end
	if my ~= dy then
		s.vy = 0
	end
	s.ground = landed
end

-- Whether a body of this height has room here.
local function room(world: VoxelWorld.World, s: State, height: number): boolean
	for y = floor(s.y) - 1, floor(s.y + height) do
		for z = floor(s.z - HALF), floor(s.z + HALF) do
			for x = floor(s.x - HALF), floor(s.x + HALF) do
				local id = world:get(x, y, z)
				if id then
					for _, b in world:collisionBoxes(id) do
						if s.x + HALF > x + b[1] + 0.001 and s.x - HALF < x + b[4] - 0.001 and s.z + HALF > z + b[3] + 0.001 and s.z - HALF < z + b[6] - 0.001
							and s.y + height > y + b[2] + 0.001 and s.y < y + b[5] - 0.001 then
							return false
						end
					end
				end
			end
		end
	end
	return true
end

local function wetAt(world: VoxelWorld.World, s: State, up: number): boolean
	local y = s.y + up
	local id = world:get(floor(s.x), floor(y), floor(s.z))
	return id ~= nil and floor(y) + world:depth(id) > y
end

-- Running water takes us along.
local function current(world: VoxelWorld.World, s: State)
	local fx, fz = Fluids.flow(world, floor(s.x), floor(s.y + 0.05), floor(s.z))
	if fx == 0 and fz == 0 and s.height > 1 then
		fx, fz = Fluids.flow(world, floor(s.x), floor(s.y + 1), floor(s.z))
	end
	local push = if Fluids.of(world, world:get(floor(s.x), floor(s.y + 0.05), floor(s.z))) == 2 then 0.0023 else 0.014
	s.vx += fx * push
	s.vz += fz * push
end

-- mx, mz: wished direction in world space, length 0 to 1.
function Physics.step(world: VoxelWorld.World, s: State, input: Input)
	if world:get(floor(s.x), floor(s.y), floor(s.z)) == nil then
		s.vx, s.vy, s.vz = 0, 0, 0 -- the ground here has not arrived yet
		return
	end
	if abs(s.vx) < 0.003 then s.vx = 0 end
	if abs(s.vy) < 0.003 then s.vy = 0 end
	if abs(s.vz) < 0.003 then s.vz = 0 end

	-- Sprinting under water is swimming, and lasts until we stop or leave the water.
	s.swimming = input.sprint and not s.flying and wetAt(world, s, if s.swimming then 0.1 else s.height * 0.9)
	local height = if s.flying then STAND elseif input.crawl or s.swimming then CRAWL elseif input.sneak then SNEAK else STAND
	-- Without room to stand we duck, and without room for that we crawl.
	if height > CRAWL and not room(world, s, height) then
		if height > SNEAK and room(world, s, SNEAK) then
			height = SNEAK
		elseif room(world, s, CRAWL) then
			height = CRAWL
		else
			height = s.height -- inside a block, such as sand that fell on us
		end
	end
	s.height = height
	tall = height
	local slow = not s.flying and not s.swimming and (input.sneak or height < STAND)
	local sprint = input.sprint and not slow
	local scale = if slow then 0.294 else 0.98
	local ix, iz = input.mx * scale, input.mz * scale
	local fluid = touching(world, s, VoxelWorld.FLUID, min(1.2, height))
	s.inFluid = fluid

	if s.flying then
		local speed = if sprint then 0.1 else 0.05
		s.vx += ix * speed
		s.vz += iz * speed
		s.vy += (if input.jump then 0.15 else 0) - (if input.sneak then 0.15 else 0)
		move(world, s, input)
		s.vx *= 0.91
		s.vz *= 0.91
		s.vy *= 0.6
		if s.ground then
			s.flying = false
		end
	elseif fluid then
		current(world, s)
		s.vx += ix * 0.02
		s.vz += iz * 0.02
		if s.swimming then
			local rise = input.rise or 0
			if rise <= 0 or input.jump or wetAt(world, s, 0.9) then
				s.vy += (rise - s.vy) * (if rise < -0.2 then 0.085 else 0.06)
			end
		end
		if input.jump then
			s.vy += 0.04
		elseif input.sneak then
			s.vy -= 0.04
		end
		move(world, s, input)
		if s.blocked and input.jump then
			s.vy = 0.3 -- climb out at the shore
		end
		local drag = if sprint then 0.9 else 0.8
		s.vx *= drag
		s.vz *= drag
		s.vy = s.vy * 0.8 - (if s.swimming then 0 else 0.02)
	else
		local friction = if s.ground then 0.546 else 0.91
		if input.jump and s.ground then
			s.vy = 0.42
			if sprint then
				s.vx += input.mx * 0.2
				s.vz += input.mz * 0.2
			end
		end
		local speed = if s.ground then (if sprint then 0.13 else 0.1) else (if sprint then 0.026 else 0.02)
		s.vx += ix * speed
		s.vz += iz * speed
		local climbing = touching(world, s, VoxelWorld.CLIMB, 0)
		if climbing then
			s.vx = math.clamp(s.vx, -0.15, 0.15)
			s.vz = math.clamp(s.vz, -0.15, 0.15)
			s.vy = max(s.vy, if input.sneak then 0 else -0.15)
		end
		move(world, s, input)
		if climbing and (s.blocked or input.jump) then
			s.vy = 0.2
		end
		s.vy = (s.vy - 0.08) * 0.98
		s.vx *= friction
		s.vz *= friction
	end
end

return Physics

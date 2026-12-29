--!strict
--!optimize 2
-- Merges the visible blocks of a 16x16x16 section into as few boxes as possible.
local VoxelWorld = require("./VoxelWorld")
local Fluids = require("./Fluids")

local Mesher = {}

export type Cuboid = { x: number, y: number, z: number, sx: number, sy: number, sz: number, kind: number }
export type Special = { x: number, y: number, z: number, kind: number, sx: number, sz: number }
-- A box of water. open: which sides can be seen, one bit each, in the order east, west, up, down, south, north.
export type Sheet = { x: number, y: number, z: number, sx: number, sy: number, sz: number, kind: number, open: number }
-- A sloping surface. The heights are those of its corners: at low x and z, high x, high z, and both high.
-- fx, fz: which way it runs. open: the sides that can be seen, as above.
export type Slope = { x: number, y: number, z: number, sx: number, sz: number, kind: number, a: number, b: number, c: number, d: number, fx: number, fz: number, open: number }

-- The height of the ground in every block column, ignoring trees. A cave far below it cannot be seen.
function Mesher.ground(world: VoxelWorld.World, column: VoxelWorld.Column): { number }
	local out = table.create(256, -math.huge)
	local ground: { [number]: boolean } = {}
	local order: { number } = {}
	for sy in column.sections do
		table.insert(order, sy)
	end
	table.sort(order, function(a: number, b: number)
		return a > b
	end)
	local left = 256
	for _, sy in order do
		local section = column.sections[sy]
		for i = 4095, 0, -1 do
			local at = i % 256 + 1
			if out[at] == -math.huge then
				local id = buffer.readu16(section, i * 2)
				if id == 0 then
					continue
				end
				local solid = ground[id]
				if solid == nil then
					local name = if world.kinds[id] then world.kinds[id].n else ""
					solid = id == 1 or (world:has(id, VoxelWorld.OPAQUE) and not string.find(name, "Lea[fv]") and not string.find(name, "Log$"))
					ground[id] = solid
				end
				if solid then
					out[at] = sy * 16 + i // 256
					left -= 1
				end
			end
		end
		if left == 0 then
			break
		end
	end
	return out
end

local STEPS = { { 1, 0, 0 }, { -1, 0, 0 }, { 0, 1, 0 }, { 0, -1, 0 }, { 0, 0, 1 }, { 0, 0, -1 } }
local STILL = Fluids.STILL

-- Water and lava are drawn only where they can be seen: the surface, and the sides of falls. Still water
-- becomes wide flat sheets, running water a slope for every block.
-- far: only the surface of water, and all of it flat.
function Mesher.water(world: VoxelWorld.World, section: buffer, bx: number, by: number, bz: number, floorAt: { number }?, far: boolean): ({ Sheet }, { Slope })
	local out: { Sheet } = {}
	local slopes: { Slope } = {}
	local slopeAt: { [number]: Slope } = {}
	local read = buffer.readu16
	local waters: { [number]: number } = {}
	local walls: { [number]: boolean } = {}
	local function water(id: number): number
		local known = waters[id]
		if not known then
			known = world:waterIn(id)
			if known == 0 and not far and world:has(id, VoxelWorld.FLUID) then
				known = id
			end
			waters[id] = known
			walls[id] = world:has(id, VoxelWorld.OPAQUE)
		end
		return known
	end
	local function at(x: number, y: number, z: number): number?
		if x >= 0 and x < 16 and y >= 0 and y < 16 and z >= 0 and z < 16 then
			return read(section, (y * 256 + z * 16 + x) * 2)
		end
		return world:get(bx + x, by + y, bz + z)
	end
	-- How high the water of a block stands: full below more water or a ceiling.
	local function level(id: number, x: number, y: number, z: number): number
		local over = at(x, y + 1, z)
		if over and (water(over) ~= 0 or walls[over]) then
			return 1
		end
		return math.min(world:depth(id), STILL)
	end
	local heights: { [number]: number } = {} -- of the blocks around the one looked at, by fluid
	local function stands(fluid: number, x: number, y: number, z: number): number
		local key = ((y * 18 + z + 1) * 18 + x + 1) * 2 + fluid
		local known = heights[key]
		if not known then
			known = Fluids.height(world, fluid, bx + x, by + y, bz + z)
			heights[key] = known
		end
		return known
	end

	-- What is seen of each block of water: its kind, its height, and one bit for every open side.
	local seen: buffer? = nil
	for i = 0, 4095 do
		local id = read(section, i * 2)
		if id <= 1 then
			continue
		end
		local kind = water(id)
		if kind == 0 or (floorAt and by + i // 256 < floorAt[i % 256 + 1]) then
			continue
		end
		local x, z, y = i % 16, i // 16 % 16, i // 256
		local mine, open = -1, 0
		for face = if far then 3 else 1, if far then 3 else 6 do
			local step = STEPS[face]
			local nx, ny, nz = x + step[1], y + step[2], z + step[3]
			local other = at(nx, ny, nz)
			if other == nil or other == 1 then
				continue
			end
			local wet = water(other) ~= 0
			-- The corners of fluids always meet, so there is never a side between them.
			if walls[other] or wet then
				continue
			end
			open += bit32.lshift(1, face - 1)
		end
		if not far and bit32.btest(open, 4) then
			local fluid = Fluids.of(world, id)
			local own = stands(fluid, x, y, z)
			local w, e, n, s = stands(fluid, x - 1, y, z), stands(fluid, x + 1, y, z), stands(fluid, x, y, z - 1), stands(fluid, x, y, z + 1)
			local a = Fluids.corner(own, w, n, stands(fluid, x - 1, y, z - 1))
			local b = Fluids.corner(own, e, n, stands(fluid, x + 1, y, z - 1))
			local c = Fluids.corner(own, w, s, stands(fluid, x - 1, y, z + 1))
			local d = Fluids.corner(own, e, s, stands(fluid, x + 1, y, z + 1))
			if math.max(a, b, c, d) - math.min(a, b, c, d) > 0.004 then
				local fx, fz = Fluids.flow(world, bx + x, by + y, bz + z)
				local slope: Slope = { x = x, y = y, z = z, sx = 1, sz = 1, kind = kind, a = a, b = b, c = c, d = d, fx = fx, fz = fz, open = bit32.band(open, 51) }
				slopeAt[i] = slope
				table.insert(slopes, slope)
				continue
			end
			mine = a
		end
		if open ~= 0 then
			if mine < 0 then
				mine = level(id, x, y, z)
			end
			local list = seen or buffer.create(16384)
			seen = list
			buffer.writeu32(list, i * 4, kind * 16384 + math.round(mine * 255) * 64 + open)
		end
	end
	-- Slopes side by side that go down the same way become one.
	if #slopes > 1 then
		local kept: { Slope } = {}
		local function alike(p: Slope, q: Slope?): boolean
			return q ~= nil and q.kind == p.kind and q.open == p.open and math.abs(q.a - p.a) + math.abs(q.b - p.b) + math.abs(q.c - p.c) + math.abs(q.d - p.d) < 0.004 and math.abs(q.fx - p.fx) + math.abs(q.fz - p.fz) < 0.01
		end
		for _, s in slopes do
			local i = s.y * 256 + s.z * 16 + s.x
			if slopeAt[i] ~= s then
				continue
			end
			slopeAt[i] = nil :: any
			if math.abs(s.a - s.b) + math.abs(s.c - s.d) < 0.004 and bit32.band(s.open, 3) == 0 then
				while s.x + s.sx < 16 and alike(s, slopeAt[i + s.sx]) do
					slopeAt[i + s.sx] = nil :: any
					s.sx += 1
				end
			elseif math.abs(s.a - s.c) + math.abs(s.b - s.d) < 0.004 and bit32.band(s.open, 48) == 0 then
				while s.z + s.sz < 16 and alike(s, slopeAt[i + s.sz * 16]) do
					slopeAt[i + s.sz * 16] = nil :: any
					s.sz += 1
				end
			end
			table.insert(kept, s)
		end
		slopes = kept
	end
	local left = seen
	if not left then
		return out, slopes
	end
	for i = 0, 4095 do
		local code = buffer.readu32(left, i * 4)
		if code == 0 then
			continue
		end
		-- Blocks that look alike become one box, but never across a side that is open.
		local open, height = code % 64, code // 64 % 256
		local x, z, y = i % 16, i // 16 % 16, i // 256
		local sx, sy, sz = 1, 1, 1
		local function alike(x0: number, y0: number, z0: number): boolean
			for b = y0, y + sy - 1 do
				for c = z0, z + sz - 1 do
					for a = x0, x + sx - 1 do
						if buffer.readu32(left, (b * 256 + c * 16 + a) * 4) ~= code then
							return false
						end
					end
				end
			end
			return true
		end
		if bit32.band(open, 12) == 0 and height == 255 then
			while y + sy < 16 do
				sy += 1
				if not alike(x, y + sy - 1, z) then
					sy -= 1
					break
				end
			end
		end
		if bit32.band(open, 3) == 0 then
			while x + sx < 16 do
				sx += 1
				if not alike(x + sx - 1, y, z) then
					sx -= 1
					break
				end
			end
		end
		if bit32.band(open, 48) == 0 then
			while z + sz < 16 do
				sz += 1
				if not alike(x, y, z + sz - 1) then
					sz -= 1
					break
				end
			end
		end
		for b = y, y + sy - 1 do
			for c = z, z + sz - 1 do
				buffer.fill(left, (b * 256 + c * 16 + x) * 4, 0, sx * 4)
			end
		end
		table.insert(out, { x = x, y = y, z = z, sx = sx, sy = sy - 1 + height / 255, sz = sz, kind = code // 16384, open = open })
	end
	return out, slopes
end

-- odd: which solid blocks get boxes 1, 3, 5... long, because only then a material lines up with the blocks.
-- floorAt: for each of the 256 block columns, the height below which nothing is drawn.
function Mesher.build(world: VoxelWorld.World, section: buffer, bottom: number?, floorAt: { number }?, odd: ((number) -> boolean)?): ({ Cuboid }, { Special })
	local cuboids: { Cuboid } = {}
	local specials: { Special } = {}
	local done = buffer.create(4096)
	local read, readDone, writeDone = buffer.readu16, buffer.readu8, buffer.writeu8

	-- Water and lava are drawn by Mesher.water.
	for i = 0, 4095 do
		local id = read(section, i * 2)
		if id > 1 and world:has(id, VoxelWorld.FLUID) then
			writeDone(done, i, 1)
		end
	end

	-- A box may pass through hidden rock: nobody can see it there, and it saves parts.
	local function fits(id: number, x: number, y: number, z: number, wild: boolean): boolean
		local i = y * 256 + z * 16 + x
		local other = read(section, i * 2)
		return (other == id and readDone(done, i) == 0) or (wild and other == 1)
	end

	local function free(id: number, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, wild: boolean): boolean
		for y = y0, y1 do
			for z = z0, z1 do
				for x = x0, x1 do
					if not fits(id, x, y, z, wild) then
						return false
					end
				end
			end
		end
		return true
	end

	-- Grows a box sideways first, or upwards first for walls.
	local function grow(id: number, x: number, y: number, z: number, wild: boolean, tall: boolean): (number, number, number)
		local sx, sy, sz = 1, 1, 1
		local function up()
			while y + sy < 16 and free(id, x, x + sx - 1, y + sy, y + sy, z, z + sz - 1, wild) do
				sy += 1
			end
		end
		if tall then
			up()
		end
		while x + sx < 16 and free(id, x + sx, x + sx, y, y + sy - 1, z, z, wild) do
			sx += 1
		end
		while z + sz < 16 and free(id, x, x + sx - 1, y, y + sy - 1, z + sz, z + sz, wild) do
			sz += 1
		end
		up()
		return sx, sy, sz
	end

	if floorAt and bottom then
		for i = 0, 4095 do
			if bottom + i // 256 < floorAt[i % 256 + 1] then
				writeDone(done, i, 1)
			end
		end
	end

	-- Slabs, snow and carpets that lie side by side can be one wide box.
	local spreads: { [number]: boolean } = {}
	local function spread(id: number): boolean
		local known = spreads[id]
		if known == nil then
			local boxes = world:shapeBoxes(id)
			local b = boxes[1]
			known = #boxes == 1 and b[1] == 0 and b[3] == 0 and b[4] == 1 and b[6] == 1 and not world:has(id, VoxelWorld.PLANT) and not world:has(id, VoxelWorld.GLOW)
			spreads[id] = known
		end
		return known
	end

	for i = 0, 4095 do
		local id = read(section, i * 2)
		if id <= 1 or readDone(done, i) == 1 then
			continue
		end
		local x, z, y = i % 16, i // 16 % 16, i // 256
		if not world:has(id, VoxelWorld.CUBE) then
			if world.kinds[id] then
				local sx, sz = 1, 1
				if spread(id) then
					while x + sx < 16 and fits(id, x + sx, y, z, false) do
						sx += 1
					end
					while z + sz < 16 and free(id, x, x + sx - 1, y, y, z + sz, z + sz, false) do
						sz += 1
					end
					for b = 0, sz - 1 do
						buffer.fill(done, i + b * 16, 1, sx)
					end
				end
				table.insert(specials, { x = x, y = y, z = z, kind = id, sx = sx, sz = sz })
			end
			continue
		end
		local wild = world:has(id, VoxelWorld.OPAQUE)
		local sx, sy, sz = grow(id, x, y, z, wild, false)
		if wild and sy == 1 or sx * sz <= 2 then
			local tx, ty, tz = grow(id, x, y, z, wild, true)
			if tx * ty * tz > sx * sy * sz then
				sx, sy, sz = tx, ty, tz
			end
		end
		if odd and wild and odd(id) then
			sx, sy, sz = sx - 1 + sx % 2, sy - 1 + sy % 2, sz - 1 + sz % 2
		end
		for c = y, y + sy - 1 do
			for b = z, z + sz - 1 do
				for a = x, x + sx - 1 do
					writeDone(done, c * 256 + b * 16 + a, 1)
				end
			end
		end
		table.insert(cuboids, { x = x, y = y, z = z, sx = sx, sy = sy, sz = sz, kind = id })
	end
	return cuboids, specials
end

-- A simpler version for the distance: every 2x2x2 blocks become one, and small things are left out.
function Mesher.buildFar(world: VoxelWorld.World, section: buffer, bottom: number, floorAt: { number }): { Cuboid }
	local small = buffer.create(1024) -- 8x8x8
	local read, write = buffer.readu16, buffer.writeu16
	local class: { [number]: number } = { [0] = 0, [1] = 1 } -- 0 leave out, 1 hidden rock, 2 draw
	local tally: { [number]: number } = {}
	for at = 0, 511 do
		local x, z, y = at % 8 * 2, at // 8 % 8 * 2, at // 64 * 2
		local best, bestCount, hidden, drawn = 0, 0, 0, 0
		table.clear(tally)
		for part = 0, 7 do
			local id = read(section, ((y + part // 4) * 256 + (z + part // 2 % 2) * 16 + x + part % 2) * 2)
			local c = class[id]
			if not c then
				local volume = 0
				if world:waterIn(id) ~= 0 then
					volume = 0
				elseif world:has(id, VoxelWorld.CUBE) then
					volume = 1
				elseif not world:has(id, VoxelWorld.PLANT) then
					for _, b in world:shapeBoxes(id) do
						volume += (b[4] - b[1]) * (b[5] - b[2]) * (b[6] - b[3])
					end
				end
				c = if volume > 0.4 then 2 else 0
				class[id] = c
			end
			if c == 1 then
				hidden += 1
			elseif c == 2 then
				drawn += 1
				local n = (tally[id] or 0) + 1 + part // 4 * 0.5 -- what is on top matters most
				tally[id] = n
				if n > bestCount then
					best, bestCount = id, n
				end
			end
		end
		if hidden + drawn < 4 then
			best = 0
		elseif drawn == 0 then
			best = 1
		end
		write(small, at * 2, best)
	end
	-- Rock that was hidden can lie open after shrinking. It takes the look of a neighbour.
	for at = 0, 511 do
		if read(small, at * 2) == 1 then
			local x, z, y = at % 8, at // 8 % 8, at // 64
			local open, like = false, 0
			local function see(inside: boolean, to: number)
				if inside then
					local id = read(small, to * 2)
					open = open or id == 0
					if id > 1 and not world:has(id, VoxelWorld.FLUID) then
						like = id
					end
				end
			end
			see(x > 0, at - 1)
			see(x < 7, at + 1)
			see(z > 0, at - 8)
			see(z < 7, at + 8)
			see(y > 0, at - 64)
			see(y < 7, at + 64)
			if open and like > 1 then
				write(small, at * 2, like)
			end
		end
	end
	local done = buffer.create(512)
	for at = 0, 511 do
		local x, z, y = at % 8 * 2, at // 8 % 8 * 2, at // 64 * 2
		if bottom + y + 1 < floorAt[z * 16 + x + 1] then
			buffer.writeu8(done, at, 1)
		end
	end
	local cuboids: { Cuboid } = {}
	for at = 0, 511 do
		local id = read(small, at * 2)
		if id <= 1 or buffer.readu8(done, at) == 1 then
			continue
		end
		local x, z, y = at % 8, at // 8 % 8, at // 64
		local wild = world:has(id, VoxelWorld.OPAQUE)
		local function free(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): boolean
			for b = y0, y1 do
				for c = z0, z1 do
					for a = x0, x1 do
						local i = b * 64 + c * 8 + a
						local other = read(small, i * 2)
						if not ((other == id and buffer.readu8(done, i) == 0) or (wild and other == 1)) then
							return false
						end
					end
				end
			end
			return true
		end
		local sx, sy, sz = 1, 1, 1
		while x + sx < 8 and free(x + sx, x + sx, y, y, z, z) do
			sx += 1
		end
		while z + sz < 8 and free(x, x + sx - 1, y, y, z + sz, z + sz) do
			sz += 1
		end
		while y + sy < 8 and free(x, x + sx - 1, y + sy, y + sy, z, z + sz - 1) do
			sy += 1
		end
		for b = y, y + sy - 1 do
			for c = z, z + sz - 1 do
				buffer.fill(done, b * 64 + c * 8 + x, 1, sx)
			end
		end
		table.insert(cuboids, { x = x * 2, y = y * 2, z = z * 2, sx = sx * 2, sy = sy * 2, sz = sz * 2, kind = id })
	end
	return cuboids
end

return Mesher

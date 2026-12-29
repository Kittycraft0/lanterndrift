--!strict
-- Block storage, section encoding, and ray casting. No Roblox APIs, so it can be tested anywhere.
local VoxelWorld = {}
VoxelWorld.__index = VoxelWorld

VoxelWorld.AIR = 0
VoxelWorld.HIDDEN = 1
VoxelWorld.SOLID = 1
VoxelWorld.OPAQUE = 2
VoxelWorld.FLUID = 4
VoxelWorld.CLIMB = 8
VoxelWorld.GLOW = 16
VoxelWorld.PLANT = 32
VoxelWorld.CUBE = 64
VoxelWorld.WET = 128 -- something that stands in water, such as kelp

export type Box = { number }
export type Kind = { n: string, s: string?, c: string?, m: string?, t: number?, f: number, b: { Box }?, r: { Box }?, x: any,
	w: number?, -- the kind of the water it stands in
	d: number?, -- 1 for water and lava that fall
	l: number?, h: string? } -- how brightly it shines, up to 15, and in which colour
export type Column = { min: number, sections: { [number]: buffer } }
export type Hit = { x: number, y: number, z: number, face: number, distance: number, cx: number, cy: number, cz: number, kind: number }
export type World = typeof(setmetatable({} :: { kinds: { [number]: Kind }, columns: { [number]: Column } }, VoxelWorld))

local FULL: { Box } = { { 0, 0, 0, 1, 1, 1 } }
local PLANT_BOX: { Box } = { { 0.2, 0, 0.2, 0.8, 0.6, 0.8 } }
local NONE: { Box } = {}
local floor = math.floor

-- Face numbers match the server's: 0 down, 1 up, 2 north, 3 south, 4 west, 5 east.
VoxelWorld.FACES = { [0] = { 0, -1, 0 }, { 0, 1, 0 }, { 0, 0, -1 }, { 0, 0, 1 }, { -1, 0, 0 }, { 1, 0, 0 } }

function VoxelWorld.new(): World
	return setmetatable({ kinds = {}, columns = {} }, VoxelWorld)
end

function VoxelWorld.columnKey(cx: number, cz: number): number
	return (cx + 2097152) * 4194304 + (cz + 2097152)
end
local columnKey = VoxelWorld.columnKey

function VoxelWorld.has(self: World, id: number, flag: number): boolean
	local kind = self.kinds[id]
	return kind ~= nil and bit32.band(kind.f, flag) ~= 0
end

function VoxelWorld.collisionBoxes(self: World, id: number): { Box }
	local kind = self.kinds[id]
	if not kind or bit32.band(kind.f, 1) == 0 then
		return NONE
	end
	return kind.b or FULL
end

function VoxelWorld.shapeBoxes(self: World, id: number): { Box }
	local kind = self.kinds[id]
	if not kind or id == 0 then
		return NONE
	end
	return kind.r or (if bit32.band(kind.f, 32) ~= 0 then PLANT_BOX else FULL)
end

-- How high water or lava stands in a block, from 0 to 1.
function VoxelWorld.depth(self: World, id: number): number
	local kind = self.kinds[id]
	if not kind or bit32.band(kind.f, 132) == 0 then
		return 0
	end
	return if bit32.band(kind.f, 4) ~= 0 and kind.r then kind.r[1][5] else 1
end

-- The kind of the water in a block, or 0. Lava is not water: nothing can be seen through it.
function VoxelWorld.waterIn(self: World, id: number): number
	local kind = self.kinds[id]
	if not kind then
		return 0
	elseif bit32.band(kind.f, 128) ~= 0 then
		return kind.w or 0
	end
	return if bit32.band(kind.f, 4) ~= 0 and (kind.t or 0) > 0 then id else 0
end

-- nil means "not loaded".
function VoxelWorld.get(self: World, x: number, y: number, z: number): number?
	local column = self.columns[columnKey(floor(x / 16), floor(z / 16))]
	if not column then
		return nil
	end
	local sy = floor(y / 16)
	if sy < column.min then
		return nil
	end
	local section = column.sections[sy]
	if not section then
		return 0
	end
	return buffer.readu16(section, ((y % 16) * 256 + (z % 16) * 16 + x % 16) * 2)
end

-- Returns true when something actually changed.
function VoxelWorld.set(self: World, x: number, y: number, z: number, id: number): boolean
	local column = self.columns[columnKey(floor(x / 16), floor(z / 16))]
	local sy = floor(y / 16)
	if not column or sy < column.min then
		return false
	end
	local section = column.sections[sy]
	if not section then
		if id == 0 then
			return false
		end
		section = buffer.create(8192)
		column.sections[sy] = section
	end
	local at = ((y % 16) * 256 + (z % 16) * 16 + x % 16) * 2
	if buffer.readu16(section, at) == id then
		return false
	end
	buffer.writeu16(section, at, id)
	return true
end

local DECODE = {}
do
	local alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
	for i = 1, 64 do
		DECODE[string.byte(alphabet, i)] = i - 1
	end
end

local function fromBase64(text: string): buffer
	local length = #text
	local pad = if string.sub(text, -2) == "==" then 2 elseif string.sub(text, -1) == "=" then 1 else 0
	local out = buffer.create(length // 4 * 3)
	local at = 0
	for i = 1, length, 4 do
		local a, b, c, d = string.byte(text, i, i + 3)
		local n = DECODE[a] * 262144 + DECODE[b] * 4096 + (DECODE[c] or 0) * 64 + (DECODE[d] or 0)
		buffer.writeu8(out, at, n // 65536)
		buffer.writeu8(out, at + 1, n // 256 % 256)
		buffer.writeu8(out, at + 2, n % 256)
		at += 3
	end
	if pad == 0 then
		return out
	end
	local trimmed = buffer.create(at - pad)
	buffer.copy(trimmed, 0, out, 0, at - pad)
	return trimmed
end

-- Run-length pairs (kind u16, count u16), as base64 text from the bridge or a raw buffer.
VoxelWorld.fromBase64 = fromBase64

function VoxelWorld.decodeSection(data: string | buffer): buffer
	local runs: buffer = if type(data) == "string" then fromBase64(data) else data
	local out = buffer.create(8192)
	local at = 0
	for i = 0, buffer.len(runs) - 4, 4 do
		local id = buffer.readu16(runs, i)
		local count = math.min(buffer.readu16(runs, i + 2), 4096 - at)
		if id ~= 0 then
			for j = at, at + count - 1 do
				buffer.writeu16(out, j * 2, id)
			end
		end
		at += count
	end
	return out
end

-- An opaque cube with six opaque neighbours can never be seen, so it is sent as HIDDEN.
function VoxelWorld.visibleKind(self: World, x: number, y: number, z: number): number
	local id = self:get(x, y, z) or 1
	if not self:has(id, 2) then
		return id
	end
	for face = 0, 5 do
		local d = VoxelWorld.FACES[face]
		if not self:has(self:get(x + d[1], y + d[2], z + d[3]) or 1, 2) then
			return id
		end
	end
	return 1
end

function VoxelWorld.encodeSection(self: World, cx: number, sy: number, cz: number): buffer?
	local column = self.columns[columnKey(cx, cz)]
	if not column or not column.sections[sy] then
		return nil
	end
	local runs: { number } = {}
	local last, count = -1, 0
	for y = sy * 16, sy * 16 + 15 do
		for z = cz * 16, cz * 16 + 15 do
			for x = cx * 16, cx * 16 + 15 do
				local id = self:visibleKind(x, y, z)
				if id == last then
					count += 1
				else
					if count > 0 then
						table.insert(runs, last)
						table.insert(runs, count)
					end
					last, count = id, 1
				end
			end
		end
	end
	table.insert(runs, last)
	table.insert(runs, count)
	local out = buffer.create(#runs * 2)
	for i, value in runs do
		buffer.writeu16(out, (i - 1) * 2, value)
	end
	return out
end

-- Distance along the ray to a box, and the face it enters through.
function VoxelWorld.rayBox(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): (number?, number)
	local near, far, face = -math.huge, math.huge, 1
	local function axis(o: number, d: number, low: number, high: number, lowFace: number, highFace: number): boolean
		if math.abs(d) < 1e-9 then
			return o >= low and o <= high
		end
		local a, b = (low - o) / d, (high - o) / d
		local entering = lowFace
		if a > b then
			a, b, entering = b, a, highFace
		end
		if a > near then
			near, face = a, entering
		end
		far = math.min(far, b)
		return near <= far
	end
	if axis(ox, dx, x0, x1, 4, 5) and axis(oy, dy, y0, y1, 0, 1) and axis(oz, dz, z0, z1, 2, 3) and far >= 0 then
		return math.max(near, 0), face
	end
	return nil, 1
end

function VoxelWorld.raycast(self: World, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, reach: number): Hit?
	local x, y, z = floor(ox), floor(oy), floor(oz)
	local sx, sy, sz = if dx > 0 then 1 else -1, if dy > 0 then 1 else -1, if dz > 0 then 1 else -1
	local function first(o: number, d: number, cell: number): (number, number)
		if d == 0 then
			return math.huge, math.huge
		end
		return ((if d > 0 then cell + 1 else cell) - o) / d, math.abs(1 / d)
	end
	local tx, stepX = first(ox, dx, x)
	local ty, stepY = first(oy, dy, y)
	local tz, stepZ = first(oz, dz, z)
	local travelled = 0
	while travelled <= reach do
		local id = self:get(x, y, z)
		if id and id ~= 0 and not self:has(id, 4) then
			local best: Hit? = nil
			for _, b in self:shapeBoxes(id) do
				local t, face = VoxelWorld.rayBox(ox, oy, oz, dx, dy, dz, x + b[1], y + b[2], z + b[3], x + b[4], y + b[5], z + b[6])
				if t and t <= reach and (not best or t < best.distance) then
					best = { x = x, y = y, z = z, face = face, distance = t, kind = id, cx = ox + dx * t - x, cy = oy + dy * t - y, cz = oz + dz * t - z }
				end
			end
			if best then
				return best
			end
		end
		if tx <= ty and tx <= tz then
			travelled = tx
			tx += stepX
			x += sx
		elseif ty <= tz then
			travelled = ty
			ty += stepY
			y += sy
		else
			travelled = tz
			tz += stepZ
			z += sz
		end
	end
	return nil
end

return VoxelWorld

--!strict
--!optimize 2
-- Turns a tile of far land (bridge/src/horizon-reader.js) into as few flat faces as possible.
-- A tile has 16x16 cells of 4, 8 or 16 blocks. Each cell is a pillar with a flat top.
local FarMesher = {}

FarMesher.SIDE = 16
FarMesher.UP = 512 -- added to every height; 0 means that nothing is known there
local SIDE, UP = FarMesher.SIDE, FarMesher.UP
local ROW = SIDE + 2

-- dir: 0 up, 1 east, 2 west, 3 south, 4 north. The corners are in blocks, from the corner of the tile;
-- y is the real height. look: which block of the tile's list it shows.
export type Face = { dir: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, look: number }

function FarMesher.cell(level: number): number
	return 4 * 2 ^ level
end

-- covered: whether the near world is drawn at a cell, so that nothing is drawn here.
function FarMesher.build(data: buffer, level: number, covered: ((x: number, z: number) -> boolean)?): { Face }
	local size = FarMesher.cell(level)
	local faces: { Face } = {}
	local height, open = table.create(SIDE * SIDE, 0), 0
	local hidden: { [number]: boolean } = {}
	for z = 0, SIDE - 1 do
		for x = 0, SIDE - 1 do
			local h = buffer.readu16(data, ((z + 1) * ROW + x + 1) * 2)
			if covered and h > 0 and covered(x, z) then
				hidden[z * SIDE + x] = true
				h = 0
			end
			height[z * SIDE + x + 1] = h
			if h > 0 then
				open += 1
			end
		end
	end
	if open == 0 then
		return faces
	end
	local function top(i: number): number
		return buffer.readu8(data, ROW * ROW * 2 + i * 2)
	end
	local function side(i: number): number
		return buffer.readu8(data, ROW * ROW * 2 + i * 2 + 1)
	end

	-- The tops, joined where height and look are the same.
	local done = buffer.create(SIDE * SIDE)
	for z = 0, SIDE - 1 do
		for x = 0, SIDE - 1 do
			local i = z * SIDE + x
			local h = height[i + 1]
			if h == 0 or buffer.readu8(done, i) == 1 then
				continue
			end
			local look = top(i)
			local function same(j: number): boolean
				return height[j + 1] == h and buffer.readu8(done, j) == 0 and top(j) == look
			end
			local wide, long = 1, 1
			while x + wide < SIDE and same(i + wide) do
				wide += 1
			end
			while z + long < SIDE do
				local whole = true
				for a = 0, wide - 1 do
					if not same(i + long * SIDE + a) then
						whole = false
						break
					end
				end
				if not whole then
					break
				end
				long += 1
			end
			for b = 0, long - 1 do
				buffer.fill(done, i + b * SIDE, 1, wide)
			end
			table.insert(faces, { dir = 0, x0 = x * size, y0 = h - UP, z0 = z * size, x1 = (x + wide) * size, y1 = h - UP, z1 = (z + long) * size, look = look })
		end
	end

	-- The sides, down to the next cell. Where another tile or the near world begins they go a bit
	-- deeper, so that no gap shows.
	local function low(x: number, z: number, h: number): number
		if x >= 0 and z >= 0 and x < SIDE and z < SIDE then
			if hidden[z * SIDE + x] then
				return h - 12
			end
			local next = height[z * SIDE + x + 1]
			return if next == 0 then h - 4 * size else next
		end
		local next = buffer.readu16(data, ((z + 1) * ROW + x + 1) * 2)
		return if next == 0 then h - 4 * size else math.min(next, h) - size
	end
	for dir = 1, 4 do
		local dx, dz = if dir == 1 then 1 elseif dir == 2 then -1 else 0, if dir == 3 then 1 elseif dir == 4 then -1 else 0
		for line = 0, SIDE - 1 do
			local from, h, bottom, look = 0, 0, 0, 0 -- the wall being made longer; h 0 means none
			for along = 0, SIDE do
				local h2, bottom2, look2 = 0, 0, 0
				if along < SIDE then
					local x, z = if dx ~= 0 then line else along, if dx ~= 0 then along else line
					local i = z * SIDE + x
					h2 = height[i + 1]
					if h2 > 0 then
						bottom2 = math.max(low(x + dx, z + dz, h2), 1)
						look2 = side(i)
						if bottom2 >= h2 then
							h2 = 0
						end
					end
				end
				if h > 0 and (h2 ~= h or bottom2 ~= bottom or look2 ~= look) then
					local at = (line + (if dir == 1 or dir == 3 then 1 else 0)) * size
					if dx ~= 0 then
						table.insert(faces, { dir = dir, x0 = at, y0 = bottom - UP, z0 = from * size, x1 = at, y1 = h - UP, z1 = along * size, look = look })
					else
						table.insert(faces, { dir = dir, x0 = from * size, y0 = bottom - UP, z0 = at, x1 = along * size, y1 = h - UP, z1 = at, look = look })
					end
					h = 0
				end
				if h == 0 and h2 > 0 then
					from, h, bottom, look = along, h2, bottom2, look2
				end
			end
		end
	end
	return faces
end

return FarMesher

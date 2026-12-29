--!strict
-- Draws the world as parts. Blocks are 3 studs wide.
-- Only the chunks around the player are drawn in full. Further chunks are simplified, deep rock below
-- them is left out, and chunks out of range are removed. The range follows the frame rate.
local Workspace = game:GetService("Workspace")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local VoxelWorld = require(ReplicatedStorage.Shared.VoxelWorld)
local Mesher = require(ReplicatedStorage.Shared.Mesher)
local Textures = require(ReplicatedStorage.Shared.Textures)
local MaterialService = game:GetService("MaterialService")
local ContentProvider = game:GetService("ContentProvider")

local Renderer = {}

Renderer.BLOCK = 3
local BLOCK = Renderer.BLOCK
local farthest, NEAREST = 6, 2 -- chunks drawn in each direction
local LIGHTS = 6 -- at most this many lamps per section really shine
-- How a column is drawn.
local FULL, TRIMMED, SIMPLE, SIMPLE_DEEP = 1, 2, 3, 4

type Look = { colour: Color3, material: Enum.Material, transparency: number, glow: boolean, plant: boolean,
	base: string?, -- the picture on most sides
	sides: { string }?, -- all six, when they differ
	clear: boolean, -- has see-through pixels
	noisy: boolean, -- looks the same when its picture is moved by half a block
	water: boolean, -- only its surface is drawn
	variant: string, form: string, -- how blocks that are no cubes are drawn: "cross", "flat" or "box"
}
local FACE = { Enum.NormalId.Right, Enum.NormalId.Left, Enum.NormalId.Top, Enum.NormalId.Bottom, Enum.NormalId.Back, Enum.NormalId.Front }
local STEP = { { 1, 0, 0 }, { -1, 0, 0 }, { 0, 1, 0 }, { 0, -1, 0 }, { 0, 0, 1 }, { 0, 0, -1 } }

local world: VoxelWorld.World = VoxelWorld.new()
local folder = Instance.new("Folder")
folder.Name = "Terrain blocks"
folder.Parent = Workspace

local looks: { [number]: Look } = {}
type Drawing = { folder: Folder, parts: { Part }, kinds: { number }, shadows: { boolean }, marks: { string }, lights: { PointLight },
	waves: { Part } } -- the surface of water, which moves
local drawn: { [string]: Drawing } = {}
local waiting: { [string]: { number } } = {}
local order: { string } = {} -- what is waiting, nearest last
local unsorted = false
local urgent: { [string]: { number } } = {}
local levels: { [number]: number } = {} -- how each column is drawn; none means out of range
local grounds: { [number]: { number } } = {}
-- What the drawing is arranged around.
local here = { cx = 0, cz = 0, under = false, deep = false, radius = 4 }
-- Roblox positions lose precision far from zero, so everything is drawn relative to this.
local origin = { x = 0, y = 0, z = 0 }

function Renderer.world(): VoxelWorld.World
	return world
end

function Renderer.toStuds(x: number, y: number, z: number): Vector3
	return Vector3.new((x - origin.x) * BLOCK, (y - origin.y) * BLOCK, (z - origin.z) * BLOCK)
end

-- Materials that show a picture once per block cost no extra parts. Scripts may not make them, so
-- build.mjs saves one for every picture in the place itself. A block has its average colour until its
-- picture has loaded.
local PICTURED = Enum.Material.Concrete -- what those materials are based on
local loaded: { [string]: boolean } = {} -- false while it is still on its way
local wanted: { string } = {}
local arrived: { [string]: boolean } = {}
local loading = false
local function fetch(material: string, asset: string)
	loaded[material] = false
	table.insert(wanted, material .. " " .. asset)
	if loading then
		return
	end
	loading = true
	task.spawn(function()
		task.wait()
		local tries: { [string]: number } = {}
		while #wanted > 0 do
			local list: { string }, names: { [string]: { string } } = {}, {}
			for _ = 1, math.min(#wanted, 24) do
				local pair = string.split(table.remove(wanted, 1) :: string, " ")
				-- Two materials can have the same picture.
				if not names[pair[2]] then
					names[pair[2]] = {}
					table.insert(list, pair[2])
				end
				table.insert(names[pair[2]], pair[1])
			end
			local ok, problem = pcall(function()
				ContentProvider:PreloadAsync(list, function(id: string, status: Enum.AssetFetchStatus)
					if status == Enum.AssetFetchStatus.Success then
						for _, name in names[id] or {} do
							loaded[name] = true
							arrived[name] = true
						end
					end
				end)
			end)
			if not ok then
				warn("Pictures could not be loaded: " .. tostring(problem))
			end
			-- What did not come is asked for again, a little later each time.
			local missed = 0
			for id, materials in names do
				if not loaded[materials[1]] and (tries[id] or 0) < 5 then
					tries[id] = (tries[id] or 0) + 1
					missed += 1
					for _, name in materials do
						table.insert(wanted, name .. " " .. id)
					end
				end
			end
			if missed > 0 and #wanted <= 24 then
				task.wait(2)
			end
		end
		loading = false
	end)
end

local function variantFor(name: string): string
	local material, asset = Textures.material(name), Textures.asset(name)
	if not material or not asset or not MaterialService:FindFirstChild(material) then
		return ""
	end
	if loaded[material] == nil then
		fetch(material, asset)
	end
	return material
end

local function paint(part: Part, style: Look)
	local ready = style.variant ~= "" and loaded[style.variant] == true
	-- The picture has its own colours, so the part under it is white.
	part.Color = if ready then Color3.new(1, 1, 1) else style.colour
	part.Material = if ready then PICTURED else style.material
	part.MaterialVariant = if ready then style.variant else ""
end

-- Small and flat things are drawn as pictures standing or lying in the block, others as boxes.
local function formOf(id: number, clear: boolean): string
	if world:has(id, VoxelWorld.PLANT) then
		return "cross"
	end
	local boxes = world:shapeBoxes(id)
	if clear and #boxes == 1 then
		local b = boxes[1]
		if b[5] - b[2] < 0.2 and b[4] - b[1] > 0.5 then
			return "flat"
		elseif b[4] - b[1] < 0.5 and b[6] - b[3] < 0.5 then
			return "cross"
		end
	end
	return "box"
end

local PATTERNED = { "brick", "planks", "log", "polished", "chiseled", "cut_", "smooth", "tile", "pillar", "glazed", "smithing" }
local NOISY = { "dirt", "stone", "deepslate", "granite", "diorite", "andesite", "tuff", "gravel", "sand", "leaves", "grass", "podzol", "mycelium", "moss", "netherrack", "nylium", "clay", "snow", "ice",
	"concrete", "terracotta", "wool", "basalt", "mud", "bedrock", "lava", "calcite", "obsidian", "soul", "farmland", "ore", "roots", "sculk", "magma" }
local function isNoisy(name: string?): boolean
	if not name then
		return true
	end
	for _, word in PATTERNED do
		if string.find(name, word, 1, true) then
			return false
		end
	end
	for _, word in NOISY do
		if string.find(name, word, 1, true) then
			return true
		end
	end
	return false
end

local function look(id: number): Look
	local known = looks[id]
	if known then
		return known
	end
	local kind = world.kinds[id]
	local ok, material = pcall(function()
		return (Enum.Material :: any)[kind.m]
	end)
	local base, sides = Textures.sides(kind.x)
	local has = base ~= nil and Textures.asset(base) ~= nil
	local average = if base then Textures.colour(base) else nil
	if average then
		material = Enum.Material.SmoothPlastic
	end
	local water = has and world:has(id, VoxelWorld.FLUID) and (kind.t or 0) > 0
	if (kind.t or 0) > 0 and ok and material == Enum.Material.Glass then
		material = Enum.Material.SmoothPlastic -- nothing see-through can be seen behind Roblox's glass
	end
	local clear = water or base ~= nil and has and Textures.isClear(base)
	local made: Look = {
		base = if has then base else nil,
		sides = if has then sides else nil,
		clear = clear,
		water = water,
		noisy = isNoisy(base),
		variant = if base and not clear then variantFor(base) else "",
		form = formOf(id, clear),
		colour = Color3.fromHex(average or kind.c or "8580a0"),
		material = if ok or average then material else Enum.Material.SmoothPlastic,
		transparency = kind.t or 0,
		glow = world:has(id, VoxelWorld.GLOW),
		plant = world:has(id, VoxelWorld.PLANT),
	}
	looks[id] = made
	return made
end

-- A large section is drawn over several frames. This is the one that is not finished yet.
local job: { key: string, thread: thread }? = nil
local deadline = 0

local function erase(key: string)
	if job and job.key == key and coroutine.status(job.thread) == "suspended" then
		coroutine.close(job.thread)
		job = nil
	end
	local drawing = drawn[key]
	if drawing then
		drawn[key] = nil
		drawing.folder:Destroy()
	end
end

local function groundOf(cx: number, cz: number): { number }?
	local key = VoxelWorld.columnKey(cx, cz)
	local known = grounds[key]
	local column = world.columns[key]
	if not known and column then
		known = Mesher.ground(world, column)
		grounds[key] = known
	end
	return known
end

-- Below these heights nothing is drawn, as nobody can see it from above.
local floorsOf = { key = "", list = {} :: { number } } -- the last answer, as sections of a column come together
local function floors(cx: number, cz: number, depth: number): { number }
	local name = `{cx},{cz},{depth}`
	if floorsOf.key == name then
		return floorsOf.list
	end
	local result = table.create(256, 0)
	local near: { { number } } = {}
	for dz = -1, 1 do
		for dx = -1, 1 do
			local ground: { number } = groundOf(cx + dx, cz + dz) or table.create(0, 0)
			table.insert(near, ground)
		end
	end
	for z = 0, 15 do
		for x = 0, 15 do
			local low = math.huge
			for dz = -3, 3, 3 do
				for dx = -3, 3, 3 do
					local ax, az = x + dx, z + dz
					local ground = near[(az // 16 + 1) * 3 + ax // 16 + 2]
					low = math.min(low, ground[az % 16 * 16 + ax % 16 + 1] or math.huge)
				end
			end
			result[z * 16 + x + 1] = low - depth
		end
	end
	floorsOf.key, floorsOf.list = name, result
	return result
end

local NOTHING = table.create(256, -math.huge)

local function draw(key: string, at: { number })
	local columnKey = VoxelWorld.columnKey(at[1], at[3])
	local column = world.columns[columnKey]
	local section = column and column.sections[at[2]]
	local level = levels[columnKey]
	if not section or not level then
		erase(key)
		return
	end
	local bx, by, bz = at[1] * 16, at[2] * 16, at[3] * 16
	local cuboids: { Mesher.Cuboid }, specials: { Mesher.Special }
	local floorAt = if level == FULL then nil elseif level == SIMPLE_DEEP then NOTHING else floors(at[1], at[3], if level == SIMPLE then 5 else 7)
	local sheets = Mesher.water(world, section, bx, by, bz, floorAt, level >= SIMPLE)
	if level >= SIMPLE then
		cuboids, specials = Mesher.buildFar(world, section, by, floorAt or NOTHING), {}
	else
		cuboids, specials = Mesher.build(world, section, column.sections[at[2] + 1], by, floorAt, function(id: number): boolean
			return not look(id).noisy
		end)
	end
	if #cuboids + #specials + #sheets == 0 then
		erase(key)
		return
	end

	-- A section that changed keeps its parts, and only those that differ are touched.
	local old = drawn[key]
	local drawing: Drawing = old or { folder = Instance.new("Folder"), parts = {}, kinds = {}, shadows = {}, marks = {}, lights = {}, waves = {} }
	local parts, kinds, shadows = drawing.parts, drawing.kinds, drawing.shadows
	if not old then
		drawing.folder.Name = key
		drawing.folder.Parent = folder
		drawn[key] = drawing
	end
	for _, light in drawing.lights do
		light:Destroy()
	end
	table.clear(drawing.lights)
	local count = 0
	local function put(id: number, size: Vector3, frame: CFrame): Part
		if count % 16 == 15 and os.clock() > deadline then
			coroutine.yield()
		end
		count += 1
		local style = look(id)
		local part = parts[count]
		local fresh = part == nil
		if fresh then
			part = Instance.new("Part")
			part.Anchored = true
			part.CanCollide = false
			part.CanQuery = false
			part.CanTouch = false
			part.TopSurface = Enum.SurfaceType.Smooth
			part.BottomSurface = Enum.SurfaceType.Smooth
			parts[count] = part
		end
		if fresh or part.Size ~= size then
			part.Size = size
		end
		if fresh or part.CFrame ~= frame then
			part.CFrame = frame
		end
		if kinds[count] ~= id then
			kinds[count] = id
			paint(part, style)
			part.Transparency = if not style.clear then style.transparency elseif level < SIMPLE or style.water then 1 else 0.5
		end
		local shadow = level < SIMPLE and style.transparency == 0 and not style.clear and not style.glow and not style.plant and size.X * size.Y * size.Z > 5
		if shadows[count] ~= shadow then
			shadows[count] = shadow
			part.CastShadow = shadow
		end
		if fresh then
			part.Parent = drawing.folder
		end
		return part
	end

	-- Puts pictures on some sides of a part. `mark` says which, so an unchanged part keeps them.
	local function dress(part: Part, mark: string, put: () -> ())
		local marks = drawing.marks
		if marks[count] ~= mark then
			if marks[count] and marks[count] ~= "" then
				part:ClearAllChildren()
			end
			marks[count] = mark
			if mark ~= "" then
				put()
			end
		end
	end
	local function stick(part: Part, side: number, name: string, u: number?, v: number?, see: number?)
		local asset = Textures.asset(name)
		if asset then
			local picture = Instance.new(if u then "Texture" else "Decal") :: Decal
			picture.Face = FACE[side]
			picture.Texture = asset
			picture.ResampleMode = Enum.ResamplerMode.Pixelated
			picture.Transparency = see or 0
			if u then
				local tiled = picture :: Texture
				tiled.StudsPerTileU, tiled.StudsPerTileV = BLOCK, BLOCK
				tiled.OffsetStudsU, tiled.OffsetStudsV = u * BLOCK, (v or 0) * BLOCK
			end
			picture.Parent = part
		end
	end
	local function shine(id: number, part: Part)
		if look(id).glow and #drawing.lights < LIGHTS then
			local light = Instance.new("PointLight")
			light.Color = Color3.fromHex(world.kinds[id].c or "ffc977")
			light.Range = 22
			light.Brightness = 1.1
			light.Parent = part
			table.insert(drawing.lights, light)
		end
	end
	-- A material starts in the middle of a side. That fits the blocks when the middle of the side is the
	-- middle of a block. Boxes near the player are made to fit; other shapes get their picture separately.
	local function fits(side: number, x: number, y: number, z: number): boolean
		return (side <= 2 or x % 1 == 0.5) and (side == 3 or side == 4 or y % 1 == 0.5) and (side >= 5 or z % 1 == 0.5)
	end
	-- Whether solid blocks cover a whole side of a box.
	local function covered(c: Mesher.Cuboid, side: number): boolean
		local s = STEP[side]
		local x0, x1, y0, y1, z0, z1 = c.x, c.x + c.sx - 1, c.y, c.y + c.sy - 1, c.z, c.z + c.sz - 1
		if s[1] ~= 0 then
			x0 = if s[1] > 0 then x1 + 1 else x0 - 1
			x1 = x0
		elseif s[2] ~= 0 then
			y0 = if s[2] > 0 then y1 + 1 else y0 - 1
			y1 = y0
		else
			z0 = if s[3] > 0 then z1 + 1 else z0 - 1
			z1 = z0
		end
		for y = y0, y1 do
			for z = z0, z1 do
				for x = x0, x1 do
					local id = world:get(bx + x, by + y, bz + z)
					if id and id ~= 1 and not world:has(id, VoxelWorld.OPAQUE) and id ~= c.kind then
						return false
					end
				end
			end
		end
		return true
	end

	for _, c in cuboids do
		local style = look(c.kind)
		local mark = ""
		if level < SIMPLE and style.base then
			for side = 1, 6 do
				local name = if style.sides then style.sides[side] else style.base
				if (style.clear or name ~= style.base) and not covered(c, side) then
					mark ..= side
				end
			end
			if mark ~= "" then
				mark = `{c.kind}:{mark}`
			end
		end
		local centre = Renderer.toStuds(bx + c.x + c.sx / 2, by + c.y + c.sy / 2, bz + c.z + c.sz / 2)
		put(c.kind, Vector3.new(c.sx, c.sy, c.sz) * BLOCK, CFrame.new(centre))
		dress(parts[count], mark, function()
			local sides = style.sides
			for digit in string.gmatch(string.match(mark, ":(%d+)") or "", "%d") do
				local side = tonumber(digit) :: number
				stick(parts[count], side, if sides then sides[side] else style.base :: string, 0, 0)
			end
		end)
	end
	for _, s in specials do
		local x, y, z = bx + s.x, by + s.y, bz + s.z
		local style = look(s.kind)
		if style.form == "cross" and style.clear then
			local ox, oy, oz = 0, 0, 0
			if not style.plant then -- a torch on a wall is not in the middle
				local b = world:shapeBoxes(s.kind)[1]
				ox, oy, oz = (b[1] + b[4]) / 2 - 0.5, b[2], (b[3] + b[6]) / 2 - 0.5
			end
			local middle = CFrame.new(Renderer.toStuds(x + 0.5 + ox, y + 0.5 + oy, z + 0.5 + oz))
			for turn = 0, 1 do
				local part = put(s.kind, Vector3.new(if style.plant then 1.15 else 1, 1, 0.01) * BLOCK, middle * CFrame.Angles(0, math.pi / 4 + turn * math.pi / 2, 0))
				dress(part, `{s.kind}:x`, function()
					stick(part, 5, style.base :: string)
					stick(part, 6, style.base :: string)
				end)
			end
			shine(s.kind, parts[count])
			continue
		elseif style.form == "cross" and style.plant then
			local middle = CFrame.new(Renderer.toStuds(x + 0.5, y + 0.3, z + 0.5))
			for turn = 0, 1 do
				dress(put(s.kind, Vector3.new(0.6, 0.6, 0.04) * BLOCK, middle * CFrame.Angles(0, math.pi / 4 + turn * math.pi / 2, 0)), "", function() end)
			end
			continue
		end
		for i, b in world:shapeBoxes(s.kind) do
			local centre = Renderer.toStuds(x + (b[1] + b[4] - 1 + s.sx) / 2, y + (b[2] + b[5]) / 2, z + (b[3] + b[6] - 1 + s.sz) / 2)
			local size = Vector3.new(math.max(b[4] - b[1] + s.sx - 1, 0.03), math.max(b[5] - b[2], 0.03), math.max(b[6] - b[3] + s.sz - 1, 0.03)) * BLOCK
			local part = put(s.kind, size, CFrame.new(centre))
			local flat = style.form == "flat"
			local pictured = style.base ~= nil
			dress(part, if pictured then `{s.kind}:b{i}{s.sx % 2}{s.sz % 2}` else "", function()
				local sides = style.sides
				for side = 1, 6 do
					local name = if sides then sides[side] else style.base :: string
					if (style.clear or name ~= style.base or not style.noisy and not fits(side, (b[1] + b[4] - 1 + s.sx) / 2, (b[2] + b[5]) / 2, (b[3] + b[6] - 1 + s.sz) / 2)) and (not flat or side == 3) then
						-- The picture belongs to the whole block; a smaller box shows its part of it.
						local u = if side == 1 then 1 - b[6] elseif side == 2 then b[3] elseif side == 6 then 1 - b[4] else b[1]
						local v = if side == 3 then b[3] elseif side == 4 then 1 - b[6] else 1 - b[5]
						stick(part, side, name, u, v)
					end
				end
			end)
			if i == 1 then
				shine(s.kind, part)
			end
		end
	end
	table.clear(drawing.waves)
	for _, s in sheets do
		local style = look(s.kind)
		local surface = s.open == 4
		local low, high = Vector3.new(bx + s.x, by + s.y, bz + s.z), Vector3.new(bx + s.x + s.sx, by + s.y + s.sy, bz + s.z + s.sz)
		-- A hair inside the block, so it never lies in the same plane as a pane of glass.
		for side, step in STEP do
			if side ~= 3 and bit32.btest(s.open, bit32.lshift(1, side - 1)) then
				local move = Vector3.new(step[1], step[2], step[3]) * 0.006
				if side % 2 == 1 then
					high -= move
				else
					low -= move
				end
			end
		end
		if surface then
			low = Vector3.new(low.X, high.Y - 0.004, low.Z)
		end
		local middle = (low + high) / 2
		local part = put(s.kind, (high - low) * BLOCK, CFrame.new(Renderer.toStuds(middle.X, middle.Y, middle.Z)))
		dress(part, if style.base then `{s.kind}:w{s.open}` else "", function()
			local sides = style.sides
			for side = 1, 6 do
				-- An open surface is seen from below too.
				if bit32.btest(s.open, bit32.lshift(1, side - 1)) or surface and side == 4 and level < SIMPLE then
					stick(part, side, if sides then sides[side] else style.base :: string, 0, 0, 0.28)
				end
			end
		end)
		if style.base and surface and level < SIMPLE then
			table.insert(drawing.waves, part)
		end
	end
	for i = #parts, count + 1, -1 do
		parts[i]:Destroy()
		parts[i] = nil
		kinds[i] = nil
		shadows[i] = nil
		drawing.marks[i] = nil :: any
	end
end

-- Goes on with the unfinished section. Returns true when it is done.
local function resume(): boolean
	local current = job
	if current then
		local ok, problem = coroutine.resume(current.thread)
		if ok and coroutine.status(current.thread) ~= "dead" then
			return false
		end
		job = nil
		if not ok then
			warn("A section could not be drawn: " .. tostring(problem))
		end
	end
	return true
end

local function start(key: string, at: { number }): boolean
	job = { key = key, thread = coroutine.create(function()
		draw(key, at)
	end) }
	return resume()
end

local function levelFor(cx: number, cz: number): number?
	local ring = math.max(math.abs(cx - here.cx), math.abs(cz - here.cz))
	if ring > here.radius then
		return nil
	elseif ring == 0 then
		return FULL
	elseif ring == 1 then
		return if here.under or here.deep then FULL else TRIMMED
	end
	return if here.deep or (here.under and ring == 2) then SIMPLE_DEEP else SIMPLE
end

local function enqueue(cx: number, sy: number, cz: number, now: boolean)
	local key = `{cx},{sy},{cz}`
	local level = levels[VoxelWorld.columnKey(cx, cz)]
	if not level then
		return
	elseif now and level < SIMPLE then
		urgent[key] = { cx, sy, cz }
	elseif not waiting[key] then
		waiting[key] = { cx, sy, cz }
		unsorted = true
	end
end

-- Goes over all columns after the player moved to another chunk, or something else about the view changed.
local function arrange()
	unsorted = true
	for key, column in world.columns do
		local cx, cz = key // 4194304 - 2097152, key % 4194304 - 2097152
		local level = levelFor(cx, cz)
		if level ~= levels[key] then
			levels[key] = level :: any
			for sy in column.sections do
				if level ~= nil then
					enqueue(cx, sy, cz, false)
				else
					local name = `{cx},{sy},{cz}`
					waiting[name], urgent[name] = nil, nil
					erase(name)
				end
			end
		end
	end
end

-- In a place with a roof everywhere, nothing counts as "below the ground".
function Renderer.setRoofed(roofed: boolean)
	if here.deep ~= roofed then
		here.deep = roofed
		arrange()
	end
end

-- Changes the look of all blocks.
function Renderer.setPack(id: string)
	if id ~= Textures.current then
		Textures.current = id
		table.clear(looks)
		-- Everything is styled again when its section is redrawn.
		for _, drawing in drawn do
			table.clear(drawing.kinds)
			for i in drawing.marks do
				drawing.marks[i] = "old"
			end
		end
		for key, column in world.columns do
			local cx, cz = key // 4194304 - 2097152, key % 4194304 - 2097152
			for sy in column.sections do
				enqueue(cx, sy, cz, false)
			end
		end
	end
end

-- Gives drawn blocks their pictures once those have loaded.
local function unveil()
	if next(arrived) == nil then
		return
	end
	local ids: { [number]: Look } = {}
	for id, style in looks do
		if arrived[style.variant] then
			ids[id] = style
		end
	end
	table.clear(arrived)
	for _, drawing in drawn do
		for i, id in drawing.kinds do
			if ids[id] and drawing.parts[i] then
				paint(drawing.parts[i], ids[id])
			end
		end
	end
end

-- The most chunks the player wants to see in each direction.
function Renderer.setFarthest(chunks: number)
	farthest = chunks
	if here.radius ~= math.clamp(here.radius, NEAREST, chunks) then
		here.radius = math.clamp(here.radius, NEAREST, chunks)
		arrange()
	end
end

function Renderer.radius(): number
	return here.radius
end

local function follow(x: number, y: number, z: number)
	local cx: number, cz: number, under: boolean = here.cx, here.cz, here.under
	-- A few blocks of slack, so walking along a border does not redraw all the time.
	if x < cx * 16 - 3 or x > cx * 16 + 19 or z < cz * 16 - 3 or z > cz * 16 + 19 then
		cx, cz = math.floor(x / 16), math.floor(z / 16)
	end
	local ground = groundOf(math.floor(x / 16), math.floor(z / 16))
	if ground then
		local depth = ground[math.floor(z) % 16 * 16 + math.floor(x) % 16 + 1] - y
		if depth > 5 then
			under = true
		elseif depth < 2 then
			under = false
		end
	end
	local moved = cx ~= here.cx or cz ~= here.cz or under ~= here.under
	if moved then
		here.cx = cx :: number
		here.cz = cz :: number
		here.under = under
		arrange()
	end
end

-- Draws less far when the game runs slowly, and further again when there is room.
local pace = { time = 0, frames = 0, good = 0, hold = 0 }
local function adapt(dt: number)
	pace.hold -= dt
	if dt > 0.5 or next(waiting) then
		pace.time, pace.frames = 0, 0 -- loading, or the window was in the background
		return
	end
	pace.time += dt
	pace.frames += 1
	if pace.time < 3 then
		return
	end
	local rate = pace.frames / pace.time
	pace.time, pace.frames = 0, 0
	pace.good = if rate > 52 then pace.good + 1 else 0
	if rate < 38 and here.radius > NEAREST then
		here.radius -= 1
		pace.hold = 90
		arrange()
	elseif pace.good >= 4 and pace.hold <= 0 and here.radius < farthest then
		pace.good = 0
		for key in world.columns do
			-- Only worth it when the server sends chunks that far away.
			local cx, cz = key // 4194304 - 2097152, key % 4194304 - 2097152
			if math.max(math.abs(cx - here.cx), math.abs(cz - here.cz)) > here.radius then
				here.radius += 1
				arrange()
				break
			end
		end
	end
end

function Renderer.setKinds(from: number, list: { VoxelWorld.Kind })
	if from == 0 then
		table.clear(world.kinds)
		table.clear(looks)
	end
	for i, kind in list do
		world.kinds[from + i - 1] = kind
	end
end

function Renderer.addColumn(cx: number, cz: number, low: number, sections: { any })
	local key = VoxelWorld.columnKey(cx, cz)
	local column = world.columns[key]
	if not column then
		column = { min = low, sections = {} }
		world.columns[key] = column
		levels[key] = levelFor(cx, cz) :: any
	elseif low >= column.min then
		-- The whole column was sent again: forget sections that are empty now.
		for sy in column.sections do
			column.sections[sy] = nil
			enqueue(cx, sy, cz, false)
		end
	end
	column.min = low
	grounds[key] = nil :: any
	floorsOf.key = ""
	for _, entry in sections do
		column.sections[entry[1]] = VoxelWorld.decodeSection(entry[2])
		enqueue(cx, entry[1], cz, false)
	end
end

function Renderer.dropColumn(cx: number, cz: number)
	local key = VoxelWorld.columnKey(cx, cz)
	local column = world.columns[key]
	if column then
		for sy in column.sections do
			local name = `{cx},{sy},{cz}`
			waiting[name] = nil
			urgent[name] = nil
			erase(name)
		end
		world.columns[key] = nil
		levels[key] = nil
		grounds[key] = nil
	end
end

function Renderer.setBlocks(flat: { number })
	for i = 1, #flat, 4 do
		local x, y, z = flat[i], flat[i + 1], flat[i + 2]
		local before = world:get(x, y, z)
		if world:set(x, y, z, flat[i + 3]) then
			-- Water at the edge of the next section may show another side now.
			if world:waterIn(before or 0) ~= 0 or world:waterIn(flat[i + 3]) ~= 0 or world:has(before or 0, VoxelWorld.OPAQUE) then
				for _, step in STEP do
					local nx, ny, nz = x + step[1], y + step[2], z + step[3]
					if nx // 16 ~= x // 16 or ny // 16 ~= y // 16 or nz // 16 ~= z // 16 then
						local beside = world:get(nx, ny, nz)
						if beside and world:waterIn(beside) ~= 0 then
							enqueue(nx // 16, ny // 16, nz // 16, true)
						end
					end
				end
			end
			grounds[VoxelWorld.columnKey(flat[i] // 16, flat[i + 2] // 16)] = nil :: any
			floorsOf.key = ""
			enqueue(flat[i] // 16, flat[i + 1] // 16, flat[i + 2] // 16, true)
		end
	end
end

function Renderer.clear()
	for key in drawn do
		erase(key)
	end
	table.clear(world.columns)
	table.clear(waiting)
	table.clear(urgent)
	table.clear(order)
	table.clear(levels)
	table.clear(grounds)
end

-- Moves the drawing origin when the player has travelled far. Returns true when it moved.
function Renderer.recentre(x: number, z: number): boolean
	if math.abs(x - origin.x) < 1500 and math.abs(z - origin.z) < 1500 then
		return false
	end
	origin.x, origin.z = math.floor(x / 16) * 16, math.floor(z / 16) * 16
	for key in drawn do
		erase(key)
	end
	for key in world.columns do
		local cx, cz = key // 4194304 - 2097152, key % 4194304 - 2097152
		for sy in world.columns[key].sections do
			enqueue(cx, sy, cz, false)
		end
	end
	return true
end

local function sortWaiting()
	unsorted = false
	table.clear(order)
	local far: { [string]: number } = {}
	for key, at in waiting do
		far[key] = (at[1] - here.cx) ^ 2 + (at[3] - here.cz) ^ 2
		table.insert(order, key)
	end
	table.sort(order, function(a, b)
		return far[a] > far[b]
	end)
end

-- Spends a few milliseconds a frame on drawing, nearest first, so loading never freezes the game.
-- Lets the water around the player drift, all of it alike so that no seams show.
local drift = 0
local function flow(dt: number)
	local last = drift // 0.1
	drift += dt
	if drift // 0.1 == last then
		return
	end
	local u, v = drift * 0.35 % BLOCK, math.sin(drift * 0.6) * 0.35
	for _, drawing in drawn do
		for _, part in drawing.waves do
			for _, picture in part:GetChildren() do
				if picture:IsA("Texture") then
					picture.OffsetStudsU, picture.OffsetStudsV = u, v
				end
			end
		end
	end
end

function Renderer.step(seconds: number, dt: number, x: number, y: number, z: number)
	unveil()
	flow(dt)
	local begin = os.clock()
	follow(x, y, z)
	adapt(dt)
	-- Changes close to the player come first and get a little more time.
	deadline = begin + seconds * 1.5
	if not resume() then
		return
	end
	for key, at in urgent do
		urgent[key] = nil
		waiting[key] = nil
		if not start(key, at) or os.clock() > deadline then
			return
		end
	end
	if unsorted then
		sortWaiting()
	end
	deadline = begin + seconds
	while #order > 0 and os.clock() < deadline do
		local key = table.remove(order) :: string
		local at = waiting[key]
		if at then
			waiting[key] = nil
			if not start(key, at) then
				return
			end
		end
	end
end

return Renderer

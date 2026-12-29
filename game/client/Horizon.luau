--!strict
-- Draws the land beyond the chunks around us: one mesh with coloured faces for every tile the bridge sends.
-- A mesh costs a fraction of what blocks cost, so this is what makes a view of 32 chunks and more possible.
local AssetService = game:GetService("AssetService")
local Workspace = game:GetService("Workspace")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local FarMesher = require(ReplicatedStorage.Shared.FarMesher)
local VoxelWorld = require(ReplicatedStorage.Shared.VoxelWorld)
local Renderer = require(script.Parent.Renderer)

local Horizon = {}

type Tile = { level: number, x: number, z: number, kinds: { number }, data: buffer,
	mask: string, -- which of its chunks the near world covers
	parts: { BasePart }, mesh: any, middle: Vector3, -- in blocks
	stale: boolean, gone: boolean }
local BLOCK = Renderer.BLOCK
local CHUNK = 16
local NORMAL = { [0] = Vector3.yAxis, Vector3.xAxis, -Vector3.xAxis, Vector3.zAxis, -Vector3.zAxis }

local folder = Instance.new("Folder")
folder.Name = "Far land"
folder.Parent = Workspace

local tiles: { [string]: Tile } = {}
local count = 0
local queue: { Tile } = {}
local near: { [number]: boolean } = {} -- the chunks the near world covers
local meshes = true -- false for a while after Roblox has refused to make one

local function width(level: number): number
	return FarMesher.SIDE * FarMesher.cell(level)
end

local function maskOf(tile: Tile): string
	local w = width(tile.level)
	local x0, z0, across = tile.x * w // CHUNK, tile.z * w // CHUNK, w // CHUNK
	local out: { string } = {}
	for key in near do
		local cx, cz = key // 4194304 - 2097152 - x0, key % 4194304 - 2097152 - z0
		if cx >= 0 and cz >= 0 and cx < across and cz < across then
			table.insert(out, `{cx},{cz}`)
		end
	end
	table.sort(out)
	return table.concat(out, " ")
end

local function wipe(tile: Tile)
	for _, part in tile.parts do
		part:Destroy()
	end
	table.clear(tile.parts)
	if tile.mesh then
		tile.mesh:Destroy()
		tile.mesh = nil
	end
end

local deadline = 0
local working = false
local function breathe()
	if os.clock() > deadline then
		coroutine.yield()
	end
end

local function settle(part: BasePart)
	part.Anchored = true
	part.CanCollide, part.CanQuery, part.CanTouch, part.CastShadow = false, false, false, false
	part.Material = Enum.Material.SmoothPlastic
end

local function place(tile: Tile)
	local at = CFrame.new(Renderer.toStuds(tile.middle.X, tile.middle.Y, tile.middle.Z))
	for _, part in tile.parts do
		part.CFrame = at * CFrame.new(part:GetAttribute("Off") :: any or Vector3.zero)
	end
end

-- Draws a tile anew. Runs in its own thread, a few milliseconds a frame.
local function draw(tile: Tile)
	tile.stale = false
	local w = width(tile.level)
	local size = FarMesher.cell(tile.level)
	local covered: ((number, number) -> boolean)? = nil
	if tile.mask ~= "" then
		covered = function(x: number, z: number): boolean
			return near[VoxelWorld.columnKey((tile.x * w + x * size) // CHUNK, (tile.z * w + z * size) // CHUNK)] == true
		end
	end
	local faces = FarMesher.build(tile.data, tile.level, covered)
	breathe()
	local low, high = math.huge :: any, -math.huge :: any
	for _, f in faces do
		low, high = math.min(low, f.y0), math.max(high, f.y1)
	end
	local parts: { BasePart } = {}
	local made: any = nil
	if #faces > 0 then
		-- The box around the mesh has to be the same to all sides of its middle.
		tile.middle = Vector3.new(tile.x * w + w / 2, (low + high) / 2, tile.z * w + w / 2)
		local cx: number, cy: number, cz: number = w / 2, (low + high) / 2, w / 2
		if meshes then
			local ok, mesh = pcall(function()
				return AssetService:CreateEditableMesh()
			end)
			if ok and mesh then
				made = mesh
				local normals: { [number]: any } = {}
				local colours: { [number]: any } = {}
				local lowX, highX, lowZ, highZ = math.huge :: any, -math.huge :: any, math.huge :: any, -math.huge :: any
				for _, f in faces do
					lowX, highX = math.min(lowX, f.x0), math.max(highX, f.x1)
					lowZ, highZ = math.min(lowZ, f.z0), math.max(highZ, f.z1)
				end
				cx, cz = (lowX + highX) / 2, (lowZ + highZ) / 2
				tile.middle = Vector3.new(tile.x * w + cx, cy, tile.z * w + cz)
				local fromX, fromZ = cx :: any, cz :: any
				local function corner(x: number, y: number, z: number): number
					return mesh:AddVertex(Vector3.new((x - fromX) * BLOCK, (y - cy) * BLOCK, (z - fromZ) * BLOCK))
				end
				for i, f in faces do
					local up = f.dir == 0
					local colourKey = f.look * 2 + (if up then 0 else 1)
					local normal = normals[f.dir]
					if not normal then
						normal = mesh:AddNormal(NORMAL[f.dir])
						normals[f.dir] = normal
					end
					local colour = colours[colourKey]
					if not colour then
						colour = mesh:AddColor(Renderer.farColour(tile.kinds[f.look + 1] or 0, up), 1)
						colours[colourKey] = colour
					end
					local a: any, b: any, c: any, d: any = nil, nil, nil, nil
					if up then
						a, b, c, d = corner(f.x0, f.y0, f.z0), corner(f.x0, f.y0, f.z1), corner(f.x1, f.y0, f.z1), corner(f.x1, f.y0, f.z0)
					elseif f.dir == 1 then
						a, b, c, d = corner(f.x0, f.y0, f.z1), corner(f.x0, f.y0, f.z0), corner(f.x0, f.y1, f.z0), corner(f.x0, f.y1, f.z1)
					elseif f.dir == 2 then
						a, b, c, d = corner(f.x0, f.y0, f.z0), corner(f.x0, f.y0, f.z1), corner(f.x0, f.y1, f.z1), corner(f.x0, f.y1, f.z0)
					elseif f.dir == 3 then
						a, b, c, d = corner(f.x0, f.y0, f.z0), corner(f.x1, f.y0, f.z0), corner(f.x1, f.y1, f.z0), corner(f.x0, f.y1, f.z0)
					else
						a, b, c, d = corner(f.x1, f.y0, f.z0), corner(f.x0, f.y0, f.z0), corner(f.x0, f.y1, f.z0), corner(f.x1, f.y1, f.z0)
					end
					for _, t in { mesh:AddTriangle(a, b, c), mesh:AddTriangle(a, c, d) } do
						mesh:SetFaceNormals(t, { normal, normal, normal })
						mesh:SetFaceColors(t, { colour, colour, colour })
					end
					if i % 16 == 0 then
						breathe()
					end
				end
				working = true -- until then only Roblox may go on with this thread
				local fine, part = pcall(function()
					-- Roblox sets aside room for 60,000 corners for a mesh that may still grow, and allows few of
					-- those. A copy of fixed size takes only what it needs.
					local small = AssetService:CreateEditableMeshAsync((Content :: any).fromObject(mesh), { FixedSize = true })
					local big: any = mesh
					big:Destroy()
					made = small
					return AssetService:CreateMeshPartAsync((Content :: any).fromObject(small), { CollisionFidelity = Enum.CollisionFidelity.Box })
				end)
				working = false
				if fine and part then
					table.insert(parts, part)
				else
					if made then
						local broken: any = made
						broken:Destroy()
						made = nil
					end
					warn("Far land without a mesh: " .. tostring(part))
				end
			end
			-- No room for more, or not allowed here: boxes for this one, and for the next ones too for a while.
			if #parts == 0 then
				meshes = false
				task.delay(60, function()
					meshes = true
				end)
			end
		end
		if #parts == 0 then
			-- Plain boxes, each reaching down far enough to hide what is behind it.
			cx, cz = w / 2, w / 2
			tile.middle = Vector3.new(tile.x * w + cx, cy, tile.z * w + cz)
			for i, f in faces do
				if f.dir == 0 then
					local part = Instance.new("Part")
					local deep: number = 24
					local top: number = f.y1
					local flat: any = f
					local acrossX: number, acrossZ: number = flat.x0 + flat.x1, flat.z0 + flat.z1
					part.Size = Vector3.new(f.x1 - f.x0, deep, f.z1 - f.z0) * BLOCK
					part.Color = Renderer.farColour(tile.kinds[f.look + 1] or 0, true)
					part:SetAttribute("Off", Vector3.new(acrossX / 2 - cx, top - deep / 2 - cy, acrossZ / 2 - cz) * BLOCK)
					table.insert(parts, part)
				end
				if i % 16 == 0 then
					breathe()
				end
			end
		end
	end
	if tile.gone then
		for _, part in parts do
			part:Destroy()
		end
		if made then
			local unused: any = made
			unused:Destroy()
		end
		return
	end
	wipe(tile)
	tile.mesh = made
	for _, part in parts do
		settle(part)
		table.insert(tile.parts, part)
	end
	place(tile)
	for _, part in parts do
		part.Parent = folder
	end
end

local function redraw(tile: Tile)
	if not tile.stale and not tile.gone then
		tile.stale = true
		table.insert(queue, tile)
	end
end

function Horizon.add(level: number, x: number, z: number, kinds: { number }, data: string)
	local key = `{level},{x},{z}`
	Horizon.drop(level, x, z)
	local tile: Tile = { level = level, x = x, z = z, kinds = kinds, data = VoxelWorld.fromBase64(data), mask = "", parts = {}, mesh = nil, middle = Vector3.zero, stale = false, gone = false }
	tile.mask = maskOf(tile)
	tiles[key] = tile
	count += 1
	redraw(tile)
end

function Horizon.drop(level: number, x: number, z: number)
	local key = `{level},{x},{z}`
	local tile = tiles[key]
	if tile then
		tile.gone = true
		wipe(tile)
		tiles[key] = nil
		count -= 1
	end
end

function Horizon.clear()
	for _, tile in tiles do
		tile.gone = true
		wipe(tile)
	end
	table.clear(tiles)
	table.clear(queue)
	table.clear(near)
	count = 0
end

-- After the looks of blocks changed.
function Horizon.repaint()
	for _, tile in tiles do
		redraw(tile)
	end
end

-- After the point everything is drawn around has moved.
function Horizon.moved()
	for _, tile in tiles do
		place(tile)
	end
end

function Horizon.count(): number
	return count
end
function Horizon.busy(): boolean
	return #queue > 0
end
function Horizon.usesMeshes(): boolean
	return meshes
end

local job: thread? = nil
local nextLook = 0
-- seconds: how long this may take.
function Horizon.step(seconds: number)
	if count == 0 then
		return
	end
	local now = os.clock()
	if now > nextLook then
		nextLook = now + 0.4
		if Renderer.covering(near) then
			for _, tile in tiles do
				local mask = maskOf(tile)
				if mask ~= tile.mask then
					tile.mask = mask
					redraw(tile)
				end
			end
		end
	end
	deadline = now + seconds
	while os.clock() < deadline do
		local current = job
		if current and coroutine.status(current) == "suspended" then
			if working then
				return -- Roblox is making the part
			end
			coroutine.resume(current)
		else
			local tile = table.remove(queue, 1)
			if not tile then
				return
			end
			if not tile.gone then
				local thread = coroutine.create(function()
					draw(tile)
				end)
				job = thread
				local ok, problem = coroutine.resume(thread)
				if not ok then
					warn("Far land could not be drawn: " .. tostring(problem))
				end
			end
		end
	end
end

return Horizon

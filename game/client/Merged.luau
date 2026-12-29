--!strict
-- Grass, kelp and the like: all plants of a section that show the same picture become one mesh.
-- As parts, each plant would be drawn by itself, which cost half of the time of a picture near a meadow.
local AssetService = game:GetService("AssetService")

local Merged = {}

-- Where the plants stand, in studs from the middle of the section: x, y, z, x, y, z, ...
export type Groups = { [string]: { number } } -- by picture
type State = { mark: string, parts: { any }, meshes: { any }, turn: number }
type Job = { key: string, turn: number, groups: Groups, middle: Vector3, folder: Instance }

local states: { [string]: State } = {}
local jobs: { Job } = {}
local running = false
local turns = 0 -- never the same twice, also when a section goes and comes back
local HALF = 1.15 * 3 / 2 / math.sqrt(2)
local TALL = 1.5
local EDGE = 0.002 -- keeps the other end of the picture out
Merged.works = true -- false once Roblox did not make a mesh; plants are parts again then

local function free(list: { any })
	for _, thing in list do
		thing:Destroy()
	end
end

local function make(asset: string, at: { number }): (any, any)
	local mesh: any = AssetService:CreateEditableMesh()
	local up = mesh:AddNormal(Vector3.yAxis)
	local corners = { mesh:AddUV(Vector2.new(EDGE, 1 - EDGE)), mesh:AddUV(Vector2.new(1 - EDGE, 1 - EDGE)), mesh:AddUV(Vector2.new(1 - EDGE, EDGE)), mesh:AddUV(Vector2.new(EDGE, EDGE)) }
	local low, high = Vector3.one * math.huge :: any, Vector3.one * -math.huge :: any
	for i = 1, #at, 3 do
		local p = Vector3.new(at[i], at[i + 1], at[i + 2])
		low, high = low:Min(p), high:Max(p)
	end
	local middle: Vector3 = (low + high) / 2
	local started = os.clock()
	for i = 1, #at, 3 do
		local p = Vector3.new(at[i], at[i + 1], at[i + 2]) - middle
		for turn = 1, -1, -2 do
			local a = mesh:AddVertex(p + Vector3.new(-HALF, -TALL, -HALF * turn))
			local b = mesh:AddVertex(p + Vector3.new(HALF, -TALL, HALF * turn))
			local c = mesh:AddVertex(p + Vector3.new(HALF, TALL, HALF * turn))
			local d = mesh:AddVertex(p + Vector3.new(-HALF, TALL, -HALF * turn))
			local ids, uvs = { a, b, c, d }, corners
			for _, t in { { 1, 2, 3 }, { 1, 3, 4 }, { 3, 2, 1 }, { 4, 3, 1 } } do -- seen from both sides
				local face = mesh:AddTriangle(ids[t[1]], ids[t[2]], ids[t[3]])
				mesh:SetFaceUVs(face, { uvs[t[1]], uvs[t[2]], uvs[t[3]] })
				mesh:SetFaceNormals(face, { up, up, up })
			end
		end
		if os.clock() - started > 0.002 then
			task.wait()
			started = os.clock()
		end
	end
	local ok, small = pcall(function()
		return AssetService:CreateEditableMeshAsync((Content :: any).fromObject(mesh), { FixedSize = true })
	end)
	mesh:Destroy()
	assert(ok and small, tostring(small))
	local fine, part = pcall(function()
		return AssetService:CreateMeshPartAsync((Content :: any).fromObject(small), { CollisionFidelity = Enum.CollisionFidelity.Box })
	end)
	if not fine then
		(small :: any):Destroy()
		error(part)
	end
	local made: any = part
	made.Anchored = true
	made.CanCollide, made.CanQuery, made.CanTouch, made.CastShadow = false, false, false, false
	made.Material = Enum.Material.SmoothPlastic
	made.TextureID = asset
	made.Transparency = 0.02 -- only then the empty parts of the picture can be seen through
	made:SetAttribute("Off", middle)
	return made, small
end

local function work()
	while true do
		local job = table.remove(jobs, 1)
		if not job then
			break
		end
		local state = states[job.key]
		if not state or state.turn ~= job.turn then
			continue
		end
		local parts: { any }, meshes: { any } = {}, {}
		local ok, problem = pcall(function()
			for asset, at in job.groups do
				local part, mesh = make(asset, at)
				table.insert(parts, part)
				table.insert(meshes, mesh)
			end
		end)
		if not ok then
			warn("Plants could not be merged: " .. tostring(problem))
			Merged.works = false
		end
		if not ok or states[job.key] ~= state or state.turn ~= job.turn then
			free(parts)
			free(meshes)
			continue
		end
		free(state.parts)
		free(state.meshes)
		state.parts, state.meshes = parts, meshes
		for _, part in parts do
			part.CFrame = CFrame.new(job.middle + part:GetAttribute("Off"))
			part.Parent = job.folder
		end
	end
	running = false
end

-- Shows these plants for a section, in place of those it had.
function Merged.set(key: string, groups: Groups, middle: Vector3, folder: Instance)
	local state = states[key]
	if next(groups) == nil then
		Merged.drop(key)
		return
	end
	local mark = tostring(middle)
	local names: { string } = {}
	for asset in groups do
		table.insert(names, asset)
	end
	table.sort(names)
	for _, asset in names do
		mark ..= asset .. table.concat(groups[asset], ",")
	end
	if state and state.mark == mark then
		return
	end
	if not state then
		state = { mark = "", parts = {}, meshes = {}, turn = 0 }
		states[key] = state
	end
	state.mark = mark
	turns += 1
	state.turn = turns
	table.insert(jobs, { key = key, turn = state.turn, groups = groups, middle = middle, folder = folder })
	if not running then
		running = true
		task.spawn(work)
	end
end

function Merged.drop(key: string)
	local state = states[key]
	if state then
		states[key] = nil
		free(state.parts)
		free(state.meshes)
	end
end

return Merged

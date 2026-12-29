--!strict
-- Crumbs of broken blocks, and cracks in a block that is being dug.
local Workspace = game:GetService("Workspace")
local Textures = require(game:GetService("ReplicatedStorage").Shared.Textures)

local Effects = {}

local source = Instance.new("Part")
source.Name = "Crumbs"
source.Anchored = true
source.CanCollide = false
source.CanQuery = false
source.CanTouch = false
source.CastShadow = false
source.Transparency = 1
source.Size = Vector3.one * 2.4
source.Parent = Workspace
local crumbs = Instance.new("ParticleEmitter")
crumbs.Enabled = false
crumbs.Size = NumberSequence.new(0.26, 0.1)
crumbs.Lifetime = NumberRange.new(0.35, 0.8)
crumbs.Speed = NumberRange.new(2, 6)
crumbs.SpreadAngle = Vector2.new(180, 180)
crumbs.Acceleration = Vector3.new(0, -34, 0)
crumbs.Shape = Enum.ParticleEmitterShape.Box
crumbs.LightInfluence = 1
crumbs.Parent = source

-- where: the middle of the block, in studs.
function Effects.crumble(where: Vector3, picture: string?, colour: Color3, count: number)
	source.CFrame = CFrame.new(where)
	local asset = if picture then Textures.asset(picture) else nil
	crumbs.Texture = asset or ""
	crumbs.Color = ColorSequence.new(if asset then Color3.new(0.85, 0.85, 0.85) else colour)
	crumbs:Emit(count)
end

-- Ten stages of cracks around a part.
type Cracks = { decals: { Decal }, stage: number }
local cracked: { [BasePart]: Cracks } = {}
local function stageOf(part: BasePart, now: number)
	local c = cracked[part]
	if not c then
		if now < 0 then
			return
		end
		c = { decals = {}, stage = -1 }
		cracked[part] = c
		for _, face in { Enum.NormalId.Top, Enum.NormalId.Bottom, Enum.NormalId.Left, Enum.NormalId.Right, Enum.NormalId.Front, Enum.NormalId.Back } do
			local decal = Instance.new("Decal")
			decal.Face = face
			decal.ResampleMode = Enum.ResamplerMode.Pixelated
			decal.ZIndex = 3
			decal.Transparency = 1
			decal.Parent = part
			table.insert(c.decals, decal)
		end
	end
	if c.stage == now then
		return
	end
	c.stage = now
	local asset = if now >= 0 then Textures.asset(`destroy_stage_{now}`) else nil
	for _, decal in c.decals do
		decal.Transparency = if asset then 0.05 else 1
		if asset then
			decal.Texture = asset
		end
	end
end

function Effects.crack(part: BasePart, progress: number?)
	stageOf(part, if progress and progress >= 0 then math.clamp(math.floor(progress * 10), 0, 9) else -1)
end

-- What other players dig at. middle and size in studs.
local others: { [number]: BasePart } = {}
function Effects.crackFor(who: number, stage: number, middle: Vector3?, size: Vector3?)
	local part = others[who]
	if stage < 0 or not middle or not size then
		if part then
			cracked[part] = nil
			others[who] = nil :: any
			part:Destroy()
		end
		return
	end
	if not part then
		part = Instance.new("Part")
		part.Anchored, part.CanCollide, part.CanQuery, part.CanTouch, part.CastShadow = true, false, false, false, false
		part.Transparency = 1
		part.Parent = Workspace
		others[who] = part
	end
	part.Size = size
	part.CFrame = CFrame.new(middle)
	stageOf(part, stage)
end
function Effects.clear()
	for who in others do
		Effects.crackFor(who, -1)
	end
end

-- The cracks have to be there before the first block is dug; most blocks are gone before a picture arrives.
function Effects.start()
	task.spawn(function()
		local list = {}
		for i = 0, 9 do
			local decal = Instance.new("Decal")
			decal.Texture = Textures.asset(`destroy_stage_{i}`) or ""
			table.insert(list, decal)
		end
		pcall(function()
			game:GetService("ContentProvider"):PreloadAsync(list :: any)
		end)
	end)
end

return Effects

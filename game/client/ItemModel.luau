--!strict
-- Items as things in the world: whole blocks as small cubes, everything else as a flat picture.
local Textures = require(game:GetService("ReplicatedStorage").Shared.Textures)

local ItemModel = {}

local SIDES = { Enum.NormalId.Right, Enum.NormalId.Left, Enum.NormalId.Top, Enum.NormalId.Bottom, Enum.NormalId.Back, Enum.NormalId.Front }

-- Returns the part and whether it is a cube. `size` is how large a block is, in studs.
function ItemModel.build(name: string, size: number, colour: Color3, parent: Instance): (Part, boolean)
	local part = Instance.new("Part")
	part.Anchored = true
	part.CanCollide = false
	part.CanQuery = false
	part.CanTouch = false
	part.CastShadow = false
	part.Material = Enum.Material.SmoothPlastic
	local cube = Textures.cube(name)
	local asset, x, y = Textures.icon(name)
	if cube and Textures.current ~= "plain" then
		part.Size = Vector3.one * size
		part.Color = Color3.fromHex(Textures.colour(cube[1]) or colour:ToHex())
		part.Transparency = if Textures.isClear(cube[1]) then 1 else 0
		for i, picture in cube do
			local address = Textures.asset(picture)
			if address then
				local decal = Instance.new("Decal")
				decal.Face = SIDES[i]
				decal.Texture = address
				decal.ResampleMode = Enum.ResamplerMode.Pixelated
				decal.Parent = part
			end
		end
	elseif asset then
		part.Size = Vector3.new(size * 1.25, size * 1.25, 0.02)
		part.Transparency = 1
		for i = 5, 6 do
			local decal = Instance.new("Decal")
			decal.Face = SIDES[i]
			local sheet: string? = asset
			if i == 5 then -- seen from behind, the picture is the other way round
				sheet, x, y = Textures.icon(name, true)
			else
				sheet, x, y = Textures.icon(name)
			end
			decal.ColorMapContent = Content.fromUri(sheet or asset)
			decal.ResampleMode = Enum.ResamplerMode.Pixelated
			decal.UVOffset = Vector2.new(x, y) / 1024
			decal.UVScale = Vector2.one * Textures.CELL / 1024
			decal.Parent = part
		end
	else
		part.Size = Vector3.one * size * 0.8
		part.Color = colour
		part.Parent = parent
		return part, true
	end
	part.Parent = parent
	return part, cube ~= nil and Textures.current ~= "plain"
end

return ItemModel

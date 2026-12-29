--!strict
-- Which picture each block side gets. The list itself (TextureData) is made by build.mjs.
local Data = require(script.Parent.TextureData)

local Textures = {}

export type Pack = { id: string, title: string }
Textures.packs = {
	{ id = "refined", title = "Classic (Refined)" },
	{ id = "pixel", title = "Pixel Perfection" },
	{ id = "fried", title = "Deepfried" },
	{ id = "plain", title = "Plain (fastest)" },
} :: { Pack }
Textures.current = "refined"

local ids = Data.ids :: { [string]: { [string]: number } }
local colours = Data.colours :: { [string]: { [string]: string } }
local icons = Data.icons :: { [string]: number }
local cubes = Data.cubes :: { [string]: any }
local clear = Data.clear :: { [string]: { [string]: boolean } }

-- Deepfried is the main pack seen through an effect of Sky, so it needs no pictures of its own.
local function chosen(): string
	return if Textures.current == "fried" then "refined" else Textures.current
end

-- The pack a picture comes from: the chosen one, or the other when that has no such picture.
local function source(name: string): string?
	if Textures.current == "plain" then
		return nil
	end
	for _, pack in { chosen(), "pixel", "refined" } do
		if colours[pack][name] then
			return pack
		end
	end
	return nil
end

-- The picture's address, or nil when there is none.
function Textures.asset(name: string): string?
	local pack = source(name)
	local id = pack and ids[pack][name]
	return if id then `rbxassetid://{id}` else nil
end

-- The name of the material build.mjs made of a picture.
function Textures.material(name: string): string?
	local pack = source(name)
	return if pack and ids[pack][name] then `{pack}_{name}` else nil
end

-- The average colour of a picture, used until it has loaded and where there is no room for it.
function Textures.colour(name: string): string?
	local pack = source(name)
	return if pack then colours[pack][name] else nil
end

function Textures.isClear(name: string): boolean
	local pack = source(name)
	return pack ~= nil and clear[pack][name] == true
end

-- The picture most of a block shows, and all six (east, west, up, down, south, north) when they differ.
function Textures.sides(x: any): (string?, { string }?)
	if type(x) == "string" then
		return x, nil
	elseif type(x) ~= "table" then
		return nil, nil
	end
	local list = x :: { string }
	if list[3] ~= list[4] then
		return list[3], list -- grass and the like are mostly seen from above
	end
	local count: { [string]: number } = {}
	local best = list[1]
	for _, name in list do
		count[name] = (count[name] or 0) + 1
		if count[name] > (count[best] or 0) then
			best = name
		end
	end
	return best, list
end

-- Items: the sheet with their icon and the place on it. Sheets have 16 by 16 icons of 64 pixels.
Textures.CELL = 64
function Textures.icon(name: string, back: boolean?): (string?, number, number)
	local index = icons[name]
	if not index then
		return nil, 0, 0
	end
	local pack = if Textures.current == "plain" then "refined" else chosen()
	local id = ids.icons[`{pack}_{index // 256}{if back then "_back" else ""}`]
	return if id then `rbxassetid://{id}` else nil, (if back then 15 - index % 16 else index % 16) * 64, index // 16 % 16 * 64
end

-- The six pictures of an item that is held as a whole block, or nil.
function Textures.cube(name: string): { string }?
	local x = cubes[name]
	if type(x) == "string" then
		return { x, x, x, x, x, x }
	end
	return x
end

-- A sheet of the interface.
function Textures.ui(name: string): string?
	local id = ids.ui[name]
	return if id then `rbxassetid://{id}` else nil
end

-- Pictures of creatures.
function Textures.mob(name: string): string?
	local id = ids.mob[name]
	return if id then `rbxassetid://{id}` else nil
end

function Textures.mobColour(name: string): string
	return colours.mob[name] or "8580a0"
end

return Textures

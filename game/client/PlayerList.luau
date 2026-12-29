--!strict
-- Everybody on the server, while Tab is held.
local AssetService = game:GetService("AssetService")
local TextService = game:GetService("TextService")
local Ui = require(script.Parent.Ui)

local PlayerList = {}
type Player = { any } -- name, bars of connection (5 is best), face

local roll = Ui.make("Frame", Ui.gui, { Position = UDim2.new(0.5, 0, 0, 20), AnchorPoint = Vector2.new(0.5, 0), BackgroundColor3 = Color3.new(0, 0, 0), BackgroundTransparency = 0.5, Visible = false, ZIndex = 9 })
Ui.enlarged(roll)
local faces: { [string]: Content } = {}
local list: { Player }, top, bottom = {}, "", ""
local stale = true

function PlayerList.face(hash: string, pixels: string)
	pcall(function()
		local data = buffer.create(256)
		for i = 0, 63 do
			for c = 0, 2 do
				buffer.writeu8(data, i * 4 + c, tonumber(string.sub(pixels, i * 6 + c * 2 + 1, i * 6 + c * 2 + 2), 16) or 0)
			end
			buffer.writeu8(data, i * 4 + 3, 255)
		end
		local image = AssetService:CreateEditableImage({ Size = Vector2.new(8, 8) })
		image:WritePixelsBuffer(Vector2.zero, Vector2.new(8, 8), data)
		faces[hash] = Content.fromObject(image)
	end)
	stale = true
end

function PlayerList.set(players: { Player }, header: string?, footer: string?)
	list, top, bottom = players, header or "", footer or ""
	stale = true
end

local function wide(words: string): number
	return TextService:GetTextSize(words, 8, Ui.PIXELS, Vector2.new(4000, 4000)).X
end
-- Several lines of words in the middle; gives where the next thing goes.
local function block(words: string, y: number, total: number): number
	for _, line in string.split(words, "\n") do
		Ui.text(roll, line, 8, { Size = UDim2.fromOffset(total, 9), Position = UDim2.fromOffset(0, y), TextWrapped = false, ZIndex = 9 })
		y += 9
	end
	return y
end

local function draw()
	stale = false
	for _, child in roll:GetChildren() do
		if child:IsA("GuiObject") then
			child:Destroy()
		end
	end
	local rows = math.max(1, math.min(#list, 20))
	local columns = math.max(1, math.ceil(#list / 20))
	local cell = 60
	for _, player in list do
		cell = math.max(cell, wide(player[1]) + 26)
	end
	local total = columns * (cell + 2) + 2
	for _, line in string.split(top .. "\n" .. bottom, "\n") do
		total = math.max(total, math.min(wide(line) + 8, 380))
	end
	local y = if top ~= "" then block(top, 2, total) + 2 else 2
	local left = math.floor((total - columns * (cell + 2) + 2) / 2)
	for i, player in list do
		local x, line = left + (i - 1) // 20 * (cell + 2), y + (i - 1) % 20 * 9
		local row = Ui.make("Frame", roll, { Size = UDim2.fromOffset(cell, 8), Position = UDim2.fromOffset(x, line), BackgroundColor3 = Ui.PAPER, BackgroundTransparency = 0.87, ZIndex = 9 })
		local face = faces[player[3]]
		if face then
			(Ui.make("ImageLabel", row, { Size = UDim2.fromOffset(8, 8), BackgroundTransparency = 1, ResampleMode = Enum.ResamplerMode.Pixelated, ZIndex = 9 }) :: any).ImageContent = face
		else
			Ui.make("Frame", row, { Size = UDim2.fromOffset(8, 8), BackgroundColor3 = Color3.fromHSV(#player[1] * 0.37 % 1, 0.35, 0.65), ZIndex = 9 })
		end
		Ui.text(row, player[1], 8, { Size = UDim2.fromOffset(cell - 20, 8), Position = UDim2.fromOffset(10, 0), TextXAlignment = Enum.TextXAlignment.Left, TextWrapped = false, ZIndex = 9 })
		Ui.piece(row, "icons", 0, 16 + (5 - math.clamp(player[2], 0, 5)) * 8, 10, 8, { Position = UDim2.fromOffset(cell - 11, 0), ZIndex = 9 })
	end
	y += rows * 9 + 1
	if bottom ~= "" then
		y = block(bottom, y + 1, total) + 1
	end
	roll.Size = UDim2.fromOffset(total, y)
end

function PlayerList.show(on: boolean)
	roll.Visible = on
	if on and stale then
		draw()
	end
end
function PlayerList.step()
	if stale and roll.Visible then
		draw()
	end
end

return PlayerList

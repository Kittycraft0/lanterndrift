--!strict
-- All of the on-screen interface: menu, hotbar, hearts, bag windows and messages.
-- Measured in the pixels of a small screen and enlarged a whole number of times, so it stays sharp.
local UserInputService = game:GetService("UserInputService")
local Textures = require(game:GetService("ReplicatedStorage").Shared.Textures)
local SoundData = require(game:GetService("ReplicatedStorage").Shared.SoundData)
local Ui = require(script.Parent.Ui)
local ChatBox = require(script.Parent.ChatBox)
local Options = require(script.Parent.Options)
local PlayerList = require(script.Parent.PlayerList)

local Hud = {}

local INK, LAMP, PAPER, MUTED, ROSE, TEAL = Ui.INK, Ui.LAMP, Ui.PAPER, Ui.MUTED, Ui.ROSE, Ui.TEAL
local gui, make, text, piece, button, enlarged, fitScreen = Ui.gui, Ui.make, Ui.text, Ui.piece, Ui.button, Ui.enlarged, Ui.fit

Hud.onPlay = function(_mode: string) end
Hud.onSlot = function(_slot: number, _button: number, _shift: boolean) end
Hud.onHotbar = function(_index: number) end
Hud.onRespawn = function() end
Hud.onRetry = function() end
Hud.onMenu = function() end
-- Sends a report. Returns whether it was taken, and what to tell the player.
Hud.onReport = function(_kind: string, _words: string): (boolean, string)
	return false, ""
end

type Item = any -- { name, label, count, colour, wear, use, enchanted }, or 0 for an empty slot

-- Items ----------------------------------------------------------------------
type Cell = { button: TextButton, icon: ImageLabel, chip: Frame, count: TextLabel, wear: Frame, wearFill: Frame, glow: Frame }

local function cell(parent: Instance, x: number, y: number): Cell
	local b = make("TextButton", parent, { Text = "", Size = UDim2.fromOffset(16, 16), Position = UDim2.fromOffset(x, y), BackgroundColor3 = PAPER, BackgroundTransparency = 1, AutoButtonColor = false })
	local chip = make("Frame", b, { Size = UDim2.fromOffset(10, 10), Position = UDim2.fromOffset(3, 3), Visible = false })
	local icon = make("ImageLabel", b, { Size = UDim2.fromScale(1, 1), BackgroundTransparency = 1, ResampleMode = Enum.ResamplerMode.Pixelated, Visible = false })
	local glow = make("Frame", b, { Size = UDim2.fromOffset(16, 1), Position = UDim2.fromOffset(0, 15), BackgroundColor3 = Color3.fromHex("b36bff"), Visible = false })
	local wear = make("Frame", b, { Size = UDim2.fromOffset(13, 2), Position = UDim2.fromOffset(2, 13), BackgroundColor3 = Color3.new(0, 0, 0), Visible = false, ZIndex = 2 })
	local wearFill = make("Frame", wear, { Size = UDim2.fromOffset(13, 1), BackgroundColor3 = TEAL, ZIndex = 2 })
	local count = text(b, "", 7, { Size = UDim2.fromOffset(24, 8), Position = UDim2.fromOffset(-7, 9), TextXAlignment = Enum.TextXAlignment.Right, TextStrokeTransparency = 0, TextWrapped = false, ZIndex = 3 })
	return { button = b, icon = icon, chip = chip, count = count, wear = wear, wearFill = wearFill, glow = glow }
end

local function fill(c: Cell, item: Item)
	local there = type(item) == "table"
	c.button.Name = if there then item[2] else "Empty"
	c.count.Text = if there and item[3] > 1 then tostring(item[3]) else ""
	c.wear.Visible = there and item[5] < 1
	c.glow.Visible = there and item[7] == 1
	local asset, x, y = nil, 0, 0
	if there then
		asset, x, y = Textures.icon(item[1])
		c.chip.BackgroundColor3 = Color3.fromHex(item[4])
		c.wearFill.Size = UDim2.fromOffset(math.ceil(13 * item[5]), 1)
		c.wearFill.BackgroundColor3 = Color3.fromHSV(math.clamp(item[5], 0, 1) / 3, 1, 1)
	end
	c.chip.Visible = there and not asset
	c.icon.Visible = asset ~= nil
	if asset then
		c.icon.Image = asset
		c.icon.ImageRectOffset = Vector2.new(x, y)
		c.icon.ImageRectSize = Vector2.one * Textures.CELL
	end
end

-- In play --------------------------------------------------------------------
local CENTRE = Vector2.new(0.5, 0.5)
local play = make("Frame", gui, { Size = UDim2.fromScale(1, 1), BackgroundTransparency = 1, Visible = false })
local cross = make("Frame", play, { Size = UDim2.fromOffset(22, 22), Position = UDim2.fromScale(0.5, 0.5), AnchorPoint = CENTRE, BackgroundTransparency = 1 })
for _, size in { UDim2.fromOffset(20, 2), UDim2.fromOffset(2, 20) } do
	make("UIStroke", make("Frame", cross, { Size = size, Position = UDim2.fromScale(0.5, 0.5), AnchorPoint = CENTRE, BackgroundColor3 = PAPER, BackgroundTransparency = 0.1 }), { Color = Color3.new(0, 0, 0), Transparency = 0.7, Thickness = 1 })
end

-- 182 pixels wide, like the hotbar; everything else stands above it.
local lower = make("Frame", play, { Size = UDim2.fromOffset(182, 60), Position = UDim2.fromScale(0.5, 1), AnchorPoint = Vector2.new(0.5, 1), BackgroundTransparency = 1 })
enlarged(lower)
make("Frame", lower, { Size = UDim2.fromOffset(180, 20), Position = UDim2.fromOffset(1, 39), BackgroundColor3 = INK, BackgroundTransparency = 0.5 })
piece(lower, "widgets", 0, 0, 182, 22, { Position = UDim2.fromOffset(0, 38) })
local bar: { Cell } = {}
local barItems: { Item } = {}
for i = 1, 9 do
	bar[i] = cell(lower, 3 + (i - 1) * 20, 41)
	bar[i].button.Activated:Connect(function()
		Hud.onHotbar(i - 1)
	end)
end
local chosen = piece(lower, "widgets", 0, 22, 24, 24, { Position = UDim2.fromOffset(-1, 37), ZIndex = 4 })
local meters = make("Frame", lower, { Size = UDim2.fromScale(1, 1), BackgroundTransparency = 1 })

-- Ten pictures in a row, each empty, half or full.
type Row = { set: (number) -> (), show: (boolean) -> () }
local function row(x: number, y: number, step: number, sheetY: number, emptyX: number, fullX: number, halfX: number, sheet: string?): Row
	local from = sheet or "icons"
	local frame = make("Frame", meters, { Size = UDim2.fromOffset(81, 9), Position = UDim2.fromOffset(x, y), BackgroundTransparency = 1 })
	local tops: { ImageLabel } = {}
	for i = 1, 10 do
		local at = UDim2.fromOffset(if step > 0 then (i - 1) * 8 else 72 - (i - 1) * 8, 0)
		if emptyX >= 0 then
			piece(frame, from, emptyX, sheetY, 9, 9, { Position = at })
		end
		tops[i] = piece(frame, from, fullX, sheetY, 9, 9, { Position = at, ZIndex = 2 })
	end
	return {
		set = function(value: number)
			for i, image in tops do
				image.Visible = value > (i - 1) * 2
				image.ImageRectOffset = Vector2.new(if value >= i * 2 then fullX else halfX, sheetY) * 4
			end
		end,
		show = function(on: boolean)
			frame.Visible = on
		end,
	}
end
local hearts = row(0, 21, 1, 0, 16, 52, 61)
local food = row(101, 21, -1, 0, 0, 9, 18, "baguette")
local armour = row(0, 11, 1, 9, 16, 34, 25)
local bubbles = row(101, 11, -1, 18, -1, 16, 25)
armour.show(false)
bubbles.show(false)
make("Frame", meters, { Size = UDim2.fromOffset(182, 5), Position = UDim2.fromOffset(0, 31), BackgroundColor3 = INK, BackgroundTransparency = 0.4 })
piece(meters, "icons", 0, 64, 182, 5, { Position = UDim2.fromOffset(0, 31) })
local levelFill = piece(meters, "icons", 0, 69, 182, 5, { Position = UDim2.fromOffset(0, 31), ZIndex = 2 })
local levelText = text(meters, "", 8, { Size = UDim2.fromOffset(60, 8), Position = UDim2.fromOffset(61, 24), TextColor3 = Color3.fromHex("80ff20"), TextStrokeTransparency = 0, TextStrokeColor3 = Color3.new(0, 0, 0), ZIndex = 3 })
local held = text(play, "", 16, { Size = UDim2.fromOffset(600, 20), Position = UDim2.new(0.5, 0, 1, -170), AnchorPoint = Vector2.new(0.5, 1) })
local toast = text(play, "", 16, { Size = UDim2.new(0.7, 0, 0, 44), Position = UDim2.new(0.5, 0, 1, -196), AnchorPoint = Vector2.new(0.5, 1), TextColor3 = LAMP })
local red = make("Frame", gui, { Size = UDim2.fromScale(1, 1), BackgroundColor3 = ROSE, BackgroundTransparency = 1, ZIndex = 0 })
local keysHint = text(play, "E bag   Q drop   F other hand\nC zoom   F5 view\nF1 hide   F3 info   Tab players\nM menu   T chat", 13, { TextYAlignment = Enum.TextYAlignment.Bottom, Size = UDim2.fromOffset(440, 72), Position = UDim2.new(1, -8, 1, -6), AnchorPoint = Vector2.new(1, 1), TextXAlignment = Enum.TextXAlignment.Right, TextColor3 = MUTED, TextTransparency = 0.2 })

-- Bag and containers ---------------------------------------------------------
local shade = make("TextButton", gui, { Text = "", Size = UDim2.fromScale(1, 1), BackgroundColor3 = Color3.fromHex("0c0c10"), BackgroundTransparency = 0.35, AutoButtonColor = false, Visible = false, Modal = true })
local window = make("TextButton", shade, { Text = "", AutoButtonColor = false, AnchorPoint = CENTRE, Position = UDim2.fromScale(0.5, 0.5), BackgroundColor3 = Color3.fromHex("5b5653"), BackgroundTransparency = 1 })
enlarged(window)
local cells: { [number]: Cell } = {}
local shownLayout = ""
local over: number? = nil -- the slot under the mouse
local carried = make("Frame", gui, { Size = UDim2.fromOffset(16, 16), AnchorPoint = CENTRE, BackgroundTransparency = 1, Visible = false, ZIndex = 20 })
enlarged(carried)
local carriedCell = cell(carried, 0, 0)
carriedCell.button.Active = false
carriedCell.button.Interactable = false
local tip = text(gui, "", 14, { Size = UDim2.fromOffset(20, 26), AutomaticSize = Enum.AutomaticSize.X, BackgroundTransparency = 0.06, BackgroundColor3 = Color3.fromHex("140514"), TextWrapped = false, Visible = false, ZIndex = 30 })
make("UIPadding", tip, { PaddingLeft = UDim.new(0, 8), PaddingRight = UDim.new(0, 8) })
make("UIStroke", tip, { Color = Color3.fromHex("38106e"), Thickness = 2, ApplyStrokeMode = Enum.ApplyStrokeMode.Border })
local windowItems: { Item } = {}

type Panel = { sheet: string, height: number, title: string, main: number, places: { [number]: { number } }, rows: number? }

-- Where each slot is on the picture of its window. Slot numbers are the server's.
local function layout(kind: string, start: number, total: number): Panel
	local places: { [number]: { number } } = {}
	local function is(word: string): boolean
		return string.find(kind, word, 1, true) ~= nil
	end
	local function grid(first: number, x: number, y: number, wide: number, high: number)
		for i = 0, wide * high - 1 do
			places[first + i] = { x + i % wide * 18, y + i // wide * 18 }
		end
	end
	local panel: any
	if is("inventory") and start == 9 then
		grid(5, 8, 8, 1, 4)
		grid(1, 98, 18, 2, 2)
		places[0] = { 154, 28 }
		places[45] = { 77, 62 }
		panel = { sheet = "inventory", height = 166, title = "", main = 84, places = places }
	elseif is("crafting") and start == 10 then
		grid(1, 30, 17, 3, 3)
		places[0] = { 124, 35 }
		panel = { sheet = "crafting_table", height = 166, title = "Crafting", main = 84, places = places }
	elseif start == 3 and (is("furnace") or is("smoker")) then
		places[0], places[1], places[2] = { 56, 17 }, { 56, 53 }, { 116, 35 }
		panel = { sheet = "furnace", height = 166, title = "Furnace", main = 84, places = places }
	elseif start == 3 and is("anvil") then
		places[0], places[1], places[2] = { 27, 47 }, { 76, 47 }, { 134, 47 }
		panel = { sheet = "anvil", height = 166, title = "", main = 84, places = places }
	elseif start == 3 and is("grindstone") then
		places[0], places[1], places[2] = { 49, 19 }, { 49, 40 }, { 129, 34 }
		panel = { sheet = "grindstone", height = 166, title = "Repair", main = 84, places = places }
	elseif start == 2 and is("stonecutter") then
		places[0], places[1] = { 20, 33 }, { 143, 33 }
		panel = { sheet = "stonecutter", height = 166, title = "Stonecutter", main = 84, places = places }
	elseif start == 2 and is("enchant") then
		places[0], places[1] = { 15, 47 }, { 35, 47 }
		panel = { sheet = "enchanting_table", height = 166, title = "Enchant", main = 84, places = places }
	elseif start == 5 and is("hopper") then
		grid(0, 44, 20, 5, 1)
		panel = { sheet = "hopper", height = 133, title = "Hopper", main = 51, places = places }
	elseif start == 5 and is("brewing") then
		places[0], places[1], places[2], places[3], places[4] = { 56, 51 }, { 79, 58 }, { 102, 51 }, { 79, 17 }, { 17, 17 }
		panel = { sheet = "brewing_stand", height = 166, title = "", main = 84, places = places }
	elseif start == 9 and is("3x3") then
		grid(0, 62, 17, 3, 3)
		panel = { sheet = "dispenser", height = 166, title = "Dispenser", main = 84, places = places }
	else
		local rows = math.clamp(math.ceil(start / 9), 1, 6)
		for i = 0, start - 1 do
			places[i] = { 8 + i % 9 * 18, 18 + i // 9 * 18 }
		end
		panel = { sheet = "generic_54", height = 114 + rows * 18, title = if is("generic") or is("shulker") then "Chest" else "Container", main = 32 + rows * 18, places = places, rows = rows }
	end
	for i = 0, 35 do
		if start + i < total then
			places[start + i] = { 8 + i % 9 * 18, panel.main + (if i >= 27 then 58 else i // 9 * 18) }
		end
	end
	return panel :: Panel
end

local function showTip()
	local item = if over then windowItems[over + 1] else nil
	tip.Visible = (shade.Visible :: boolean) and type(item) == "table" and not (carried.Visible :: boolean)
	if type(item) == "table" then
		tip.Text = item[2]
		tip.TextColor3 = if item[7] == 1 then Color3.fromHex("7af6ff") else PAPER
	end
end

function Hud.window(kind: string, start: number, slots: { Item }, cursor: Item)
	local key = `{kind}/{start}/{#slots}`
	if key ~= shownLayout then
		shownLayout = key
		over = nil
		table.clear(cells)
		for _, child in window:GetChildren() do
			if child:IsA("GuiObject") then
				child:Destroy()
			end
		end
		local panel = layout(kind, start, #slots)
		window.Size = UDim2.fromOffset(176, panel.height)
		-- Under the picture, for as long as it has not loaded.
		make("Frame", window, { Size = UDim2.new(1, -4, 1, -4), Position = UDim2.fromOffset(2, 2), BackgroundColor3 = Color3.fromHex("5b5653"), ZIndex = 0 })
		if panel.rows then
			local top = 17 + panel.rows * 18
			piece(window, panel.sheet, 0, 0, 176, top, {})
			piece(window, panel.sheet, 0, 126, 176, 96, { Position = UDim2.fromOffset(0, top) })
		else
			piece(window, panel.sheet, 0, 0, 176, panel.height, {})
		end
		text(window, panel.title, 7, { Size = UDim2.fromOffset(150, 9), Position = UDim2.fromOffset(8, 5), TextXAlignment = Enum.TextXAlignment.Left, ZIndex = 2 })
		for index, place in panel.places do
			local c = cell(window, place[1], place[2])
			c.button.ZIndex = 3
			cells[index] = c
			local function click(which: number)
				Hud.onSlot(index, which, UserInputService:IsKeyDown(Enum.KeyCode.LeftShift))
			end
			c.button.MouseButton1Click:Connect(function()
				click(0)
			end)
			c.button.MouseButton2Click:Connect(function()
				click(1)
			end)
			c.button.MouseEnter:Connect(function()
				over = index
				c.button.BackgroundTransparency = 0.5
				showTip()
			end)
			c.button.MouseLeave:Connect(function()
				c.button.BackgroundTransparency = 1
				if over == index then
					over = nil
					showTip()
				end
			end)
		end
	end
	windowItems = slots
	for index, c in cells do
		fill(c, slots[index + 1])
	end
	fill(carriedCell, cursor)
	carried.Visible = shade.Visible and type(cursor) == "table"
	showTip()
end

-- The slot under the mouse, for number keys.
function Hud.hovered(): number?
	return if shade.Visible then over else nil
end

function Hud.showWindow(open: boolean)
	shade.Visible = open
	tip.Visible = false
	if not open then
		carried.Visible = false
	end
end

function Hud.windowShown(): boolean
	return shade.Visible
end

-- Clicking outside the window drops what is being carried.
shade.MouseButton1Click:Connect(function()
	if carried.Visible then
		Hud.onSlot(-999, 0, false)
	end
end)

-- Screens in front of the world ----------------------------------------------
-- A column of buttons and words in the middle of the screen, 200 wide and more to both sides.
local function column(parent: Instance, height: number): Frame
	local frame = make("Frame", parent, { Size = UDim2.fromOffset(310, height), Position = UDim2.fromScale(0.5, 0.5), AnchorPoint = CENTRE, BackgroundTransparency = 1 })
	enlarged(frame)
	return frame
end
local function line(parent: Instance, words: string, size: number, y: number, props: { [string]: any }?): TextLabel
	local label = text(parent, words, size, { Size = UDim2.fromOffset(310, size + 2), Position = UDim2.fromOffset(0, y) })
	for name, value in props or {} do
		(label :: any)[name] = value
	end
	return label
end

local fallen = make("Frame", gui, { Size = UDim2.fromScale(1, 1), BackgroundColor3 = Color3.fromHex("5a0f12"), BackgroundTransparency = 0.4, Visible = false })
local fallenColumn = column(fallen, 90)
line(fallenColumn, "You Died!", 16, 0)
button(fallenColumn, "Respawn", 155, 42, 200, { Modal = true }).Activated:Connect(function()
	Hud.onRespawn()
end)
button(fallenColumn, "Title Screen", 155, 66, 200).Activated:Connect(function()
	Hud.onMenu()
end)

-- Dark earth behind everything that covers the world.
local function earth(props: { [string]: any }): any
	local back = make("ImageLabel", gui, {
		Size = UDim2.fromScale(1, 1), BackgroundColor3 = Color3.fromHex("241b14"), Image = Textures.asset("dirt") or "", ImageColor3 = Color3.fromHex("4c4c4c"),
		ScaleType = Enum.ScaleType.Tile, TileSize = UDim2.fromOffset(64, 64), ResampleMode = Enum.ResamplerMode.Pixelated,
	})
	for name, value in props do
		back[name] = value
	end
	return back
end
local CREDIT = "Created by kittycraft0"
local showOptions: (boolean) -> ()
local showReport: (boolean) -> ()

local menu = earth({})
local menuColumn = column(menu, 170)
line(menuColumn, "LANTERNDRIFT", 24, 6, { TextStrokeTransparency = 0 })
line(menuColumn, CREDIT, 8, 36, { TextColor3 = LAMP })
button(menuColumn, "Join the Minecraft server", 155, 64, 200, { Modal = true }).Activated:Connect(function()
	Hud.onPlay("server")
end)
button(menuColumn, "Practice isles (offline)", 155, 88, 200).Activated:Connect(function()
	Hud.onPlay("island")
end)
button(menuColumn, "Options...", 105, 120, 98).Activated:Connect(function()
	showOptions(true)
end)
button(menuColumn, "Report...", 206, 120, 98).Activated:Connect(function()
	showReport(true)
end)
text(menu, "Unofficial. Not made by or connected with Mojang or Microsoft.", 10, { Size = UDim2.new(1, 0, 0, 16), Position = UDim2.new(0, 0, 1, -28), TextTransparency = 0.25 })

local veil = earth({ Visible = false })
text(veil, CREDIT, 12, { Size = UDim2.new(1, 0, 0, 16), Position = UDim2.new(0, 0, 1, -28), TextColor3 = LAMP })
local veilColumn = column(veil, 120)
local veilText = line(veilColumn, "", 8, 0, { Size = UDim2.fromOffset(310, 60), TextYAlignment = Enum.TextYAlignment.Bottom })
local again = button(veilColumn, "Try again", 155, 72, 200, { Visible = false })
button(veilColumn, "Back to menu", 155, 96, 200, { Modal = true }).Activated:Connect(function()
	Hud.onMenu()
end)
again.Activated:Connect(function()
	Hud.onRetry()
end)

-- The game menu (M). Escape belongs to Roblox.
local rest = make("TextButton", gui, { Text = "", AutoButtonColor = false, Size = UDim2.fromScale(1, 1), BackgroundColor3 = Color3.fromHex("0c0c10"), BackgroundTransparency = 0.35, Visible = false, Modal = true, ZIndex = 10 })
local restColumn = column(rest, 150)
line(restColumn, "Game Menu", 8, 0)
button(restColumn, "Back to Game", 155, 22, 200).Activated:Connect(function()
	rest.Visible = false
end)
button(restColumn, "Options...", 105, 46, 98).Activated:Connect(function()
	showOptions(true)
end)
button(restColumn, "Chat", 206, 46, 98).Activated:Connect(function()
	rest.Visible = false
	ChatBox.open("")
end)
button(restColumn, "Report a Problem...", 155, 70, 200).Activated:Connect(function()
	showReport(true)
end)
button(restColumn, "Disconnect", 155, 102, 200).Activated:Connect(function()
	rest.Visible = false
	Hud.onMenu()
end)

-- Options -------------------------------------------------------------------
local settings = earth({ Visible = false, ZIndex = 11 })
settings.Active = true
local settingsColumn = column(settings, 190)
line(settingsColumn, "Options", 8, 0)
local refreshers: { () -> () } = {}
local all = Options :: any
-- A button that goes through a few choices.
local function choice(x: number, y: number, title: string, name: string, values: { { any } })
	local b = button(settingsColumn, "", x, y, 150)
	local function refresh()
		for _, pair in values do
			if pair[1] == all[name] then
				Ui.write(b, `{title}: {pair[2]}`, 150)
			end
		end
	end
	b.Activated:Connect(function()
		for i, pair in values do
			if pair[1] == all[name] then
				Options.set(name, values[i % #values + 1][1])
				break
			end
		end
		refresh()
	end)
	table.insert(refreshers, refresh)
end
local function slide(x: number, y: number, low: number, high: number, step: number, name: string, show: (number) -> string)
	local set = Ui.slider(settingsColumn, x, y, 150, low, high, step, all[name], show, function(value)
		Options.set(name, value)
	end)
	table.insert(refreshers, function()
		set(all[name])
	end)
end
local LEFT, RIGHT = 77, 233
choice(LEFT, 18, "Crouch", "sneak", { { "hold", "Hold" }, { "toggle", "Toggle" } })
choice(RIGHT, 18, "Run", "sprint", { { "hold", "Hold" }, { "toggle", "Toggle" } })
slide(LEFT, 42, 0.2, 3, 0.05, "turn", function(v)
	return `Mouse speed: {math.round(v * 100)}%`
end)
slide(RIGHT, 42, 50, 110, 1, "fov", function(v)
	return `Field of view: {v}`
end)
local VIEWS = { 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64 }
do
	local function step(): number
		for i, chunks in VIEWS do
			if chunks >= all.view then
				return i
			end
		end
		return #VIEWS
	end
	local set = Ui.slider(settingsColumn, LEFT, 66, 150, 1, #VIEWS, 1, step(), function(i)
		local chunks = VIEWS[i]
		return `View: {chunks} chunks` .. (if chunks >= 48 then ", may lag" elseif chunks > 16 then ", more memory" else "")
	end, function(i)
		Options.set("view", VIEWS[i])
	end)
	table.insert(refreshers, function()
		set(step())
	end)
end
slide(RIGHT, 66, 0, 1, 0.05, "volume", function(v)
	return if v <= 0 then "Sound: off" else `Sound: {math.round(v * 100)}%`
end)
choice(LEFT, 90, "View bobbing", "bob", { { true, "ON" }, { false, "OFF" } })
choice(RIGHT, 90, "Key hints", "hints", { { true, "ON" }, { false, "OFF" } })
local looks: { { any } } = {}
for _, pack in Textures.packs do
	table.insert(looks, { pack.id, pack.title })
end
choice(LEFT, 114, "Textures", "pack", looks)
slide(RIGHT, 114, 0, 1, 0.05, "bright", function(v)
	return if v <= 0 then "Brightness: moody" elseif v >= 1 then "Brightness: bright" else `Brightness: {math.round(v * 100)}%`
end)
local credits = earth({ Visible = false, ZIndex = 12 })
credits.Active = true
button(settingsColumn, "Credits...", 104, 146, 98).Activated:Connect(function()
	credits.Visible = true
end)
button(settingsColumn, "Done", 206, 146, 98).Activated:Connect(function()
	showOptions(false)
end)
-- The licences of the pictures and the recordings ask for these names.
text(credits, table.concat({
	CREDIT, "",
	"PICTURES. Refined Textures by awuuwa, after REFI Textures by MysticTempest. Pixel Perfection CE by XSSheep and contributors. Licence: CC BY-SA 4.0, creativecommons.org/licenses/by-sa/4.0. Enlarged, recoloured, completed.", "",
	"SOUNDS. " .. SoundData.credits .. ". Shortened, evened out and joined. Licences: creativecommons.org/licenses", "",
	"Unofficial. Not made by or connected with Mojang or Microsoft.",
}, "\n"), 12, { Size = UDim2.new(1, -80, 1, -130), Position = UDim2.fromOffset(40, 40), TextScaled = true, TextXAlignment = Enum.TextXAlignment.Left, TextYAlignment = Enum.TextYAlignment.Top, ZIndex = 12 })
local creditsColumn = make("Frame", credits, { Size = UDim2.fromOffset(200, 20), Position = UDim2.new(0.5, 0, 1, -16), AnchorPoint = Vector2.new(0.5, 1), BackgroundTransparency = 1, ZIndex = 12 })
enlarged(creditsColumn)
button(creditsColumn, "Done", 100, 0, 200, { ZIndex = 12 }).Activated:Connect(function()
	credits.Visible = false
end)

-- The report form -------------------------------------------------------------
local LONGEST = 400
local TOPICS = { { "bug", "Something is broken" }, { "slow", "The game is slow" }, { "idea", "An idea" }, { "other", "Something else" } }
local report = earth({ Visible = false, ZIndex = 12 })
report.Active = true
local reportColumn = column(report, 200)
line(reportColumn, "Report a Problem", 8, 0)
local topic = 1
local topicButton = button(reportColumn, "", 155, 14, 300)
local function showTopic()
	Ui.write(topicButton, `About: {TOPICS[topic][2]}`, 300)
end
topicButton.Activated:Connect(function()
	topic = topic % #TOPICS + 1
	showTopic()
end)
showTopic()
local reportBox = make("TextBox", reportColumn, {
	Size = UDim2.fromOffset(300, 92), Position = UDim2.fromOffset(5, 38), BackgroundColor3 = Color3.new(0, 0, 0), BackgroundTransparency = 0.35,
	Font = Ui.PIXELS, TextSize = 7, TextColor3 = PAPER, Text = "", PlaceholderText = "What happened, and what did you do just before?", PlaceholderColor3 = MUTED,
	TextXAlignment = Enum.TextXAlignment.Left, TextYAlignment = Enum.TextYAlignment.Top, TextWrapped = true, MultiLine = true, ClearTextOnFocus = false, ClipsDescendants = true,
})
make("UIStroke", reportBox, { Color = MUTED, Thickness = 1, ApplyStrokeMode = Enum.ApplyStrokeMode.Border })
make("UIPadding", reportBox, { PaddingLeft = UDim.new(0, 4), PaddingRight = UDim.new(0, 4), PaddingTop = UDim.new(0, 4), PaddingBottom = UDim.new(0, 4) })
local reportNote = line(reportColumn, "", 6, 134, { Size = UDim2.fromOffset(310, 26) })
local HINT = "Goes to the makers of the game with your place in the world. Leave out names, ages and addresses."
local function hint()
	reportNote.TextColor3 = MUTED
	reportNote.Text = `{utf8.len(reportBox.Text) or 0}/{LONGEST}  {HINT}`
end
reportBox:GetPropertyChangedSignal("Text"):Connect(function()
	local cut = utf8.offset(reportBox.Text, LONGEST + 1)
	if cut and cut <= #reportBox.Text then
		reportBox.Text = string.sub(reportBox.Text, 1, cut - 1)
	end
	hint()
end)
local sending = false
local sendButton = button(reportColumn, "Send", 104, 168, 98)
sendButton.Activated:Connect(function()
	if sending then
		return
	end
	local words = string.match(reportBox.Text, "^%s*(.-)%s*$") or ""
	if (utf8.len(words) or 0) < 8 then
		reportNote.TextColor3 = ROSE
		reportNote.Text = "Please write a little more, so we can find it."
		return
	end
	sending = true
	reportNote.TextColor3 = PAPER
	reportNote.Text = "Sending..."
	local ok, taken, answer = pcall(Hud.onReport, TOPICS[topic][1], words)
	sending = false
	if ok and taken then
		reportBox.Text = ""
	end
	reportNote.TextColor3 = if ok and taken then TEAL else ROSE
	reportNote.Text = if ok then answer else "The report did not get through. Try again in a moment."
end)
button(reportColumn, "Back", 206, 168, 98).Activated:Connect(function()
	showReport(false)
end)
showReport = function(on: boolean)
	report.Visible = on
	if on then
		if not sending then
			hint()
		end
	else
		reportBox:ReleaseFocus()
	end
end

showOptions = function(on: boolean)
	settings.Visible = on
	showReport(false)
	credits.Visible = false
	for _, refresh in refreshers do
		refresh()
	end
end
function Hud.showOptions(on: boolean)
	showOptions(on)
end

function Hud.toggleRest()
	rest.Visible = not rest.Visible
end

function Hud.screen(name: string, words: string?, canRetry: boolean?)
	menu.Visible = name == "menu"
	veil.Visible = name == "wait"
	play.Visible = name == "play"
	ChatBox.show(name == "play")
	if name ~= "play" then
		Hud.showWindow(false)
		fallen.Visible = false
		rest.Visible = false
		PlayerList.show(false)
	end
	veilText.Text = words or ""
	again.Visible = canRetry == true
end

function Hud.fallen(on: boolean)
	fallen.Visible = on
	if on then
		rest.Visible = false
	end
end

function Hud.needsMouse(): boolean
	return menu.Visible or veil.Visible or fallen.Visible or shade.Visible or rest.Visible or settings.Visible or report.Visible or ChatBox.isOpen()
end

-- Choosing how blocks look. Shown whenever the mouse is free, except over the options and the chat.
local packs = make("Frame", gui, { Size = UDim2.fromOffset(170, 20), Position = UDim2.new(1, -6, 0, 6), AnchorPoint = Vector2.new(1, 0), BackgroundTransparency = 1, ZIndex = 20, Visible = false })
enlarged(packs)
local packButton = button(packs, "", 85, 0, 170, { ZIndex = 21 })
local packList = make("Frame", packs, { Size = UDim2.fromOffset(170, #Textures.packs * 21), Position = UDim2.fromOffset(0, 21), BackgroundTransparency = 1, ZIndex = 21, Visible = false })
local function showPack()
	for _, pack in Textures.packs do
		if pack.id == Textures.current then
			Ui.write(packButton, `Textures: {pack.title} {if packList.Visible then "-" else "+"}`, 170)
		end
	end
end
packButton.Activated:Connect(function()
	packList.Visible = not packList.Visible
	showPack()
end)
for i, pack in Textures.packs do
	button(packList, pack.title, 85, (i - 1) * 21, 170, { ZIndex = 22 }).Activated:Connect(function()
		Options.set("pack", pack.id)
		packList.Visible = false
	end)
end
showPack()

-- Titles, the side scoreboard and boss bars ----------------------------------
local bigTitle = text(play, "", 44, { Size = UDim2.new(0.9, 0, 0, 60), Position = UDim2.new(0.5, 0, 0.32, 0), AnchorPoint = CENTRE, TextColor3 = LAMP, TextStrokeTransparency = 0.5, TextStrokeColor3 = INK })
local smallTitle = text(play, "", 22, { Size = UDim2.new(0.9, 0, 0, 50), Position = UDim2.new(0.5, 0, 0.32, 52), AnchorPoint = CENTRE, TextStrokeTransparency = 0.5, TextStrokeColor3 = INK })
local titleIn, titleStay, titleOut = 0.5, 3.5, 1
local titleAt = -math.huge

function Hud.title(which: number, words: string)
	if which == 1 then
		bigTitle.Text = words
		titleAt = os.clock()
	else
		smallTitle.Text = words
	end
end

function Hud.titleTimes(fadeIn: number, stay: number, fadeOut: number)
	titleIn, titleStay, titleOut = math.clamp(fadeIn / 20, 0, 10), math.clamp(stay / 20, 0, 60), math.clamp(fadeOut / 20, 0, 10)
end

function Hud.titleClear()
	bigTitle.Text, smallTitle.Text = "", ""
	titleAt = -math.huge
end

local function stepTitle()
	local age = os.clock() - titleAt
	local shown = 0
	if age < titleIn then
		shown = age / titleIn
	elseif age < titleIn + titleStay then
		shown = 1
	elseif age < titleIn + titleStay + titleOut then
		shown = 1 - (age - titleIn - titleStay) / titleOut
	elseif titleAt > -math.huge then
		-- A small title sent ahead of its big one stays hidden until that one arrives.
		Hud.titleClear()
	end
	for _, label in { bigTitle, smallTitle } do
		label.TextTransparency = 1 - shown
		label.TextStrokeTransparency = 1 - shown * 0.5
	end
end

local side = make("Frame", play, { Size = UDim2.fromOffset(210, 0), Position = UDim2.new(1, -12, 0.45, 0), AnchorPoint = Vector2.new(1, 0.5), BackgroundColor3 = Color3.new(0, 0, 0), BackgroundTransparency = 0.6, Visible = false })
local sideRows: { Instance } = {}

function Hud.sidebar(title: string, rows: { any })
	for _, row in sideRows do
		row:Destroy()
	end
	table.clear(sideRows)
	side.Visible = title ~= "" or #rows > 0
	side.Size = UDim2.fromOffset(210, 36 + #rows * 20)
	table.insert(sideRows, text(side, title, 11, { Size = UDim2.new(1, -16, 0, 24), Position = UDim2.fromOffset(8, 4), TextColor3 = LAMP, TextWrapped = false, TextTruncate = Enum.TextTruncate.AtEnd }))
	for i, row in rows do
		local y = 10 + i * 20
		table.insert(sideRows, text(side, row[1], 10, { Size = UDim2.new(1, -56, 0, 20), Position = UDim2.fromOffset(10, y), TextXAlignment = Enum.TextXAlignment.Left, TextWrapped = false, TextTruncate = Enum.TextTruncate.AtEnd }))
		table.insert(sideRows, text(side, row[2], 10, { Size = UDim2.fromOffset(38, 20), Position = UDim2.new(1, -46, 0, y), TextXAlignment = Enum.TextXAlignment.Right, TextColor3 = TEAL, TextWrapped = false }))
	end
end

local bossFrames: { Instance } = {}
function Hud.bosses(list: { any })
	for _, frame in bossFrames do
		frame:Destroy()
	end
	table.clear(bossFrames)
	for i, boss in list do
		local frame = make("Frame", play, { Size = UDim2.fromOffset(320, 30), Position = UDim2.new(0.5, 0, 0, 44 + (i - 1) * 36), AnchorPoint = Vector2.new(0.5, 0), BackgroundTransparency = 1 })
		text(frame, boss[1], 11, { Size = UDim2.new(1, 0, 0, 18), TextStrokeTransparency = 0.6, TextWrapped = false })
		local back = make("Frame", frame, { Size = UDim2.new(1, 0, 0, 8), Position = UDim2.fromOffset(0, 20), BackgroundColor3 = INK, BackgroundTransparency = 0.2 })
		make("Frame", back, { Size = UDim2.fromScale(math.clamp(boss[2], 0, 1), 1), BackgroundColor3 = Color3.fromHex("d64ad0") })
		table.insert(bossFrames, frame)
	end
end

-- What F3 shows --------------------------------------------------------------
local facts = text(play, "", 11, { Size = UDim2.fromOffset(620, 200), Position = UDim2.fromOffset(8, 60), TextXAlignment = Enum.TextXAlignment.Left, TextYAlignment = Enum.TextYAlignment.Top, Visible = false })
function Hud.facts(words: string?)
	facts.Visible = words ~= nil
	facts.Text = words or ""
end

-- F1 hides everything but the world.
local bare = false
function Hud.toggleBare(): boolean
	bare = not bare
	return bare
end
function Hud.isBare(): boolean
	return bare
end

local toastUntil = 0
function Hud.toast(words: string, seconds: number?)
	toast.Text = words
	toastUntil = os.clock() + (seconds or 3)
end

local heldUntil = 0
local selected = 1

function Hud.setBar(items: { Item })
	local before = barItems[selected]
	barItems = items
	for i, c in bar do
		fill(c, items[i])
	end
	local now = items[selected]
	if type(now) == "table" and (type(before) ~= "table" or before[2] ~= now[2]) then
		held.Text = now[2]
		heldUntil = os.clock() + 2
	end
end

function Hud.item(): Item
	return barItems[selected]
end

-- The hotbar place of an item with this name, for the middle mouse button.
function Hud.find(label: string): number?
	for i, item in barItems do
		if type(item) == "table" and item[2] == label then
			return i - 1
		end
	end
	return nil
end

function Hud.select(index: number)
	if selected ~= index + 1 then
		selected = index + 1
		local item = barItems[selected]
		held.Text = if type(item) == "table" then item[2] else ""
		heldUntil = os.clock() + 2
	end
	chosen.Position = UDim2.fromOffset(-1 + (selected - 1) * 20, 37)
end

function Hud.selected(): number
	return selected - 1
end

function Hud.setHealth(health: number, hunger: number, breath: number, plates: number?)
	hearts.set(math.ceil(health))
	food.set(hunger)
	bubbles.show(breath < 20)
	bubbles.set(breath)
	armour.show((plates or 0) > 0)
	armour.set(plates or 0)
end

function Hud.setLevel(level: number, progress: number)
	levelText.Text = if level > 0 then tostring(level) else ""
	local wide = math.floor(182 * math.clamp(progress, 0, 1))
	levelFill.Size = UDim2.fromOffset(wide, 5)
	levelFill.ImageRectSize = Vector2.new(wide, 5) * 4
end

function Hud.setMeters(on: boolean)
	meters.Visible = on
end

-- Icons and the menu follow the chosen pictures.
function Hud.repaint()
	showPack()
	local earthPicture = Textures.asset("dirt") or ""
	for _, back in { menu, veil, settings, credits, report } do
		back.Image = earthPicture
	end
	for i, c in bar do
		fill(c, barItems[i])
	end
	for index, c in cells do
		fill(c, windowItems[index + 1])
	end
end

local pain = 0
function Hud.hurt()
	pain = 0.35
end

function Hud.step(dt: number)
	fitScreen()
	ChatBox.step()
	PlayerList.step()
	packs.Visible = Hud.needsMouse() and not settings.Visible and not report.Visible and not ChatBox.isOpen()
	lower.Visible = not bare
	cross.Visible = not bare
	keysHint.Visible = not bare and Options.hints
	pain = math.max(0, pain - dt)
	red.BackgroundTransparency = 1 - pain
	stepTitle()
	if os.clock() > toastUntil then
		toast.Text = ""
	end
	held.Visible = os.clock() < heldUntil and not bare
	held.TextTransparency = math.clamp(1 - (heldUntil - os.clock()) * 2, 0, 1)
	local at = UserInputService:GetMouseLocation()
	carried.Position = UDim2.fromOffset(at.X, at.Y)
	tip.Position = UDim2.fromOffset(at.X + 16, at.Y - 30)
end

fitScreen()
Hud.setHealth(20, 20, 20, 0)
Hud.setLevel(0, 0)
Hud.select(0)

return Hud

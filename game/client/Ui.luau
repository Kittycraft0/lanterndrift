--!strict
-- What every part of the interface is made of. Measured in the pixels of a small screen and enlarged a
-- whole number of times, so it stays sharp.
local Players = game:GetService("Players")
local UserInputService = game:GetService("UserInputService")
local Workspace = game:GetService("Workspace")
local Textures = require(game:GetService("ReplicatedStorage").Shared.Textures)

local Ui = {}

Ui.INK = Color3.fromHex("1d1a1f")
Ui.LAMP = Color3.fromHex("ffe27a")
Ui.PAPER = Color3.fromHex("ffffff")
Ui.MUTED = Color3.fromHex("c4bfc4")
Ui.ROSE = Color3.fromHex("e0474c")
Ui.TEAL = Color3.fromHex("8ff06a")
Ui.SHADOW = Color3.fromHex("2a262a")
Ui.PIXELS = Enum.Font.Arcade

local gui = Instance.new("ScreenGui")
Ui.gui = gui
gui.Name = "Lanterndrift"
gui.ResetOnSpawn = false
gui.IgnoreGuiInset = true
gui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")

local function make(class: string, parent: Instance, props: { [string]: any }): any
	local object = Instance.new(class :: any) :: any
	if object:IsA("GuiObject") then
		object.BorderSizePixel = 0
	end
	for name, value in props do
		object[name] = value
	end
	object.Parent = parent
	return object
end

local function text(parent: Instance, words: string, size: number, props: { [string]: any }): TextLabel
	local label = make("TextLabel", parent, {
		BackgroundTransparency = 1,
		Text = words,
		TextSize = size,
		TextColor3 = Ui.PAPER,
		TextStrokeColor3 = Ui.SHADOW,
		TextStrokeTransparency = 0.2,
		Font = Ui.PIXELS,
		TextWrapped = true,
	})
	for name, value in props do
		label[name] = value
	end
	return label
end

-- A piece of a sheet of the interface. The sheets are four times enlarged.
local function piece(parent: Instance, sheet: string, x: number, y: number, w: number, h: number, props: { [string]: any }): ImageLabel
	local image = make("ImageLabel", parent, {
		BackgroundTransparency = 1,
		Image = Textures.ui(sheet) or "",
		ImageRectOffset = Vector2.new(x, y) * 4,
		ImageRectSize = Vector2.new(w, h) * 4,
		Size = UDim2.fromOffset(w, h),
		ResampleMode = Enum.ResamplerMode.Pixelated,
	})
	for name, value in props do
		image[name] = value
	end
	return image
end

-- The font is as wide as it is high; long words get smaller letters.
function Ui.write(b: TextButton | TextLabel, words: string, wide: number)
	b.Text = words
	b.TextSize = math.clamp((wide - 10) // math.max(1, #words), 5, 8)
end

Ui.onClick = function() end -- the sound of a button

-- A button, 20 high like all of them. x and y are its middle and its top.
local function button(parent: Instance, words: string, x: number, y: number, wide: number, props: { [string]: any }?): TextButton
	local b = make("TextButton", parent, {
		Text = words,
		Font = Ui.PIXELS,
		TextColor3 = Ui.PAPER,
		TextStrokeColor3 = Ui.SHADOW,
		TextStrokeTransparency = 0.2,
		Size = UDim2.fromOffset(wide, 20),
		Position = UDim2.fromOffset(x - wide / 2, y),
		BackgroundColor3 = Color3.fromHex("575152"),
		BackgroundTransparency = 0.15,
		AutoButtonColor = false,
	})
	Ui.write(b, words, wide)
	for name, value in props or {} do
		b[name] = value
	end
	-- The frame of the pack: its left and its right end.
	local half = wide / 2
	local left = piece(b, "widgets", 0, 66, half, 20, { ZIndex = b.ZIndex })
	local right = piece(b, "widgets", 200 - half, 66, half, 20, { Position = UDim2.fromOffset(half, 0), ZIndex = b.ZIndex })
	local function light(on: boolean)
		b.BackgroundColor3 = Color3.fromHex(if on then "6b76ad" else "575152")
		b.TextColor3 = if on then Ui.LAMP else Ui.PAPER
		left.ImageRectOffset = Vector2.new(0, if on then 86 else 66) * 4
		right.ImageRectOffset = Vector2.new(200 - half, if on then 86 else 66) * 4
	end
	b.MouseEnter:Connect(function()
		light(true)
	end)
	b.MouseLeave:Connect(function()
		light(false)
	end)
	b.Activated:Connect(function()
		light(false)
		Ui.onClick()
	end)
	return b
end

-- A bar to drag. show turns the value into words, change is told about every new value.
local dragging: ((number) -> ())? = nil
function Ui.slider(parent: Instance, x: number, y: number, wide: number, low: number, high: number, step: number, value: number, show: (number) -> string, change: (number) -> ()): (number) -> ()
	local b = button(parent, "", x, y, wide)
	local knob = make("Frame", b, { Size = UDim2.fromOffset(6, 18), BackgroundColor3 = Color3.fromHex("d8cfc0"), ZIndex = 2 })
	make("UIStroke", knob, { Color = Color3.fromHex("2a2024"), Thickness = 1 })
	local words = text(b, "", 8, { Size = UDim2.fromScale(1, 1), ZIndex = 3 })
	local function set(v: number)
		value = math.clamp(math.round((v - low) / step) * step + low, low, high)
		knob.Position = UDim2.fromOffset(1 + math.round((wide - 8) * (value - low) / (high - low)), 1)
		Ui.write(words, show(value), wide)
	end
	b.MouseButton1Down:Connect(function(mouseX: number)
		local function follow(at: number)
			local old = value
			set(low + (high - low) * math.clamp((at - b.AbsolutePosition.X) / math.max(1, b.AbsoluteSize.X), 0, 1))
			if value ~= old then
				change(value)
			end
		end
		dragging = follow
		follow(mouseX)
	end)
	set(value)
	return set
end
UserInputService.InputChanged:Connect(function(input)
	if dragging and input.UserInputType == Enum.UserInputType.MouseMovement then
		dragging(input.Position.X)
	end
end)
UserInputService.InputEnded:Connect(function(input)
	if input.UserInputType == Enum.UserInputType.MouseButton1 then
		dragging = nil
	end
end)

-- Everything that is enlarged with the screen.
local scales: { UIScale } = {}
local function enlarged(object: Instance)
	table.insert(scales, make("UIScale", object, { Scale = 1 }))
end
local lastView = Vector2.zero
local times = 1
-- How many times everything is enlarged.
function Ui.times(): number
	return times
end
local function fitScreen()
	local camera = Workspace.CurrentCamera
	local view = if camera then camera.ViewportSize else Vector2.new(1280, 720)
	if view ~= lastView then
		lastView = view
		times = math.clamp(math.floor(math.min(view.X / 400, view.Y / 280)), 1, 5)
		for _, scale in scales do
			scale.Scale = times
		end
	end
end

Ui.make, Ui.text, Ui.piece, Ui.button, Ui.enlarged, Ui.fit = make, text, piece, button, enlarged, fitScreen

return Ui

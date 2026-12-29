--!strict
-- The chat, bottom left. What players say goes through Roblox's own chat, which filters it and knows who
-- may talk; this only draws it.
local GuiService = game:GetService("GuiService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TextChatService = game:GetService("TextChatService")
local Ui = require(script.Parent.Ui)

local ChatBox = {}
ChatBox.onSay = function(_text: string) end -- everything we say, for the Minecraft server
ChatBox.onSecret = function(_text: string) end -- a line that starts with "!"; nobody else sees it

local WIDE, KEEP, STAY = 300, 100, 10
type Line = { label: TextLabel, at: number }
local lines: { Line } = {}
local byId: { [string]: Line } = {}
local count, open, times = 0, false, 0

local root = Ui.make("Frame", Ui.gui, { Size = UDim2.fromScale(1, 1), BackgroundTransparency = 1, Visible = false, ZIndex = 8 })
-- Behind everything while the chat is open: frees the mouse, and closes the chat when clicked.
local behind = Ui.make("TextButton", root, { Text = "", Size = UDim2.fromScale(1, 1), BackgroundTransparency = 1, AutoButtonColor = false, Modal = true, Visible = false })
local log = Ui.make("ScrollingFrame", root, { BackgroundTransparency = 1, AnchorPoint = Vector2.new(0, 1), ScrollBarThickness = 0, ScrollingEnabled = false, ScrollingDirection = Enum.ScrollingDirection.Y, CanvasSize = UDim2.new() })
Ui.make("UIListLayout", log, { SortOrder = Enum.SortOrder.LayoutOrder })
local entry = Ui.make("TextBox", root, {
	Text = "", PlaceholderText = "", ClearTextOnFocus = false, Font = Ui.PIXELS, TextColor3 = Ui.PAPER, PlaceholderColor3 = Ui.MUTED, TextXAlignment = Enum.TextXAlignment.Left, TextTruncate = Enum.TextTruncate.None,
	BackgroundColor3 = Color3.new(0, 0, 0), BackgroundTransparency = 0.5, AnchorPoint = Vector2.new(0, 1), ClipsDescendants = true, Visible = false,
})
local entryPad = Ui.make("UIPadding", entry, {})
local chips = Ui.make("Frame", root, { BackgroundTransparency = 1, AnchorPoint = Vector2.new(0, 1), Visible = false, AutomaticSize = Enum.AutomaticSize.Y })
local chipLayout = Ui.make("UIListLayout", chips, { FillDirection = Enum.FillDirection.Horizontal, Wraps = true, SortOrder = Enum.SortOrder.LayoutOrder })

local function size(label: any)
	label.TextSize = 7 * times
	local pad = label:FindFirstChildOfClass("UIPadding")
	pad.PaddingLeft, pad.PaddingRight = UDim.new(0, 3 * times), UDim.new(0, 3 * times)
	pad.PaddingTop, pad.PaddingBottom = UDim.new(0, times), UDim.new(0, times)
end

local function arrange()
	times = Ui.times()
	log.Size = UDim2.fromOffset(WIDE * times, (if open then 150 else 90) * times)
	log.Position = UDim2.new(0, 2 * times, 1, -(if open then 34 else 48) * times)
	entry.Size = UDim2.new(1, -4 * times, 0, 12 * times)
	entry.Position = UDim2.new(0, 2 * times, 1, -2 * times)
	entry.TextSize = 7 * times
	entryPad.PaddingLeft = UDim.new(0, 3 * times)
	chips.Size = UDim2.new(1, -4 * times, 0, 0)
	chips.Position = UDim2.new(0, 2 * times, 1, -17 * times)
	chipLayout.Padding = UDim.new(0, 2 * times)
	for _, line in lines do
		size(line.label)
	end
	for _, chip in chips:GetChildren() do
		if chip:IsA("TextButton") then
			size(chip)
		end
	end
end

-- words may hold Roblox's markup; other people's text arrives with its marks already made harmless.
function ChatBox.add(words: string, colour: Color3?, id: string?)
	local line = if id then byId[id] else nil
	if line then
		line.label.Text = words
		return
	end
	count += 1
	local label = Ui.text(log, words, 7 * math.max(times, 1), {
		RichText = true, Size = UDim2.new(1, 0, 0, 0), AutomaticSize = Enum.AutomaticSize.Y, LayoutOrder = count, TextColor3 = colour or Ui.PAPER, TextXAlignment = Enum.TextXAlignment.Left,
		BackgroundColor3 = Color3.new(0, 0, 0), BackgroundTransparency = 0.5, TextStrokeTransparency = 0.4, TextStrokeColor3 = Color3.new(0, 0, 0),
	})
	Ui.make("UIPadding", label, {})
	size(label)
	local new = { label = label, at = os.clock() }
	table.insert(lines, new)
	if id then
		byId[id] = new
	end
	if #lines > KEEP then
		local old = table.remove(lines, 1) :: Line
		old.label:Destroy()
		for key, value in byId do
			if value == old then
				byId[key] = nil
			end
		end
	end
end

local function harmless(words: string): string
	return (string.gsub(string.gsub(string.gsub(words, "&", "&amp;"), "<", "&lt;"), ">", "&gt;"))
end

-- A line of the game itself.
function ChatBox.note(words: string, hex: string?)
	ChatBox.add(harmless(words), if hex and #hex == 6 then Color3.fromHex(hex) else nil)
end

-- Talking --------------------------------------------------------------------
local said: { string } = {}
local back = 0
local commands: { string } = {}

local WHY = {
	[Enum.TextChatMessageStatus.Floodchecked] = "You are sending messages too fast.",
	[Enum.TextChatMessageStatus.InvalidPrivacySettings] = "Roblox does not let your account chat. Check the chat and age settings of your Roblox account.",
	[Enum.TextChatMessageStatus.InvalidTextChannelPermissions] = "Roblox does not let your account chat here. Check the chat and age settings of your Roblox account.",
	[Enum.TextChatMessageStatus.MessageTooLong] = "That message is too long.",
	[Enum.TextChatMessageStatus.TextFilterFailed] = "Roblox could not check that message. Try again.",
	[Enum.TextChatMessageStatus.ModerationTimeout] = "Roblox has paused your chat for a while.",
}

local function channel(): any
	local channels = TextChatService:FindFirstChild("TextChannels")
	return channels and channels:FindFirstChild("RBXGeneral")
end

local function say(words: string)
	words = string.match(words, "^%s*(.-)%s*$") or ""
	if words == "" then
		return
	end
	if said[#said] ~= words then
		table.insert(said, words)
	end
	if string.sub(words, 1, 1) == "!" and #words > 3 then
		ChatBox.onSecret(words)
		return
	end
	ChatBox.onSay(words)
	if string.sub(words, 1, 1) == "/" then
		return
	end
	local general = channel()
	if not general then
		ChatBox.note("Roblox chat has not started yet.", "ff5555")
		return
	end
	task.spawn(function()
		local ok, message = pcall(function()
			return general:SendAsync(words)
		end)
		local problem = if not ok then "Roblox could not send that message." elseif message then WHY[message.Status] else nil
		if problem then
			ChatBox.note(problem, "ff5555")
		end
	end)
end

function ChatBox.isOpen(): boolean
	return open
end

local function show(on: boolean)
	open = on
	behind.Visible, entry.Visible, chips.Visible = on, on, on
	log.ScrollingEnabled = on
	log.ScrollBarThickness = if on then 2 * times else 0
	arrange()
	if not on then
		entry.Text = ""
		entry:ReleaseFocus()
	end
end
function ChatBox.close()
	if open then
		show(false)
	end
end
behind.Activated:Connect(ChatBox.close)

function ChatBox.open(start: string)
	if open then
		return
	end
	back = #said + 1
	show(true)
	task.wait() -- or the key that opened it would be typed too
	if open then
		entry.Text = start
		entry:CaptureFocus()
		entry.CursorPosition = #start + 1
	end
end

entry.FocusLost:Connect(function(enter: boolean, cause: InputObject?)
	if enter then
		local words = entry.Text
		show(false)
		say(words)
	elseif not (cause and cause.UserInputType == Enum.UserInputType.MouseButton1) then
		show(false) -- Escape; a click may be on one of the phrases
	end
end)

-- Up and down go through what was said before, Tab completes a command.
function ChatBox.key(key: Enum.KeyCode)
	if not open then
		return
	end
	if key == Enum.KeyCode.Up or key == Enum.KeyCode.Down then
		back = math.clamp(back + (if key == Enum.KeyCode.Up then -1 else 1), 1, #said + 1)
		entry.Text = said[back] or ""
		entry.CursorPosition = #entry.Text + 1
	elseif key == Enum.KeyCode.Tab then
		task.wait()
		local typed = string.match(string.gsub(entry.Text, "\t", ""), "^/(%S*)$")
		for _, name in commands do
			if typed and string.sub(name, 1, #typed) == string.lower(typed) and #name > #typed then
				entry.Text = "/" .. name .. " "
				entry.CursorPosition = #entry.Text + 1
				return
			end
		end
		entry.Text = string.gsub(entry.Text, "\t", "")
	end
end

-- What the server lets through to Minecraft: ready-made phrases and commands.
local function offer()
	local shares = ReplicatedStorage:GetAttribute("SharesChat") == true
	entry.PlaceholderText = if shares then "Say something, or / for a command" else "Roblox players see this. Minecraft players see the phrases above."
	commands = string.split(tostring(ReplicatedStorage:GetAttribute("Commands") or ""), ",")
	for _, chip in chips:GetChildren() do
		if chip:IsA("TextButton") then
			chip:Destroy()
		end
	end
	for i, phrase in string.split(tostring(ReplicatedStorage:GetAttribute("Phrases") or ""), ",") do
		local chip = Ui.make("TextButton", chips, { Text = phrase, Font = Ui.PIXELS, TextColor3 = Ui.LAMP, AutomaticSize = Enum.AutomaticSize.XY, BackgroundColor3 = Color3.new(0, 0, 0), BackgroundTransparency = 0.4, LayoutOrder = i })
		Ui.make("UIPadding", chip, {})
		chip.Activated:Connect(function()
			show(false)
			say(phrase)
		end)
	end
	arrange()
end

-- Roblox's own chat window makes way for this one.
task.spawn(function()
	for _, name in { "ChatWindowConfiguration", "ChatInputBarConfiguration" } do
		local part = TextChatService:WaitForChild(name, 20)
		if part then
			(part :: any).Enabled = false
		end
	end
end)
TextChatService.MessageReceived:Connect(function(message: TextChatMessage)
	if message.Status ~= Enum.TextChatMessageStatus.Success and message.Status ~= Enum.TextChatMessageStatus.Sending then
		return
	end
	local source = message.TextSource
	if source then
		local who = Players:GetPlayerByUserId(source.UserId)
		ChatBox.add(`&lt;{harmless(if who then who.Name else source.Name)}&gt; {message.Text}`, nil, message.MessageId)
	end
end)

function ChatBox.start()
	offer()
	ReplicatedStorage.AttributeChanged:Connect(offer)
	ChatBox.note("Press T to chat, / for a command.", "aaaaaa")
	task.spawn(function()
		local ok, may = pcall(function()
			return TextChatService:CanUserChatAsync(Players.LocalPlayer.UserId)
		end)
		if ok and not may then
			ChatBox.note("Roblox has chat turned off for your account, often because the age check is missing. You can turn it on in your Roblox account settings. Phrases and commands work without it.", "ffaa00")
		end
	end)
end

function ChatBox.show(on: boolean)
	root.Visible = on
	if not on then
		ChatBox.close()
	end
end

local tall = 0
function ChatBox.step()
	if times ~= Ui.times() then
		arrange()
	end
	local now = os.clock()
	local sum = 0
	for _, line in lines do
		local age = now - line.at
		local seen = open or age < STAY
		line.label.Visible = seen
		if seen then
			local fade = if open then 0 else math.clamp(age - STAY + 1, 0, 1)
			line.label.TextTransparency = fade
			line.label.TextStrokeTransparency = 0.4 + 0.6 * fade
			line.label.BackgroundTransparency = 0.5 + 0.5 * fade
			sum += line.label.AbsoluteSize.Y
		end
	end
	-- The newest line stands at the bottom, even when there are only a few.
	local window = log.AbsoluteSize.Y
	local high = math.max(sum, 0)
	log.Size = UDim2.fromOffset(WIDE * times, math.min((if open then 150 else 90) * times, high))
	if high ~= tall then
		local atEnd = not open or log.CanvasPosition.Y >= tall - window - 4
		tall = high
		log.CanvasSize = UDim2.fromOffset(0, high)
		if atEnd then
			log.CanvasPosition = Vector2.new(0, high)
		end
	end
end

GuiService.MenuOpened:Connect(ChatBox.close)

return ChatBox

--!strict
-- The report form of the game menu. The words go through Roblox's filter, then to the bridge, which keeps
-- them for the makers of the game (bridge/src/reports.js). Other players never see them.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TextService = game:GetService("TextService")
local BridgeLink = require(script.Parent.BridgeLink)

local Reports = {}

local PAUSE = 60 -- seconds between two reports of a player
local KINDS = { bug = true, slow = true, idea = true, other = true }
local WHY: { [string]: string } = {
	short = "Please write a little more, so we can find it.",
	long = "That is too long.",
	full = "That is enough reports for today. Thank you!",
	banned = "You cannot send reports.",
	bad = "That could not be sent.",
}
local nextAt: { [Player]: number } = {}

local function take(player: Player, kind: any, words: any, seen: any): (boolean, string)
	if type(kind) ~= "string" or not KINDS[kind] or type(words) ~= "string" or #words > 1600 or not utf8.len(words) then
		return false, WHY.bad
	end
	local now = os.clock()
	local wait_ = (nextAt[player] or 0) - now
	if wait_ > 0 then
		return false, `Please wait {math.ceil(wait_)} seconds before the next report.`
	end
	nextAt[player] = now + 5 -- also while this one is on its way
	local ok, text = pcall(function()
		return TextService:FilterStringAsync(words, player.UserId):GetNonChatStringForBroadcastAsync()
	end)
	if not ok then
		return false, "Roblox could not check your words. Try again."
	end
	-- Only numbers and two short words are passed on; the bridge checks them again.
	local about: { [string]: any } = { version = game.PlaceVersion }
	if type(seen) == "table" then
		for _, name in { "x", "y", "z", "fps", "far" } do
			local value = seen[name]
			if type(value) == "number" and value == value and math.abs(value) < 3e7 then
				about[name] = math.round(value)
			end
		end
		for _, name in { "mode", "pack" } do
			local value = seen[name]
			if type(value) == "string" and #value <= 10 and string.match(value, "^%l+$") then
				about[name] = value
			end
		end
	end
	local reply = BridgeLink.post("/report", { user = tostring(player.UserId), kind = kind, text = text, seen = about })
	if not reply then
		return false, "The report did not get through. Try again in a moment."
	elseif not reply.ok then
		return false, WHY[tostring(reply.why)] or WHY.bad
	end
	nextAt[player] = os.clock() + PAUSE
	return true, "Thank you! Your report was sent."
end

function Reports.start()
	local remote = Instance.new("RemoteFunction")
	remote.Name = "Report"
	remote.OnServerInvoke = take
	remote.Parent = ReplicatedStorage
	Players.PlayerRemoving:Connect(function(player)
		nextAt[player] = nil
	end)
end

return Reports

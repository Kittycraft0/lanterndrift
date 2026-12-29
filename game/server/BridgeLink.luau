--!strict
-- Talks to the bridge: one numbered request at a time, covering every connected player.
local HttpService = game:GetService("HttpService")
local TextService = game:GetService("TextService")
local TextChatService = game:GetService("TextChatService")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local Settings = require(script.Parent.Settings)
local ChatRules = require(script.Parent.ChatRules)

local BridgeLink = {}
local MAX_BODY = 900000 -- the bridge refuses anything over 1 MiB

type Link = { out: { any }, name: string, visit: number, knowsKinds: boolean, minecraftName: string?, statusNo: number, waiting: boolean, lastStatus: string, confirming: string, confirmBy: number, clean: { [string]: string }, cleaned: number, newest: { [string]: number }, mayChat: boolean? }
local links: { [Player]: Link } = {}
local send: (Player, { any }) -> () = function() end
local kinds: { any } = {}
local kindEpoch = ""
local number = 0
local visits = 0
local serverId = if game.JobId ~= "" then game.JobId else HttpService:GenerateGUID(false)
local recentlySaid: { { name: string, text: string, at: number } } = {}

local key: any = Settings.BridgeKey
do
	local ok, secret = pcall(function()
		return HttpService:GetSecret("BridgeKey")
	end)
	if ok and secret then
		key = secret
	end
end

-- Text from outside Roblox has to be filtered for the person who will read it.
local function filtered(text: string, reader: Player): string?
	if text == "" then
		return ""
	end
	local ok, result = pcall(function()
		return TextService:FilterStringAsync(text, reader.UserId):GetNonChatStringForUserAsync(reader.UserId)
	end)
	return if ok then result else nil
end

-- Scoreboards repeat the same words many times a second, so remember the filtered result.
local function filteredOnce(text: string, reader: Player, link: Link): string
	if #text <= 5 and not string.find(text, "%a") and not string.find(text, "[\128-\255]") then
		return text -- a score or a clock
	end
	local known = link.clean[text]
	if known then
		return known
	end
	local result = filtered(text, reader)
	if not result then
		return ""
	end
	if link.cleaned > 300 then
		link.clean, link.cleaned = {}, 0
	end
	link.clean[text] = result
	link.cleaned += 1
	return result
end

local function filteredAll(value: any, reader: Player, link: Link): any
	if type(value) == "string" then
		return filteredOnce(value, reader, link)
	elseif type(value) == "table" then
		local out = table.create(#value)
		for i = 1, #value do
			out[i] = filteredAll(value[i], reader, link)
		end
		return out
	end
	return value
end

local SHOWN_TEXT = { title = true, side = true, boss = true }

-- Whether this player's conversation may pass between Roblox and Minecraft.
local function sharesChat(player: Player, link: Link): boolean
	if RunService:IsStudio() then
		return Settings.ShareChat ~= "never"
	elseif Settings.ShareChat ~= "always" then
		return false
	end
	if link.mayChat == nil then
		local ok, may = pcall(function()
			return TextChatService:CanUserChatAsync(player.UserId)
		end)
		link.mayChat = ok and may == true
	end
	return link.mayChat == true
end

local function isEcho(text: string): boolean
	local now = os.clock()
	for i = #recentlySaid, 1, -1 do
		local said = recentlySaid[i]
		if now - said.at > 10 then
			table.remove(recentlySaid, i)
		elseif string.find(text, said.name, 1, true) and string.find(text, said.text, 1, true) then
			return true
		end
	end
	return false
end

local function deliver(player: Player, link: Link, events: { any })
	local now: { any } = {}
	for _, event in events do
		local name = event[1]
		if name == "status" then
			-- A player who is turned away gets the same answer on every request; show it once.
			local status = `{event[2]} {event[3]}`
			if status == link.lastStatus then
				continue
			end
			link.lastStatus = status
			link.statusNo += 1
		end
		if (name == "skin" or name == "wear" or name == "myskin" or name == "face") and not Settings.ShowSkins then
			continue
		end
		if name == "me" then
			link.minecraftName = event[2]
		elseif name == "chat" then
			-- Roblox chat already showed what our own players said.
			-- event[3] says whether the bridge knows this is somebody talking. Guess only without it.
			local talk = event[3]
			if type(talk) ~= "boolean" then
				talk = ChatRules.looksLikeTalk(event[2])
			end
			if not isEcho(event[2]) then
				task.spawn(function()
					if talk and not sharesChat(player, link) then
						return
					end
					local text = filtered(event[2], player)
					if text and links[player] == link then
						send(player, { { "chat", text, event[4] } })
					end
				end)
			end
		elseif name == "who" then
			local turn = (link.newest.who or 0) + 1
			link.newest.who = turn
			task.spawn(function()
				local list = {}
				for i, who in event[2] do
					list[i] = { filteredOnce(who[1], player, link), who[2], if Settings.ShowSkins then who[3] else "" }
				end
				local top, bottom = filteredOnce(event[3], player, link), filteredOnce(event[4], player, link)
				if links[player] == link and link.newest.who == turn then
					send(player, { { "who", list, top, bottom } })
				end
			end)
		elseif SHOWN_TEXT[name] then
			-- Filtering takes a moment; only the newest version may be shown.
			local slot = if name == "title" then name .. tostring(event[2]) else name
			local turn = (link.newest[slot] or 0) + 1
			link.newest[slot] = turn
			task.spawn(function()
				local clean: { any } = { name }
				for i = 2, #event do
					clean[i] = filteredAll(event[i], player, link)
				end
				if links[player] == link and link.newest[slot] == turn then
					send(player, { clean })
				end
			end)
		elseif name == "bar" or (name == "status" and event[3] ~= "") then
			local at = if name == "bar" then 2 else 3
			local statusNo = link.statusNo
			task.spawn(function()
				event[at] = filtered(event[at], player) or "(message hidden)"
				-- Filtering takes a moment; an old status must not cover a newer one.
				if links[player] == link and (name == "bar" or statusNo == link.statusNo) then
					send(player, { event })
				end
			end)
		elseif name == "ent" and event[3] == "player" then
			local label = event[4]
			event[4] = ""
			table.insert(now, event)
			task.spawn(function()
				local text = filtered(label, player)
				if text and links[player] == link then
					send(player, { { "name", event[2], text } })
				end
			end)
		else
			table.insert(now, event)
		end
	end
	if #now > 0 then
		send(player, now)
	end
end

type Asked = { [string]: { player: Player, link: Link } }

local function apply(reply: any, asked: Asked)
	if reply.kindEpoch ~= kindEpoch then
		kindEpoch = reply.kindEpoch
		kinds = {}
		for _, link in links do
			link.knowsKinds = false
		end
	end
	local fresh = reply.kinds
	if #fresh > 0 and reply.kindFrom == #kinds then
		for player, link in links do
			if link.knowsKinds then
				send(player, { { "kinds", #kinds, fresh } })
			end
		end
		table.move(fresh, 1, #fresh, #kinds + 1, kinds)
	end
	for userId, events in reply.players do
		local who = asked[userId]
		if not who then
			continue
		end
		local player, link = who.player, who.link
		if links[player] == link and type(events) == "table" and #events > 0 then
			if not link.knowsKinds and #kinds > 0 then
				link.knowsKinds = true
				send(player, { { "kinds", 0, kinds } })
			end
			deliver(player, link, events)
		end
	end
end

local function explain(ok: boolean, response: any): string
	if not RunService:IsStudio() then
		return "Can't reach the Minecraft server. Still trying..."
	end
	if not ok then
		local text = tostring(response)
		if string.find(text, "not enabled", 1, true) then
			return "Turn on Allow HTTP Requests in Experience Settings, Security."
		end
		return "Can't reach the bridge. Is it running?"
	elseif response.StatusCode == 401 then
		return "The bridge key in Settings doesn't match bridge/config.json."
	end
	if response.StatusCode >= 500 then
		return `The bridge is restarting or busy (error {response.StatusCode}). Still trying...`
	end
	return `The bridge answered with error {response.StatusCode}.`
end

local function run()
	local wasEmpty = true
	while true do
		task.wait(Settings.SyncSeconds)
		if next(links) == nil and wasEmpty then
			continue
		end
		local asked: Asked = {}
		local players: { [string]: any } = {}
		for player, link in links do
			local id = tostring(player.UserId)
			asked[id] = { player = player, link = link }
			players[id] = { name = link.name, visit = link.visit, out = link.out }
			link.out = {}
		end
		wasEmpty = next(players) == nil -- one last request tells the bridge everybody left
		number += 1
		local request = { server = serverId, no = number, kindEpoch = kindEpoch, kindCount = #kinds, players = players }
		local body = HttpService:JSONEncode(request)
		if #body > MAX_BODY then
			-- Resending an oversized request would block everybody, so give up these actions.
			for _, entry in players do
				entry.out = {}
			end
			body = HttpService:JSONEncode(request)
		end

		-- Resend the same numbered request until it gets through, so nothing is lost.
		local failures = 0
		while true do
			local ok, response = pcall(function()
				return HttpService:RequestAsync({
					Url = Settings.BridgeUrl .. "/sync",
					Method = "POST",
					Headers = { ["Content-Type"] = "application/json", ["x-bridge-key"] = key },
					Body = body,
				})
			end)
			if ok and response.Success then
				local decoded, reply = pcall(HttpService.JSONDecode, HttpService, (response :: any).Body)
				if decoded then
					for player, link in links do
						if link.waiting then
							link.waiting = false
							send(player, { { "waitx" } })
						end
					end
					apply(reply, asked)
				end
				break
			end
			failures += 1
			if failures == 2 or failures % 10 == 0 then
				local reason = explain(ok, response)
				warn("[Lanterndrift] " .. reason, if ok then response.StatusCode else response)
				for player, link in links do
					link.waiting = true
					send(player, { { "wait", reason } })
				end
			end
			if next(links) == nil then
				break
			end
			task.wait(math.min(5, 0.5 * failures))
		end
	end
end

function BridgeLink.start(sendTo: (Player, { any }) -> ())
	send = sendTo
	task.spawn(run)
end

-- One request apart from the others. Returns the answer, or nil when it did not get through.
function BridgeLink.post(route: string, body: { [string]: any }): any
	local ok, response = pcall(function()
		return HttpService:RequestAsync({
			Url = Settings.BridgeUrl .. route,
			Method = "POST",
			Headers = { ["Content-Type"] = "application/json", ["x-bridge-key"] = key },
			Body = HttpService:JSONEncode(body),
		})
	end)
	if not ok or not response.Success then
		return nil
	end
	local decoded, reply = pcall(HttpService.JSONDecode, HttpService, (response :: any).Body)
	return if decoded and type(reply) == "table" then reply else nil
end

function BridgeLink.join(player: Player)
	visits += 1
	links[player] = { out = {}, name = player.Name, visit = visits, knowsKinds = false, minecraftName = nil, statusNo = 0, waiting = false, lastStatus = "", confirming = "", confirmBy = 0, clean = {}, cleaned = 0, newest = {}, mayChat = nil }
end

function BridgeLink.leave(player: Player)
	links[player] = nil
end

function BridgeLink.handle(player: Player, message: { any })
	local link = links[player]
	if not link then
		return
	end
	if #link.out >= 150 then
		return
	end
	if message[1] == "say" then
		if string.sub(message[2], 1, 1) == "/" then
			if not ChatRules.allowedCommand(message[2], Settings.Commands) then
				send(player, { { "chat", "That command does not work from Roblox. These do: /" .. table.concat(Settings.Commands, " /"), "ff5555" } })
				return
			end
		else
			local phrase = ChatRules.phrase(message[2], Settings.Phrases)
			if phrase and not sharesChat(player, link) then
				table.insert(link.out, { "say", phrase })
				return
			end
		end
		local word = string.lower(string.match(message[2], "^/([%w_%-]+)") or "")
		if table.find(Settings.Confirm, word) then
			if link.confirming ~= word or os.clock() > link.confirmBy then
				link.confirming, link.confirmBy = word, os.clock() + 20
				send(player, { { "chat", `/{word} leaves your items in a chest where you are standing. Type /{word} again to go.`, "ffff55" } })
				return
			end
			link.confirming = ""
		end
		-- Filter before the text leaves Roblox.
		task.spawn(function()
			if string.sub(message[2], 1, 1) ~= "/" and not sharesChat(player, link) then
				return
			end
			local ok, text = pcall(function()
				return TextService:FilterStringAsync(message[2], player.UserId):GetNonChatStringForBroadcastAsync()
			end)
			if ok and text and text ~= message[2] and string.find(text, "##", 1, true) then
				send(player, { { "chat", "Roblox's filter kept that message from Minecraft players.", "ff5555" } })
				return
			end
			if ok and text and links[player] == link then
				local name: string = link.minecraftName or player.Name
				table.insert(recentlySaid, { name = name, text = text, at = os.clock() })
				table.insert(link.out, { "say", text })
			end
		end)
	else
		if message[1] == "retry" then
			link.lastStatus = "" -- show the answer again
		end
		table.insert(link.out, message)
	end
end

Players.PlayerRemoving:Connect(BridgeLink.leave)

return BridgeLink

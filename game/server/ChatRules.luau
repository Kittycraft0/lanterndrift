--!strict
-- Decides which text may cross between Roblox and Minecraft.
-- Roblox only lets players talk to each other through its own chat, so conversation stays out.
local ChatRules = {}

-- True for lines that look like somebody talking. Unsure counts as talking.
function ChatRules.looksLikeTalk(text: string): boolean
	if string.sub(text, 1, 1) == "/" then
		return false -- a line of command help
	end
	local lower = string.lower(text)
	if string.find(lower, "discord", 1, true) or string.find(lower, "whisper", 1, true) then
		return true
	end
	if string.match(text, "^%s*<") then
		return true
	end
	-- "Name: hello", "[Rank] Name > hello", "you -> Name"
	local start = string.sub(text, 1, 80)
	if string.find(start, "[^%s][:>]%s") or string.find(start, "%s>%s") or string.find(start, "->", 1, true) then
		return true
	end
	for _, mark in { "»", "›", "→", "➜", "➤" } do
		if string.find(start, mark, 1, true) then
			return true
		end
	end
	return false
end

function ChatRules.allowedCommand(text: string, commands: { string }): boolean
	local word = string.match(text, "^/([%w_%-]+)%f[%s%z]")
	return word ~= nil and table.find(commands, string.lower(word)) ~= nil
end

-- The ready-made phrase this text matches, if any.
function ChatRules.phrase(text: string, phrases: { string }): string?
	local plain = string.lower(string.match(text, "^%s*(.-)[%s!%.]*$") or "")
	return if table.find(phrases, plain) then plain else nil
end

return ChatRules

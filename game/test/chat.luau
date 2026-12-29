-- Run with the Luau command line: luau game/test/chat.luau
local ChatRules = require("../server/ChatRules")
for _, line in { "<Sam> hi", "Sam: hi", "[Admin] Sam: hi", "Sam » hi", "[VIP] Sam > hi", "[Discord] Sam joined", "Sam whispers to you hi", "you -> Sam hi", " <Sam> hi" } do
	assert(ChatRules.looksLikeTalk(line), "should be hidden: " .. line)
end
for _, line in { "Sam joined the game", "Sam fell from a high place", "Match starts in 10 seconds", "/game - pick a game: Duel, Sumo", "You won!", "Unknown command" } do
	assert(not ChatRules.looksLikeTalk(line), "should be shown: " .. line)
end
local list = { "game", "duel" }
for _, line in { "/game", "/GAME", "/duel Sam", "/duel accept" } do
	assert(ChatRules.allowedCommand(line, list), "should be sent: " .. line)
end
for _, line in { "hello", "game", "/msg Sam hi", "/me waves", "/minecraft:me hi", "/game:x hi", "/", "//game", " /game" } do
	assert(not ChatRules.allowedCommand(line, list), "should not be sent: " .. line)
end
local phrases = { "hi", "good game" }
assert(ChatRules.phrase(" Good Game!! ", phrases) == "good game" and ChatRules.phrase("Hi.", phrases) == "hi")
for _, line in { "hi there", "", "!", "good  game", "/hi" } do
	assert(ChatRules.phrase(line, phrases) == nil, "not a phrase: " .. line)
end
print("chat rules pass")

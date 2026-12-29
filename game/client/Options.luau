--!strict
-- What the player can choose for themselves. Kept by the server between visits.
local Options = {}

Options.sneak = "hold" -- or "toggle"
Options.sprint = "hold" -- or "toggle"
Options.turn = 1 -- how fast the mouse turns us
Options.fov = 72
Options.view = 16 -- how many chunks far we see. The nearest 4 are blocks, the rest is far land
Options.volume = 1
Options.bob = true
Options.hints = true
Options.pack = "refined"
Options.bright = 0.5 -- how light dark places are

local NAMES = { "sneak", "sprint", "turn", "fov", "view", "volume", "bob", "hints", "pack", "bright" }
Options.onChange = function(_name: string) end
Options.save = function(_all: { [string]: any }) end

local waiting = false
function Options.set(name: string, value: any)
	local all = Options :: any
	if all[name] == value then
		return
	end
	all[name] = value
	Options.onChange(name)
	if waiting then
		return
	end
	waiting = true
	task.delay(3, function()
		waiting = false
		local out = {}
		for _, key in NAMES do
			out[key] = all[key]
		end
		Options.save(out)
	end)
end

-- What the server had kept.
function Options.load(kept: { [string]: any })
	local all = Options :: any
	for _, key in NAMES do
		if type(kept[key]) == type(all[key]) and kept[key] ~= all[key] then
			all[key] = kept[key]
			Options.onChange(key)
		end
	end
end

return Options

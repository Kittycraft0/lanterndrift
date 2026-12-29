--!strict
-- Every sound of the game. They are joined in a few long recordings (see game/sounds); each voice plays
-- one part of them.
local SoundService = game:GetService("SoundService")
local Workspace = game:GetService("Workspace")
local Data = require(game:GetService("ReplicatedStorage").Shared.SoundData)

local Sounds = {}
Sounds.volume = 1

type Region = { number } -- sheet, from, to
local parts = Data.parts :: { [string]: { Region } }
local sheets = Data.sheets :: { [number]: number }
-- What comes with Roblox, for as long as a sound of ours is missing.
local SPARE: { [string]: { any } } = {
	step = { "action_jump_land.mp3", 0.3, 1.7 }, dig = { "action_jump_land.mp3", 0.7, 1.2 }, ["break"] = { "snap.mp3", 0.9, 0.8 }, place = { "action_jump_land.mp3", 0.8, 1.5 },
	player = { "action_jump_land.mp3", 0.8, 0.9 }, item = { "electronicpingshort.wav", 0.3, 1.8 }, xp = { "electronicpingshort.wav", 0.3, 1.5 }, ui = { "clickfast.wav", 0.8, 1 },
	chest = { "snap.mp3", 0.5, 0.6 }, door = { "snap.mp3", 0.6, 0.7 }, trapdoor = { "snap.mp3", 0.6, 0.8 }, gate = { "snap.mp3", 0.6, 0.9 }, lever = { "clickfast.wav", 0.8, 0.8 }, button = { "clickfast.wav", 0.8, 1.2 },
}

-- Everything goes through one group, so that Deepfried can overdrive it.
local group = Instance.new("SoundGroup")
group.Name = "World"
group.Parent = SoundService
local drive = Instance.new("DistortionSoundEffect")
drive.Level, drive.Enabled, drive.Parent = 0.86, false, group
local crunch = Instance.new("EqualizerSoundEffect")
crunch.LowGain, crunch.MidGain, crunch.HighGain, crunch.Enabled, crunch.Parent = 6, 4, -4, false, group

-- Loud and broken on purpose, but only a little louder than normal for the ears.
function Sounds.fry(on: boolean)
	drive.Enabled, crunch.Enabled = on, on
	group.Volume = if on then 1.4 else 1
end

type Voice = { place: Attachment, near: Sound, wide: Sound }
local voices: { Voice } = {}
local turn = 0
local stand: BasePart? = nil

local function voice(): Voice
	turn = turn % 20 + 1
	local v = voices[turn]
	if not v then
		if not stand then
			local part = Instance.new("Part")
			part.Name, part.Anchored, part.CanCollide, part.CanQuery, part.CanTouch, part.Transparency = "Voices", true, false, false, false, 1
			part.Size = Vector3.one * 0.1
			part.Parent = Workspace
			stand = part
		end
		local place = Instance.new("Attachment")
		place.Parent = stand :: any
		local near, wide = Instance.new("Sound"), Instance.new("Sound")
		near.RollOffMode = Enum.RollOffMode.Linear
		near.RollOffMinDistance, near.RollOffMaxDistance = 4, 52
		near.SoundGroup, wide.SoundGroup = group, group
		near.Parent, wide.Parent = place, SoundService
		v = { place = place, near = near, wide = wide }
		voices[turn] = v
	end
	return v
end

local function ready(sound: Sound, part: Region)
	sound.SoundId = `rbxassetid://{sheets[part[1]]}`
	sound.PlaybackRegionsEnabled = true
	sound.PlaybackRegion = NumberRange.new(part[2], part[3])
	sound.LoopRegion = NumberRange.new(part[2], part[3])
end

-- where: the place in studs, or nothing for what we do ourselves.
function Sounds.play(name: string, volume: number?, pitch: number?, where: Vector3?)
	if Sounds.volume <= 0 then
		return
	end
	local v = voice()
	local sound = if where then v.near else v.wide
	if where then
		v.place.WorldPosition = where
	end
	v.near:Stop()
	v.wide:Stop()
	local choices = parts[name]
	local loud, fast = (volume or 1) * Sounds.volume, pitch or 1
	if choices and sheets[choices[1][1]] then
		ready(sound, choices[math.random(#choices)])
	else
		local spare = SPARE[string.match(name, "^%w+") or ""]
		if not spare then
			return
		end
		sound.PlaybackRegionsEnabled = false
		sound.SoundId = "rbxasset://sounds/" .. spare[1]
		loud *= spare[2]
		fast *= spare[3]
	end
	sound.Volume = math.min(loud, 3)
	sound.PlaybackSpeed = math.clamp(fast * (0.95 + math.random() * 0.1), 0.4, 2.5)
	sound:Play()
end

-- Rain, water, fire: goes on for as long as its volume is above nothing.
local loops: { [string]: { sound: Sound, now: number, want: number } } = {}
function Sounds.loop(name: string, volume: number)
	local l = loops[name]
	if not l then
		local choices = parts[name]
		if volume <= 0 or not choices or not sheets[choices[1][1]] then
			return
		end
		local sound = Instance.new("Sound")
		ready(sound, choices[1])
		sound.Looped = true
		sound.Volume = 0
		sound.SoundGroup = group
		sound.Parent = SoundService
		l = { sound = sound, now = 0, want = 0 }
		loops[name] = l
	end
	l.want = volume
end

function Sounds.step(dt: number)
	for _, l in loops do
		l.now += (l.want - l.now) * math.min(1, dt * 2)
		if l.want <= 0 and l.now < 0.01 then
			l.now = 0
			if l.sound.IsPlaying then
				l.sound:Stop()
			end
		else
			l.sound.Volume = l.now * Sounds.volume
			if not l.sound.IsPlaying then
				l.sound:Play()
			end
		end
	end
end

-- Loads the recordings before the first one is needed.
function Sounds.start()
	task.spawn(function()
		local list = {}
		for _, id in sheets do
			local sound = Instance.new("Sound")
			sound.SoundId = `rbxassetid://{id}`
			table.insert(list, sound)
		end
		pcall(function()
			game:GetService("ContentProvider"):PreloadAsync(list :: any)
		end)
	end)
end

return Sounds

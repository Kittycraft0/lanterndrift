--!strict
-- Sun, moon, stars and light. They follow the server's time of day, smoothly.
local Lighting = game:GetService("Lighting")
local Workspace = game:GetService("Workspace")
local Textures = require(game:GetService("ReplicatedStorage").Shared.Textures)

local Sky = {}

local function hex(code: string): Color3
	return Color3.fromHex(code)
end
local function add(class: string, parent: Instance, props: { [string]: any }): any
	local thing = Instance.new(class :: any) :: any
	for name, value in props do
		thing[name] = value
	end
	thing.Parent = parent
	return thing
end

local air = add("Atmosphere", Lighting, { Density = 0.24, Haze = 0.5, Offset = 0.1 })
local bloom = add("BloomEffect", Lighting, { Intensity = 0.25, Size = 20, Threshold = 1.3 })
local rays = add("SunRaysEffect", Lighting, { Intensity = 0.06, Spread = 0.6 })
local grade = add("ColorCorrectionEffect", Lighting, { Saturation = 0.1, Contrast = 0.03 })
-- Deepfried: far too much colour, contrast and glow over the whole world.
local fry = add("ColorCorrectionEffect", Lighting, { Name = "Deepfried", Enabled = false, Saturation = 1.6, Contrast = 0.75, Brightness = 0.04, TintColor = hex("ffd79a") })
local grease = add("BloomEffect", Lighting, { Name = "Grease", Enabled = false, Intensity = 0.9, Size = 10, Threshold = 0.9 })
local heaven = add("Sky", Lighting, { StarCount = 4000, SunAngularSize = 16, MoonAngularSize = 12, CelestialBodiesShown = true })
for _, pair in { { "SunTextureId", "sun" }, { "MoonTextureId", "moon" } } do
	local property, name = pair[1], pair[2]
	local asset = Textures.ui(name)
	if asset then
		heaven[property] = asset
	end
end
local clouds: any = nil
pcall(function()
	clouds = add("Clouds", (Workspace :: any).Terrain, { Cover = 0.52, Density = 0.55, Color = Color3.new(1, 1, 1) })
end)
Lighting.GlobalShadows = true
Lighting.GeographicLatitude = 18
Lighting.ShadowSoftness = 0.25
Lighting.EnvironmentDiffuseScale = 0.5
Lighting.EnvironmentSpecularScale = 0.1

local time, rate, at = 6000, 0, 0 -- in ticks, as the server told us
local shown: number? = nil
local rain, wet, roof, mist = false, 0, 0, 0
local place = "overworld"

function Sky.set(ticks: number, raining: boolean, where: string, speed: number?)
	time, rate, at = ticks, speed or 0, os.clock()
	rain = raining
	if where ~= place then
		shown = nil
	end
	place = where
end

-- The noise over a deepfried picture: one small random picture, repeated and shaken.
local grain: ImageLabel? = nil
local function makeGrain(): ImageLabel?
	local SIZE = 96
	local ok, image = pcall(function()
		return game:GetService("AssetService"):CreateEditableImage({ Size = Vector2.new(SIZE, SIZE) })
	end)
	if not ok or not image then
		return nil -- no memory left for it; the colours still do most of the work
	end
	local pixels = buffer.create(SIZE * SIZE * 4)
	for i = 0, SIZE * SIZE - 1 do
		buffer.writeu8(pixels, i * 4, math.random(0, 255))
		buffer.writeu8(pixels, i * 4 + 1, math.random(0, 200))
		buffer.writeu8(pixels, i * 4 + 2, math.random(0, 120))
		buffer.writeu8(pixels, i * 4 + 3, math.random(0, 255))
	end
	image:WritePixelsBuffer(Vector2.zero, Vector2.new(SIZE, SIZE), pixels)
	local gui = add("ScreenGui", game:GetService("Players").LocalPlayer:WaitForChild("PlayerGui"), { Name = "Grain", DisplayOrder = -20, IgnoreGuiInset = true, ResetOnSpawn = false })
	return add("ImageLabel", gui, { BackgroundTransparency = 1, Size = UDim2.new(1, 600, 1, 600), ImageContent = Content.fromObject(image), ImageTransparency = 0.78,
		ScaleType = Enum.ScaleType.Tile, TileSize = UDim2.fromOffset(SIZE * 3, SIZE * 3), ResampleMode = Enum.ResamplerMode.Pixelated })
end

function Sky.fry(on: boolean)
	fry.Enabled, grease.Enabled = on, on
	if on and not grain then
		grain = makeGrain()
	end
	if grain then
		grain.Visible = on
	end
end

-- Mist closes in where the drawn world ends. chunks: how far it is drawn.
local far = 6
function Sky.setFar(chunks: number)
	far = chunks
end

-- How light the player wants dark places to be: 0 moody, 1 bright.
local gamma = 0.5
function Sky.setBright(value: number)
	gamma = value
end

function Sky.place(): string
	return place
end

function Sky.raining(): boolean
	return rain and not string.find(place, "nether", 1, true) and not string.find(place, "the_end", 1, true)
end

function Sky.ticks(): number
	return (time + (os.clock() - at) * 20 * rate) % 24000
end

-- under: whether our eyes are in water. roofed: whether there is thick ground above us.
function Sky.step(dt: number, under: boolean, roofed: boolean)
	if grain and grain.Visible and os.clock() // 0.09 ~= (os.clock() - dt) // 0.09 then
		grain.Position = UDim2.fromOffset(-math.random(0, 96) * 3, -math.random(0, 96) * 3)
	end
	local now = Sky.ticks()
	-- Small corrections from the server are spread out, so the sun never jumps.
	local seen = shown or now
	local off = (now - seen + 12000) % 24000 - 12000
	seen = if math.abs(off) > 400 then now else (seen + off * math.min(1, dt * 2)) % 24000
	shown = seen
	wet += ((if under then 1 else 0) - wet) * math.min(1, dt * 8)
	roof += ((if roofed then 1 else 0) - roof) * math.min(1, dt * 2)

	local clock = (seen / 1000 + 6) % 24
	local nether, ending = string.find(place, "nether", 1, true) ~= nil, string.find(place, "the_end", 1, true) ~= nil
	if nether or ending then
		clock = 0
	end
	local height = math.sin((clock - 6) / 12 * math.pi)
	local day = math.clamp((height + 0.12) / 0.4, 0, 1)
	day = day * day * (3 - 2 * day)
	local dusk = if nether or ending then 0 else math.clamp(1 - math.abs(height - 0.03) / 0.24, 0, 1)
	local cloudy = if rain then 1 else 0

	Lighting.ClockTime = clock
	Lighting.Brightness = (1 + 1.7 * day) * (1 - 0.5 * cloudy)
	local outdoor, indoor = hex("636d92"):Lerp(hex("a9adb8"), day):Lerp(hex("a88a86"), dusk * 0.5), hex("4b526e"):Lerp(hex("83868d"), day)
	local tone = hex("16203c"):Lerp(hex("bdd6f5"), day):Lerp(hex("f3a672"), dusk * 0.8):Lerp(hex("8b939e"), cloudy * 0.7 * day)
	if nether then
		outdoor, indoor, tone = hex("8a5a50"), hex("7a4c44"), hex("6e2420")
	elseif ending then
		outdoor, indoor, tone = hex("8478a4"), hex("6c628a"), hex("2a2140")
	end
	local dark = 1 - roof * 0.45
	local lift = math.max(0, gamma - 0.5) * 0.7 * (1 - 0.6 * day)
	dark *= 1 - math.max(0, 0.5 - gamma) * 0.9
	Lighting.ExposureCompensation = (gamma - 0.5) * 0.7
	local function shine(c: Color3): Color3
		return Color3.new((c.R + (1 - c.R) * lift) * dark, (c.G + (1 - c.G) * lift) * dark, (c.B + (1 - c.B) * lift) * dark)
	end
	Lighting.OutdoorAmbient, Lighting.Ambient = shine(outdoor), shine(indoor)
	Lighting.ColorShift_Top = Color3.new(0, 0, 0):Lerp(hex("ff9a4a"), dusk * 0.5)
	air.Color = tone:Lerp(hex("1f57b8"), wet)
	air.Decay = hex("0d1428"):Lerp(hex("8fb2dc"), day):Lerp(hex("e07a4a"), dusk):Lerp(hex("10306e"), wet)
	mist += (math.clamp((6 - far) * 0.045, 0, 0.18) - mist) * math.min(1, dt)
	air.Density = 0.2 + mist * (1 - roof) + 0.1 * cloudy + 0.06 * dusk + (if nether then 0.2 else 0) + wet * 0.35
	air.Haze = 0.3 + dusk * 1.4 + cloudy * 1.2 + (if nether then 3 else 0) + wet * 4
	air.Glare = dusk * 0.35
	rays.Intensity = (0.04 + 0.12 * dusk) * (1 - cloudy)
	bloom.Intensity = 0.2 + 0.25 * dusk + (1 - day) * 0.2
	grade.TintColor = Color3.new(1, 1, 1):Lerp(hex("d4defc"), (1 - day) * 0.35):Lerp(hex("6fa4ee"), wet)
	grade.Saturation = 0.12 + dusk * 0.08 - cloudy * 0.15 - (1 - day) * 0.14
	if clouds then
		clouds.Enabled = not nether and not ending
		clouds.Cover = 0.5 + cloudy * 0.4
		clouds.Color = hex("2b3350"):Lerp(Color3.new(1, 1, 1), day):Lerp(hex("ffb890"), dusk * 0.6)
	end
end

return Sky

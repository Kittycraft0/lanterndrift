--!strict
-- The shapes of creatures, as boxes in pixels (16 to a block) that hang from joints.
-- Heights count down from 24, where the ground is. The pictures are from Pixel Perfection CE.
local Mobs = {}

-- picture x, y; nearest corner x, y, z; size x, y, z; joint x, y, z; role; tilt forward; grown by
export type Box = {
	u: number, v: number, x: number, y: number, z: number, w: number, h: number, d: number,
	px: number, py: number, pz: number, role: string, tilt: number, grow: number,
	picture: string?, -- a box with its own picture is see-through where that has holes
}
export type Shape = { picture: string, width: number, height: number, scale: number, boxes: { Box } }

local function box(u: number, v: number, x: number, y: number, z: number, w: number, h: number, d: number, px: number, py: number, pz: number, role: string, tilt: number?, grow: number?, picture: string?): Box
	return { u = u, v = v, x = x, y = y, z = z, w = w, h = h, d = d, px = px, py = py, pz = pz, role = role, tilt = tilt or 0, grow = grow or 0, picture = picture }
end
local DOWN = math.pi / 2

local function fourLegs(list: { Box }, u: number, v: number, w: number, h: number, d: number, x: number, y: number, back: number, front: number, grow: number?, picture: string?): { Box }
	table.insert(list, box(u, v, -w / 2, 0, -d / 2, w, h, d, -x, y, back, "leg1", 0, grow, picture))
	table.insert(list, box(u, v, -w / 2, 0, -d / 2, w, h, d, x, y, back, "leg2", 0, grow, picture))
	table.insert(list, box(u, v, -w / 2, 0, -d / 2, w, h, d, -x, y, front, "leg2", 0, grow, picture))
	table.insert(list, box(u, v, -w / 2, 0, -d / 2, w, h, d, x, y, front, "leg1", 0, grow, picture))
	return list
end

-- Two arms, two legs and a head. `second` is where the left limbs are when they have their own picture.
local function person(arm: number, second: boolean, reach: string?): { Box }
	local r, l = (reach or "arm") .. "R", (reach or "arm") .. "L"
	return {
		box(0, 0, -4, -8, -4, 8, 8, 8, 0, 0, 0, "head"),
		box(16, 16, -4, 0, -2, 8, 12, 4, 0, 0, 0, "body"),
		box(40, 16, 1 - arm, -2, -arm / 2, arm, 12, arm, -5, 2, 0, r),
		box(if second then 32 else 40, if second then 48 else 16, -1, -2, -arm / 2, arm, 12, arm, 5, 2, 0, l),
		box(0, 16, -arm / 2, 0, -arm / 2, arm, 12, arm, -2, 12, 0, "leg1"),
		box(if second then 16 else 0, if second then 48 else 16, -arm / 2, 0, -arm / 2, arm, 12, arm, 2, 12, 0, "leg2"),
	}
end
Mobs.person = person

local function cow(picture: string): Shape
	return { picture = picture, width = 64, height = 32, scale = 1, boxes = fourLegs({
		box(0, 0, -4, -4, -6, 8, 8, 6, 0, 4, -8, "head"),
		box(22, 0, -5, -5, -4, 1, 3, 1, 0, 4, -8, "head"),
		box(22, 0, 4, -5, -4, 1, 3, 1, 0, 4, -8, "head"),
		box(18, 4, -6, -10, -7, 12, 18, 10, 0, 5, 2, "body", DOWN),
		box(52, 0, -2, 2, -8, 4, 6, 1, 0, 5, 2, "body", DOWN),
	}, 0, 16, 4, 12, 4, 4, 12, 7, -6) }
end
local function horse(picture: string): Shape
	return { picture = picture, width = 64, height = 64, scale = 1.1, boxes = {
		box(0, 32, -5, -8, -17, 10, 10, 22, 0, 11, 5, "body"),
		box(0, 35, -2, -6, -2, 4, 12, 7, 0, 4, -12, "neck", 0.52),
		box(0, 13, -3, -11, -2, 6, 5, 7, 0, 4, -12, "neck", 0.52),
		box(56, 36, -1, -11, 5, 2, 16, 2, 0, 4, -12, "neck", 0.52),
		box(0, 25, -2, -11, -7, 4, 5, 5, 0, 4, -12, "neck", 0.52),
		box(42, 36, -1.5, 0, 0, 3, 14, 4, 0, 4, 7, "tail", 0.52),
		box(48, 21, -3, -1, -1, 4, 11, 4, 4, 14, 7, "leg2"),
		box(48, 21, -1, -1, -1, 4, 11, 4, -4, 14, 7, "leg1"),
		box(48, 21, -3, -1, -1.9, 4, 11, 4, 4, 14, -10, "leg1"),
		box(48, 21, -1, -1, -1.9, 4, 11, 4, -4, 14, -10, "leg2"),
	} }
end
local function spider(picture: string, scale: number): Shape
	local boxes = {
		box(32, 4, -4, -4, -8, 8, 8, 8, 0, 15, -3, "head"),
		box(0, 0, -3, -3, -3, 6, 6, 6, 0, 15, 0, "body"),
		box(0, 12, -5, -4, -6, 10, 8, 12, 0, 15, 9, "body"),
	}
	for pair = 0, 3 do
		table.insert(boxes, box(18, 0, -15, -1, -1, 16, 2, 2, -4, 15, 2 - pair, `spiderR{pair}`))
		table.insert(boxes, box(18, 0, -1, -1, -1, 16, 2, 2, 4, 15, 2 - pair, `spiderL{pair}`))
	end
	return { picture = picture, width = 64, height = 32, scale = scale, boxes = boxes }
end
local function villager(picture: string): Shape
	return { picture = picture, width = 64, height = 64, scale = 0.9375, boxes = {
		box(0, 0, -4, -10, -4, 8, 10, 8, 0, 0, 0, "head"),
		box(24, 0, -1, -3, -6, 2, 4, 2, 0, 0, 0, "head"),
		box(16, 20, -4, 0, -3, 8, 12, 6, 0, 0, 0, "body"),
		box(0, 38, -4, 0, -3, 8, 20, 6, 0, 0, 0, "body", 0, 0.5),
		box(44, 22, -8, -2, -2, 4, 8, 4, 0, 3, -1, "body", -0.75),
		box(44, 22, 4, -2, -2, 4, 8, 4, 0, 3, -1, "body", -0.75),
		box(40, 38, -4, 2, -2, 8, 4, 4, 0, 3, -1, "body", -0.75),
		box(0, 22, -2, 0, -2, 4, 12, 4, -2, 12, 0, "leg1"),
		box(0, 22, -2, 0, -2, 4, 12, 4, 2, 12, 0, "leg2"),
	} }
end
local function cat(picture: string): Shape
	return { picture = picture, width = 64, height = 32, scale = 0.8, boxes = {
		box(0, 0, -2.5, -2, -3, 5, 4, 5, 0, 15, -9, "head"),
		box(0, 24, -1.5, 0, -4, 3, 2, 2, 0, 15, -9, "head"),
		box(0, 10, -2, -3, 0, 1, 1, 2, 0, 15, -9, "head"),
		box(6, 10, 1, -3, 0, 1, 1, 2, 0, 15, -9, "head"),
		box(20, 0, -2, 3, -8, 4, 16, 6, 0, 12, -10, "body", DOWN),
		box(0, 15, -0.5, 0, 0, 1, 8, 1, 0, 15, 8, "tail", 0.9),
		box(4, 15, -0.5, 0, 0, 1, 8, 1, 0, 20, 14, "tail", 1.4),
		box(8, 13, -1, 0, 1, 2, 6, 2, -1.1, 18, 5, "leg1"),
		box(8, 13, -1, 0, 1, 2, 6, 2, 1.1, 18, 5, "leg2"),
		box(40, 0, -1, 0, 0, 2, 10, 2, -1.2, 14.1, -5, "leg2"),
		box(40, 0, -1, 0, 0, 2, 10, 2, 1.2, 14.1, -5, "leg1"),
	} }
end

local shapes: { [string]: Shape } = {
	cow = cow("cow"), mooshroom = cow("mooshroom"),
	horse = horse("horse"), donkey = horse("donkey"), mule = horse("donkey"),
	spider = spider("spider", 1), cave_spider = spider("cave_spider", 0.7),
	villager = villager("villager"), wandering_trader = villager("wandering_trader"),
	cat = cat("cat"), ocelot = cat("ocelot"),
	pig = { picture = "pig", width = 64, height = 32, scale = 1, boxes = fourLegs({
		box(0, 0, -4, -4, -8, 8, 8, 8, 0, 12, -6, "head"),
		box(16, 16, -2, 0, -9, 4, 3, 1, 0, 12, -6, "head"),
		box(28, 8, -5, -10, -7, 10, 16, 8, 0, 11, 2, "body", DOWN),
	}, 0, 16, 4, 6, 4, 3, 18, 7, -5) },
	sheep = { picture = "sheep", width = 64, height = 32, scale = 1, boxes = fourLegs(fourLegs({
		box(0, 0, -3, -4, -6, 6, 6, 8, 0, 6, -8, "head"),
		box(28, 8, -4, -10, -7, 8, 16, 6, 0, 5, 2, "body", DOWN),
		box(0, 0, -3, -4, -4, 6, 6, 6, 0, 6, -8, "head", 0, 0.6, "sheep_fur"),
		box(28, 8, -4, -10, -7, 8, 16, 6, 0, 5, 2, "body", DOWN, 1.75, "sheep_fur"),
	}, 0, 16, 4, 12, 4, 3, 12, 7, -5), 0, 16, 4, 6, 4, 3, 12, 7, -5, 0.5, "sheep_fur") },
	chicken = { picture = "chicken", width = 64, height = 32, scale = 1, boxes = {
		box(0, 0, -2, -6, -2, 4, 6, 3, 0, 15, -4, "head"),
		box(14, 0, -2, -4, -4, 4, 2, 2, 0, 15, -4, "head"),
		box(14, 4, -1, -2, -3, 2, 2, 2, 0, 15, -4, "head"),
		box(0, 9, -3, -4, -3, 6, 8, 6, 0, 16, 0, "body", DOWN),
		box(26, 0, -1, 0, -3, 3, 5, 3, -2, 19, 1, "leg1", 0, 0, "chicken"),
		box(26, 0, -1, 0, -3, 3, 5, 3, 1, 19, 1, "leg2", 0, 0, "chicken"),
		box(36, 3, 0, 0, -0.05, 1, 5, 0, -2, 19, 1, "leg1", 0, 0.02, "chicken"), -- the shins, seen from the front
		box(36, 3, 0, 0, -0.05, 1, 5, 0, 1, 19, 1, "leg2", 0, 0.02, "chicken"),
		box(24, 13, 0, 0, -3, 1, 4, 6, -4, 13, 0, "wingR"),
		box(24, 13, -1, 0, -3, 1, 4, 6, 4, 13, 0, "wingL"),
	} },
	wolf = { picture = "wolf", width = 64, height = 32, scale = 1, boxes = {
		box(0, 0, -2, -3, -2, 6, 6, 4, -1, 13.5, -7, "head"),
		box(16, 14, -2, -5, 0, 2, 2, 1, -1, 13.5, -7, "head"),
		box(16, 14, 2, -5, 0, 2, 2, 1, -1, 13.5, -7, "head"),
		box(0, 10, -0.5, 0, -5, 3, 3, 4, -1, 13.5, -7, "head"),
		box(18, 14, -3, -2, -3, 6, 9, 6, 0, 14, 2, "body", DOWN),
		box(21, 0, -3, -3, -3, 8, 6, 7, -1, 14, -3, "body", DOWN),
		box(9, 18, 0, 0, -1, 2, 8, 2, -1, 12, 8, "tail", 0.6),
		box(0, 18, 0, 0, -1, 2, 8, 2, -2.5, 16, 7, "leg1"),
		box(0, 18, 0, 0, -1, 2, 8, 2, 0.5, 16, 7, "leg2"),
		box(0, 18, 0, 0, -1, 2, 8, 2, -2.5, 16, -4, "leg2"),
		box(0, 18, 0, 0, -1, 2, 8, 2, 0.5, 16, -4, "leg1"),
	} },
	creeper = { picture = "creeper", width = 64, height = 32, scale = 1, boxes = fourLegs({
		box(0, 0, -4, -8, -4, 8, 8, 8, 0, 6, 0, "head"),
		box(16, 16, -4, 0, -2, 8, 12, 4, 0, 6, 0, "body"),
	}, 0, 16, 4, 6, 4, 2, 18, 4, -4) },
	enderman = { picture = "enderman", width = 64, height = 32, scale = 1, boxes = {
		box(0, 0, -4, -8, -4, 8, 8, 8, 0, -14, 0, "head"),
		box(32, 16, -4, 0, -2, 8, 12, 4, 0, -14, 0, "body"),
		box(56, 0, -1, -2, -1, 2, 30, 2, -5, -12, 0, "armR"),
		box(56, 0, -1, -2, -1, 2, 30, 2, 5, -12, 0, "armL"),
		box(56, 0, -1, 0, -1, 2, 30, 2, -2, -6, 0, "leg1"),
		box(56, 0, -1, 0, -1, 2, 30, 2, 2, -6, 0, "leg2"),
	} },
	iron_golem = { picture = "iron_golem", width = 128, height = 128, scale = 1, boxes = {
		box(0, 0, -4, -12, -5.5, 8, 10, 8, 0, -7, -2, "head"),
		box(24, 0, -1, -5, -7.5, 2, 4, 2, 0, -7, -2, "head"),
		box(0, 40, -9, -2, -6, 18, 12, 11, 0, -7, 0, "body"),
		box(0, 70, -4.5, 10, -3, 9, 5, 6, 0, -7, 0, "body", 0, 0.5),
		box(60, 21, -13, -2.5, -3, 4, 30, 6, 0, -7, 0, "leg2"),
		box(60, 58, 9, -2.5, -3, 4, 30, 6, 0, -7, 0, "leg1"),
		box(37, 0, -3.5, -3, -3, 6, 16, 5, -4, 11, 0, "leg1"),
		box(60, 0, -3.5, -3, -3, 6, 16, 5, 5, 11, 0, "leg2"),
	} },
	slime = { picture = "slime", width = 64, height = 32, scale = 1, boxes = {
		box(0, 16, -3, 17, -3, 6, 6, 6, 0, 0, 0, "body"),
		box(0, 0, -4, 16, -4, 8, 8, 8, 0, 0, 0, "outer"),
	} },
	zombie = { picture = "zombie", width = 64, height = 64, scale = 1, boxes = person(4, false, "reach") },
	husk = { picture = "husk", width = 64, height = 64, scale = 1.0625, boxes = person(4, false, "reach") },
	drowned = { picture = "drowned", width = 64, height = 64, scale = 1, boxes = person(4, true, "reach") },
	skeleton = { picture = "skeleton", width = 64, height = 32, scale = 1, boxes = person(2, false) },
	stray = { picture = "stray", width = 64, height = 32, scale = 1, boxes = person(2, false) },
	wither_skeleton = { picture = "wither_skeleton", width = 64, height = 32, scale = 1.2, boxes = person(2, false) },
	squid = { picture = "squid", width = 64, height = 32, scale = 1, boxes = { box(0, 0, -6, 6, -6, 12, 16, 12, 0, 0, 0, "body") } },
}
for i = 0, 7 do -- the squid's arms
	local turn = i * math.pi / 4
	table.insert(shapes.squid.boxes, box(48, 0, -1, 0, -1, 2, 18, 2, math.cos(turn) * 5, 22, math.sin(turn) * 5, "body"))
end

function Mobs.shape(name: string): Shape?
	return shapes[name]
end

return Mobs

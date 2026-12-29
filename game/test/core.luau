-- Run with the Luau command line: luau game/test/core.luau
local VoxelWorld = require("../shared/VoxelWorld")
local Mesher = require("../shared/Mesher")
local Physics = require("../shared/Physics")
local Fluids = require("../shared/Fluids")
local IslandGen = require("../shared/IslandGen")
local FarMesher = require("../shared/FarMesher")
local Lag = require("../shared/Lag")

local function near(a, b, slack, what)
	assert(math.abs(a - b) <= slack, `{what}: expected about {b}, got {a}`)
end
local IDLE = { mx = 0, mz = 0, jump = false, sneak = false, sprint = false }
local function input(changes)
	local out = table.clone(IDLE)
	for k, v in changes do out[k] = v end
	return out
end
local function flat()
	local world = VoxelWorld.new()
	world.kinds = table.clone(IslandGen.KINDS)
	world.kinds[20] = { n = "Slab", f = 1, b = { { 0, 0, 0, 1, 0.5, 1 } }, r = { { 0, 0, 0, 1, 0.5, 1 } } }
	world.kinds[21] = { n = "Water", f = 4 + 64, t = 0.45 }
	world.kinds[23] = { n = "Kelp", f = 32 + 128, w = 21 }
	world.kinds[24] = { n = "Water", f = 4, t = 0.45, r = { { 0, 0, 0, 1, 0.5, 1 } } }
	world.kinds[22] = { n = "Ladder", f = 1 + 8, b = { { 0, 0, 0, 1, 1, 0.1 } }, r = { { 0, 0, 0, 1, 1, 0.1 } } }
	for cx = -2, 2 do
		for cz = -2, 2 do world.columns[VoxelWorld.columnKey(cx, cz)] = { min = 0, sections = {} } end
	end
	for x = -32, 47 do for z = -32, 47 do world:set(x, 9, z, 2) end end
	return world
end
local function run(world, s, i, ticks)
	for _ = 1, ticks do Physics.step(world, s, i) end
end

do -- storage and encoding round trip, including negative coordinates
	local world = flat()
	assert(world:get(-1, 9, -1) == 2 and world:get(0, 10, 0) == 0 and world:get(100, 9, 0) == nil and world:get(0, -1, 0) == nil)
	local again = VoxelWorld.decodeSection(world:encodeSection(-1, 0, -1))
	assert(buffer.tostring(again) == buffer.tostring(world.columns[VoxelWorld.columnKey(-1, -1)].sections[0]))
	local fromBridge = VoxelWorld.decodeSection("AAAACQIAAAEBAAAG") -- (0,2304) (2,256) (1,1536)
	assert(buffer.readu16(fromBridge, 2304 * 2) == 2 and buffer.readu16(fromBridge, 2303 * 2) == 0 and buffer.readu16(fromBridge, 4095 * 2) == 1)
end

do -- meshing covers every visible block exactly, with few boxes
	local world = flat()
	local cuboids, specials = Mesher.build(world, world.columns[VoxelWorld.columnKey(0, 0)].sections[0])
	assert(#cuboids == 1 and cuboids[1].sx == 16 and cuboids[1].sz == 16 and #specials == 0)
	world:set(4, 9, 4, 0); world:set(5, 10, 5, 20)
	cuboids, specials = Mesher.build(world, world.columns[VoxelWorld.columnKey(0, 0)].sections[0])
	local volume = 0
	for _, c in cuboids do volume += c.sx * c.sy * c.sz end
	assert(volume == 255 and #specials == 1, "volume " .. volume)
end

do -- only the top of a lake is drawn, but a waterfall is drawn all the way down
	local world = flat()
	for x = -1, 16 do for z = -1, 16 do for y = 10, 13 do world:set(x, y, z, 21) end end end
	local function sheets()
		return Mesher.water(world, world.columns[VoxelWorld.columnKey(0, 0)].sections[0], 0, 0, 0, nil, false)
	end
	local function of(list, face)
		local out = {}
		for _, s in list do if bit32.btest(s.open, bit32.lshift(1, face - 1)) then table.insert(out, s) end end
		return out
	end
	assert(#Mesher.build(world, world.columns[VoxelWorld.columnKey(0, 0)].sections[0]) == 1, "water is no box")
	local top = of(sheets(), 3)
	local area = 0
	for _, s in top do near(s.y + s.sy, 13.88, 0.005, "surface"); area += s.sx * s.sz end
	assert(area == 256, "surface area " .. area)
	assert(#sheets() == 1, "lake " .. #sheets())
	-- Kelp stands in the water and leaves no hole in it.
	for y = 10, 12 do world:set(5, y, 5, 23) end
	assert(#sheets() == 1, "kelp " .. #sheets())
	-- A lid on the water: the rest stays one height.
	world:set(8, 14, 8, 4)
	for _, s in of(sheets(), 3) do near(s.y + s.sy, 13.88, 0.005, "beside a lid") end
	world = flat()
	for y = 10, 13 do world:set(8, y, 8, 21) end
	world:set(9, 10, 8, 24)
	local list = sheets()
	local tall = 0
	for _, s in of(list, 6) do if s.x == 8 then tall += s.sy end end
	near(tall, 3.733, 0.01, "fall height") -- alone in the air, its top draws in a little
	for _, s in of(list, 1) do assert(s.y > 10 or s.sy == 0, "no side towards other water") end
end

do -- running water slopes the way it runs, without steps
	local world = flat()
	for i = 1, 7 do world.kinds[40 + i] = { n = "Water", f = 4, t = 0.45, r = { { 0, 0, 0, 1, (8 - i) / 9, 1 } } } end
	-- A channel three wide along x, from a spring at x = 2 to its end at x = 9.
	for z = 4, 6 do world:set(2, 10, z, 21); for i = 1, 7 do world:set(2 + i, 10, z, 40 + i) end end
	for x = 1, 10 do for _, z in { 3, 7 } do world:set(x, 10, z, 4) end end
	for z = 3, 7 do world:set(1, 10, z, 4) end
	local _, slopes = Mesher.water(world, world.columns[VoxelWorld.columnKey(0, 0)].sections[0], 0, 0, 0, nil, false)
	local at = {}
	for _, s in slopes do assert(s.sz == 3 and s.sx == 1, `one slope across the channel {s.sx} {s.sz}`); at[s.x] = s end
	for x = 3, 9 do
		local s = at[x]
		near(s.fx, 1, 1e-6, "runs along x"); near(s.fz, 0, 1e-6, "and only that way")
		assert(s.a > s.b, "goes down"); near(s.a, s.c, 0.004, "level across"); near(s.b, s.d, 0.004, "level across")
		near(at[x - 1].b, s.a, 0.004, "meets the one before")
	end
	assert(at[9].b < 0.1, "runs out thin")
	assert(select(1, Mesher.build(world, world.columns[VoxelWorld.columnKey(0, 0)].sections[0])) ~= nil)
	local s = Physics.new(5.5, 10, 5.5); run(world, s, IDLE, 40); assert(s.x > 6.5, "carries us along " .. s.x); near(s.z, 5.5, 0.01, "straight")
	-- At a ledge it runs towards the drop, and meets the fall at full height.
	world = flat(); world:set(5, 11, 5, 21); world:set(6, 10, 5, 21)
	local fx = Fluids.flow(world, 5, 11, 5); near(fx, 1, 1e-6, "towards the ledge")
	world:set(6, 11, 5, 41); world:set(6, 12, 5, 21)
	local _, more = Mesher.water(world, world.columns[VoxelWorld.columnKey(0, 0)].sections[0], 0, 0, 0, nil, false)
	for _, m in more do if m.x == 5 and m.y == 11 then near(m.b, 1, 0, "meets the fall"); near(m.d, 1, 0, "meets the fall") end end
end

do -- slabs side by side are one box
	local world = flat()
	for x = 2, 9 do for z = 3, 6 do world:set(x, 10, z, 20) end end
	local _, specials = Mesher.build(world, world.columns[VoxelWorld.columnKey(0, 0)].sections[0])
	assert(#specials == 1 and specials[1].sx == 8 and specials[1].sz == 4, "slabs " .. #specials)
end

do -- low places make us duck or crawl, and running under water is swimming
	local world = flat()
	local s = Physics.new(0.5, 10, 0.5); run(world, s, IDLE, 5)
	world:set(0, 11, 0, 4) -- a block above the head of somebody who lies there
	run(world, s, IDLE, 1); assert(s.height == 0.6, "crawls by itself " .. s.height)
	for x = 1, 6 do world:set(x, 11, 0, 4) end
	run(world, s, input({ mx = 1, sprint = true }), 60)
	assert(s.x > 3 and s.height == 0.6, `crawls through {s.x}`)
	run(world, s, input({ mx = 1 }), 90); assert(s.x > 7.4 and s.height == 1.8, `stands up {s.x} {s.height}`)
	world:set(20, 11, 0, 20); world.kinds[25] = { n = "Top slab", f = 1, b = { { 0, 0.5, 0, 1, 1, 1 } } }; world:set(20, 11, 0, 25)
	s = Physics.new(20.5, 10, 0.5); run(world, s, IDLE, 3); assert(s.height == 1.5, "ducks " .. s.height)
	for x = -30, 30 do for z = 20, 30 do for y = 10, 16 do world:set(x, y, z, if x % 3 == 0 then 23 else 21) end end end
	s = Physics.new(-25, 11, 25); run(world, s, input({ mx = 1, sprint = true }), 20)
	assert(s.swimming and s.height == 0.6, "swims")
	local x = s.x; run(world, s, input({ mx = 1, sprint = true }), 60); near(s.x - x, 60 * 0.196, 1, "swims on through kelp")
	assert(s.swimming)
	run(world, s, IDLE, 2); assert(not s.swimming and s.height == 1.8, "stops swimming")
	-- Out of the water into a hole one block high.
	for y = 10, 16 do for z = 20, 30 do for dx = 0, 6 do world:set(10 + dx, y, z, if y == 12 and z == 25 then 0 else 4) end end end
	s = Physics.new(5, 12.2, 25.5); run(world, s, input({ mx = 1, sprint = true }), 60)
	assert(s.x > 10.5 and s.height == 0.6, `swims into a hole {s.x} {s.y} {s.height}`)
end

do -- walking and sprinting speeds, jump height
	local world = flat()
	local s = Physics.new(0.5, 10, 0.5)
	run(world, s, IDLE, 5)
	assert(s.ground); near(s.y, 10, 1e-6, "standing height")
	run(world, s, input({ mx = 1 }), 20)
	local x = s.x; run(world, s, input({ mx = 1 }), 20); near(s.x - x, 4.317, 0.02, "walk speed")
	s = Physics.new(-20, 10, 0.5); run(world, s, IDLE, 5); run(world, s, input({ mx = 1, sprint = true }), 20)
	x = s.x; run(world, s, input({ mx = 1, sprint = true }), 20); near(s.x - x, 5.612, 0.03, "sprint speed")
	s = Physics.new(0.5, 10, 0.5); run(world, s, IDLE, 5)
	local top = 0
	for _ = 1, 8 do Physics.step(world, s, input({ jump = true })); top = math.max(top, s.y - 10) end
	near(top, 1.2522, 0.001, "jump height")
end

do -- walls stop, slabs are walked up, sneaking holds the edge, ladders climb, water floats
	local world = flat()
	for y = 10, 12 do world:set(5, y, 0, 4) end
	local s = Physics.new(0.5, 10, 0.5); run(world, s, IDLE, 3); run(world, s, input({ mx = 1 }), 60)
	near(s.x, 4.7, 2e-4, "wall")
	assert(s.x < 4.7, "stays clear of the wall")
	world:set(5, 10, 3, 20)
	s = Physics.new(4, 10, 3.5); run(world, s, IDLE, 3); run(world, s, input({ mx = 1 }), 6)
	near(s.y, 10.5, 1e-6, "slab")
	for x = 10, 20 do for z = 5, 12 do world:set(x, 9, z, 0) end end
	s = Physics.new(8.5, 10, 8.5); run(world, s, IDLE, 3); run(world, s, input({ mx = 1, sneak = true }), 100)
	assert(s.y == 10 and s.x > 9.9 and s.x < 10.301, `sneak edge {s.x} {s.y}`)
	for y = 10, 14 do world:set(0, y, 20, 22) end
	s = Physics.new(0.5, 10, 20.6); run(world, s, input({ mz = -1 }), 30)
	assert(s.y > 12, "ladder " .. s.y)
	for x = 20, 30 do for z = 20, 30 do for y = 10, 14 do world:set(x, y, z, 21) end end end
	s = Physics.new(25, 10, 25); run(world, s, input({ jump = true }), 80)
	assert(s.y > 13 and s.y < 15.5, "swim " .. s.y)
	s = Physics.new(500, 10, 0); run(world, s, IDLE, 20); assert(s.y == 10, "waits for terrain")
end

do -- ray casting reports the face and the exact point
	local world = flat()
	local hit = world:raycast(3.25, 12, 3.75, 0, -1, 0, 6)
	assert(hit and hit.x == 3 and hit.y == 9 and hit.z == 3 and hit.face == 1); near(hit.distance, 2, 1e-9, "ray"); near(hit.cx, 0.25, 1e-9, "cx")
	world:set(6, 11, 3, 4)
	hit = world:raycast(3.5, 11.5, 3.5, 1, 0, 0, 6)
	assert(hit and hit.x == 6 and hit.face == 4)
	assert(world:raycast(3.5, 12.5, 3.5, 0, 1, 0, 6) == nil)
end

do -- the island world: spawn is safe and the part count is sane
	local start = os.clock()
	local world = IslandGen.generate()
	local s = Physics.new(IslandGen.SPAWN[1], IslandGen.SPAWN[2] + 4, IslandGen.SPAWN[3])
	run(world, s, IDLE, 80); assert(s.ground, "spawn has ground")
	local parts, sections = 0, 0
	for cx = -5, 4 do for cz = -5, 4 do for sy = 0, 5 do
		local data = world:encodeSection(cx, sy, cz)
		if data then
			local a, b = Mesher.build(world, VoxelWorld.decodeSection(data))
			parts += #a + #b; sections += 1
		end
	end end end
	print(`island: {sections} sections, {parts} boxes, {math.floor((os.clock() - start) * 1000)} ms, standing at y={s.y}`)
	assert(parts < 15000)
end
do -- far land: faces are joined, close all gaps, and leave out what the near world covers
	local function tile(height: (number, number) -> number, look: ((number, number) -> number)?): buffer
		local data = buffer.create(18 * 18 * 2 + 512)
		for z = -1, 16 do
			for x = -1, 16 do
				buffer.writeu16(data, ((z + 1) * 18 + x + 1) * 2, height(x, z) + 512)
				if x >= 0 and z >= 0 and x < 16 and z < 16 then
					buffer.writeu8(data, 648 + (z * 16 + x) * 2, if look then look(x, z) else 0)
				end
			end
		end
		return data
	end
	local function area(faces: { any }, dir: number): number
		local sum = 0
		for _, f in faces do
			if f.dir == dir then
				sum += if dir == 0 then (f.x1 - f.x0) * (f.z1 - f.z0) else (f.x1 - f.x0 + f.z1 - f.z0) * (f.y1 - f.y0)
			end
		end
		return sum
	end
	local plain = FarMesher.build(tile(function() return 70 end), 0)
	assert(#plain == 5, #plain) -- one top, and a short wall on every side
	assert(plain[1].y0 == 70 and plain[1].x1 == 64 and plain[1].z1 == 64)
	local striped = FarMesher.build(tile(function() return 70 end, function(x) return x % 2 end), 1)
	assert(area(striped, 0) == 128 * 128)
	local step = FarMesher.build(tile(function(x) return if x < 8 then 60 else 80 end), 0)
	assert(area(step, 0) == 64 * 64 and area(step, 2) == 20 * 64 + 4 * 64, area(step, 2))
	local rough = tile(function(x, z) return 60 + (x * 7 + z * 13) % 11 end)
	assert(area(FarMesher.build(rough, 0), 0) == 64 * 64)
	local cut = FarMesher.build(rough, 0, function(x, z) return x < 4 end)
	assert(area(cut, 0) == 48 * 64)
	for _, f in cut do
		assert(f.x1 >= 16 and f.x0 >= 16)
	end
	assert(#FarMesher.build(rough, 0, function() return true end) == 0)
	assert(#FarMesher.build(buffer.create(648 + 512), 0) == 0)
end
do -- the warning when seeing further makes the game slow
	local lag, now = Lag.new(16), 0
	local function play(seconds: number, rate: number, view: number, steady: boolean?): string?
		local said = nil
		for _ = 1, seconds * rate do
			now += 1 / rate
			said = Lag.step(lag, now, 1 / rate, view, steady ~= false) or said
		end
		return said
	end
	assert(play(12, 60, 16) == nil)
	assert(play(20, 20, 48, false) == nil, "loading does not count")
	local said = play(6, 30, 48)
	assert(said and said:find("48 chunks run at 30") and said:find("16 chunks ran at 60"), said)
	assert(play(30, 30, 48) == nil, "said once")
	assert(play(12, 60, 32) == nil and play(12, 57, 64) == nil, "a small loss is fine")
	assert(play(40, 20, 64) == nil, "not again so soon")
	now += 400
	assert((play(20, 20, 64) or ""):find("only 20 frames"))
	-- Through several steps of the slider the first rate counts.
	lag = Lag.new(8)
	play(6, 60, 8)
	play(1, 60, 12, false)
	assert((play(6, 40, 24) or ""):find("8 chunks ran at 60"))
end
print("core tests passed")

--!strict
-- Players and creatures: boxes that hang from joints, with a picture on every side.
-- Players wear their own skin. Creatures without a shape in Mobs get a simple one of our own.
local Workspace = game:GetService("Workspace")
local AssetService = game:GetService("AssetService")
local Renderer = require(script.Parent.Renderer)
local Mobs = require(script.Parent.Mobs)
local ItemModel = require(script.Parent.ItemModel)
local Shared = game:GetService("ReplicatedStorage").Shared
local VoxelWorld = require(Shared.VoxelWorld)
local Textures = require(Shared.Textures)

local EntityView = {}

type Piece = {
	part: BasePart,
	joint: Vector3, -- where it turns, in blocks from the feet
	offset: CFrame, -- from the joint to the middle of the part
	role: string, -- how it moves
	tilt: number,
	limb: string?,
}
type Entity = {
	id: number, kind: string, w: number, h: number, pieces: { Piece }, label: TextLabel?, model: Model,
	x: number, y: number, z: number, yaw: number, pitch: number, tx: number, ty: number, tz: number, tyaw: number, tpitch: number,
	body: number, -- where the body points; the head can look elsewhere
	stride: number, pace: number, -- how far the legs are and how wide they swing
	attack: number, sneak: boolean, flash: number, still: boolean, flat: boolean, debt: number, holds: boolean, kx: number, kz: number, root: Vector3?, colour: { Color3 },
}

local B = Renderer.BLOCK
local PIXEL = 1 / 16
local entities: { [number]: Entity } = {}
local folder = Instance.new("Folder")
folder.Name = "Creatures"
folder.Parent = Workspace

local DARK = Color3.fromHex("2f2840")
local WHITE = Color3.new(1, 1, 1)
local HURT = Color3.fromHex("ff7a80")
-- For players without a skin of their own.
local SHIRTS = { Color3.fromHex("5d4a86"), Color3.fromHex("3f8f8a"), Color3.fromHex("c2704a"), Color3.fromHex("4f7fb8"), Color3.fromHex("7a9a4a"), Color3.fromHex("b05a78") }
local FACES = { Color3.fromHex("e8b894"), Color3.fromHex("c68f66"), Color3.fromHex("8a5a3c"), Color3.fromHex("f0cdb0") }

-- Which part of a player each box of Mobs.person is, and where its outer layer starts on the skin.
local LIMBS = { "head", "body", "right arm", "left arm", "right leg", "left leg" }
local OUTER = { { 32, 0 }, { 16, 32 }, { 40, 32 }, { 48, 48 }, { 0, 32 }, { 0, 48 } }
local PERSON = 0.9375 -- players are drawn a little smaller than 32 pixels

local function newPart(shape: Enum.PartType, size: Vector3, colour: Color3, material: Enum.Material, model: Model): Part
	local part = Instance.new("Part")
	part.Shape = shape
	part.Anchored = true
	part.CanCollide = false
	part.CanQuery = false
	part.CanTouch = false
	part.Size = size * B
	part.Color = colour
	part.Material = material
	part.TopSurface = Enum.SurfaceType.Smooth
	part.BottomSurface = Enum.SurfaceType.Smooth
	part.Parent = model
	return part
end

-- Heights in a shape count down from 24 and its x points to the creature's left.
local function hang(b: Mobs.Box, scale: number): (Vector3, CFrame, Vector3)
	local size = Vector3.new(b.w, b.h, b.d)
	local joint = Vector3.new(-b.px, 24 - b.py, b.pz) * PIXEL * scale
	local middle = Vector3.new(-(b.x + b.w / 2), -(b.y + b.h / 2), b.z + b.d / 2) * PIXEL * scale
	return joint, CFrame.new(middle), (size + Vector3.one * b.grow * 2) * PIXEL * scale
end

-- The six sides of a box on a skin, in pixels: x, y, width, height.
local function unfold(u: number, v: number, size: Vector3): { [Enum.NormalId]: { number } }
	local w, h, d = size.X, size.Y, size.Z
	return {
		[Enum.NormalId.Right] = { u, v + d, d, h },
		[Enum.NormalId.Front] = { u + d, v + d, w, h },
		[Enum.NormalId.Left] = { u + d + w, v + d, d, h },
		[Enum.NormalId.Back] = { u + d * 2 + w, v + d, w, h },
		[Enum.NormalId.Top] = { u + d, v, w, d },
		[Enum.NormalId.Bottom] = { u + d + w, v, w, d },
	}
end

local function average(pixels: buffer, area: { number }): (Color3, number)
	local r, g, b, n = 0, 0, 0, 0
	for y = area[2], area[2] + area[4] - 1 do
		for x = area[1], area[1] + area[3] - 1 do
			local at = (y * 64 + x) * 4
			if buffer.readu8(pixels, at + 3) > 127 then
				r += buffer.readu8(pixels, at)
				g += buffer.readu8(pixels, at + 1)
				b += buffer.readu8(pixels, at + 2)
				n += 1
			end
		end
	end
	return if n > 0 then Color3.fromRGB(r // n, g // n, b // n) else DARK, n
end

-- `width` and `height` are the size of the whole picture.
local function paint(part: BasePart, content: Content, u: number, v: number, size: Vector3, width: number, height: number)
	for side, area in unfold(u, v, size) do
		if area[3] > 0 and area[4] > 0 then
			local picture = Instance.new("Decal")
			picture.Face = side
			picture.ColorMapContent = content
			picture.ResampleMode = Enum.ResamplerMode.Pixelated
			picture.UVOffset = Vector2.new(area[1] / width, area[2] / height)
			picture.UVScale = Vector2.new(area[3] / width, area[4] / height)
			picture.Parent = part
		end
	end
end

local function build(kind: string, name: string, w: number, h: number, tint: Color3): (Model, { Piece })
	local model = Instance.new("Model")
	local pieces: { Piece } = {}
	local shape = Mobs.shape(name)
	-- A simple part: it turns at its upper end.
	local function add(form: Enum.PartType, size: Vector3, frame: CFrame, colour: Color3, material: Enum.Material, role: string?)
		local up = Vector3.new(0, if role then size.Y / 2 else 0, 0)
		table.insert(pieces, { part = newPart(form, size, colour, material, model), joint = frame.Position + up, offset = CFrame.new(-up) * frame.Rotation, role = role or "body", tilt = 0 })
	end
	local block, ball = Enum.PartType.Block, Enum.PartType.Ball
	local v, at = Vector3.new, CFrame.new
	if kind == "player" then
		for i, b in Mobs.person(4, true) do
			local joint, offset, size = hang(b, PERSON)
			table.insert(pieces, { part = newPart(block, size, SHIRTS[1], Enum.Material.SmoothPlastic, model), joint = joint, offset = offset, role = b.role, tilt = 0, limb = LIMBS[i] })
		end
		for side = -1, 1, 2 do
			table.insert(pieces, { part = newPart(block, v(1.6, 1.2, 0.3) * PIXEL, DARK, Enum.Material.SmoothPlastic, model), joint = v(0, 24, 0) * PIXEL * PERSON,
				offset = at(v(side * 1.8, 3.6, -4) * PIXEL * PERSON), role = "head", tilt = 0, limb = "eye" })
		end
	elseif shape and Textures.mob(shape.picture) then
		local scale = if name == "slime" then math.max(w, 0.5) / 0.52 else shape.scale
		for _, b in shape.boxes do
			local joint, offset, size = hang(b, scale)
			local picture = b.picture or shape.picture
			local part = newPart(block, size, Color3.fromHex(Textures.mobColour(picture)), Enum.Material.SmoothPlastic, model)
			local outer = b.role == "outer" or b.picture ~= nil
			part.Transparency = if outer then 1 else 0
			part.CastShadow = not outer
			paint(part, Content.fromUri(Textures.mob(picture) :: string), b.u, b.v, v(b.w, b.h, b.d), shape.width, shape.height)
			table.insert(pieces, { part = part, joint = joint, offset = offset, role = b.role, tilt = b.tilt })
		end
	elseif kind == "passive" then
		local size = math.min(w, h)
		add(ball, v(size, size, size), at(0, h * 0.5, 0), tint:Lerp(WHITE, 0.35), Enum.Material.Fabric)
		add(ball, v(size * 0.55, size * 0.55, size * 0.55), at(0, h * 0.68, -w * 0.42), tint, Enum.Material.Fabric)
		for side = -1, 1, 2 do
			add(ball, v(1, 1, 1) * size * 0.1, at(side * size * 0.14, h * 0.74, -w * 0.42 - size * 0.25), DARK, Enum.Material.SmoothPlastic)
			add(block, v(size * 0.16, h * 0.28, size * 0.16), at(side * size * 0.24, h * 0.14, 0), DARK, Enum.Material.Fabric, if side > 0 then "leg1" else "leg2")
		end
	elseif kind == "hostile" then
		local turned = CFrame.Angles(0, math.pi / 4, 0)
		add(block, v(w * 0.7, h * 0.62, w * 0.7), at(0, h * 0.5, 0) * turned, DARK, Enum.Material.Slate)
		add(block, v(w * 0.42, h * 0.26, w * 0.42), at(0, h * 0.86, 0) * turned, tint:Lerp(DARK, 0.55), Enum.Material.Slate)
		add(block, v(w * 0.36, h * 0.2, w * 0.36), at(0, h * 0.1, 0) * turned, DARK, Enum.Material.Slate)
		add(block, v(w * 0.4, h * 0.035, 0.05), at(0, h * 0.86, -w * 0.32), Color3.fromHex("ff5f6d"), Enum.Material.Neon)
	elseif kind == "item" then
		local part = ItemModel.build(name, 0.28 * B, tint, model)
		table.insert(pieces, { part = part, joint = v(0, 0.32, 0), offset = CFrame.identity, role = "body", tilt = 0 })
	else
		add(block, v(w, h, w), at(0, h / 2, 0), tint, Enum.Material.SmoothPlastic)
	end
	model.Parent = folder
	return model, pieces
end

local function plain(e: Entity, name: string)
	local number = 0
	for i = 1, #name do
		number = (number * 31 + string.byte(name, i)) % 65521
	end
	local shirt, skin = SHIRTS[number % #SHIRTS + 1], FACES[number // 7 % #FACES + 1]
	for i, piece in e.pieces do
		local limb = piece.limb
		if limb == "held" then
			continue
		end
		e.colour[i] = if limb == "head" then skin elseif limb == "eye" then DARK elseif limb and string.find(limb, "leg") then shirt:Lerp(DARK, 0.6) else shirt
		piece.part.Color = e.colour[i]
	end
end

-- Skins -----------------------------------------------------------------------
type Skin = { pixels: buffer, content: Content? }
local skins: { [string]: Skin } = {}

function EntityView.skin(hash: string, data: string)
	local pixels = VoxelWorld.fromBase64(data)
	if buffer.len(pixels) < 16384 then
		return
	end
	local skin: Skin = { pixels = pixels, content = nil }
	-- Needs "Mesh / Image APIs" to be on in the game's settings. Without it only the colours are used.
	local ok, problem = pcall(function()
		local image = AssetService:CreateEditableImage({ Size = Vector2.new(64, 64) })
		image:WritePixelsBuffer(Vector2.zero, Vector2.new(64, 64), pixels)
		skin.content = Content.fromObject(image)
	end)
	if not ok then
		warn("Skins are shown as plain colours: " .. tostring(problem))
	end
	skins[hash] = skin
end

function EntityView.wear(id: number, hash: string, slim: boolean)
	local e, skin = entities[id], skins[hash]
	if not e or not skin or e.kind ~= "player" then
		return
	end
	-- Take off what was worn before.
	for i = #e.pieces, 1, -1 do
		if e.pieces[i].limb == "outer" then
			e.pieces[i].part:Destroy()
			table.remove(e.pieces, i)
			table.remove(e.colour, i)
		end
	end
	local boxes = Mobs.person(4, true)
	for i = 1, #e.pieces do
		local piece = e.pieces[i]
		local b = boxes[i]
		if piece.limb == "held" then
			continue
		elseif not b then
			piece.part.Transparency = if skin.content then 1 else 0 -- the eyes are on the skin
			continue
		end
		if slim and (i == 3 or i == 4) then
			b.w = 3
			b.x = if i == 3 then -2 else -1
		end
		local joint, offset, size = hang(b, PERSON)
		local pixels = Vector3.new(b.w, b.h, b.d)
		piece.part.Size = size * B
		piece.joint, piece.offset = joint, offset
		e.colour[i] = average(skin.pixels, unfold(b.u, b.v, pixels)[Enum.NormalId.Front])
		piece.part.Color = e.colour[i]
		piece.part:ClearAllChildren()
		if skin.content then
			paint(piece.part, skin.content, b.u, b.v, pixels, 64, 64)
			-- The outer layer: hats, jackets and sleeves.
			local seen = 0
			for _, area in unfold(OUTER[i][1], OUTER[i][2], pixels) do
				local _, n = average(skin.pixels, area)
				seen += n
			end
			if seen > 0 then
				b.grow = if i == 1 then 0.5 else 0.25
				local _, _, big = hang(b, PERSON)
				local outer = newPart(Enum.PartType.Block, big, e.colour[i], Enum.Material.SmoothPlastic, e.model)
				outer.Transparency = 1
				outer.CastShadow = false
				paint(outer, skin.content, OUTER[i][1], OUTER[i][2], pixels, 64, 64)
				table.insert(e.pieces, { part = outer, joint = joint, offset = offset, role = piece.role, tilt = 0, limb = "outer" })
				table.insert(e.colour, e.colour[i])
			end
		end
	end
	e.still = false
end

function EntityView.add(id: number, kind: string, label: string, w: number, h: number, hex: string, x: number, y: number, z: number, yaw: number, pitch: number?, name: string?)
	EntityView.remove(id)
	local model, pieces = build(kind, name or "", w, h, Color3.fromHex(hex))
	local colours = {}
	for i, piece in pieces do
		colours[i] = piece.part.Color
	end
	local entity: Entity = {
		id = id, kind = kind, w = w, h = h, pieces = pieces, label = nil, model = model,
		x = x, y = y, z = z, yaw = yaw, pitch = pitch or 0, tx = x, ty = y, tz = z, tyaw = yaw, tpitch = pitch or 0,
		body = yaw, stride = 0, pace = 0, attack = 1, sneak = false, flash = 0, still = false, flat = false, debt = 0, holds = false, kx = 0, kz = 0, root = nil, colour = colours,
	}
	if kind == "player" then
		plain(entity, label)
		local board = Instance.new("BillboardGui")
		board.Size = UDim2.fromOffset(200, 24)
		board.StudsOffsetWorldSpace = Vector3.new(0, h * B * 0.35, 0)
		board.MaxDistance = 120
		board.Adornee = pieces[1].part
		board.Parent = model
		local text = Instance.new("TextLabel")
		text.Size = UDim2.fromScale(1, 1)
		text.BackgroundTransparency = 1
		text.TextColor3 = Color3.fromHex("fff3dc")
		text.TextStrokeTransparency = 0.5
		text.Font = Enum.Font.GothamMedium
		text.TextSize = 16
		text.Text = label
		text.Parent = board
		entity.label = text
	end
	entities[id] = entity
end

function EntityView.rename(id: number, label: string)
	local entity = entities[id]
	if entity and entity.label then
		(entity.label :: TextLabel).Text = label
	end
end

function EntityView.move(id: number, x: number, y: number, z: number, yaw: number, pitch: number?)
	local e = entities[id]
	if e then
		e.tx, e.ty, e.tz, e.tyaw, e.tpitch = x, y, z, yaw, pitch or 0
		if (Vector3.new(x, y, z) - Vector3.new(e.x, e.y, e.z)).Magnitude > 8 then
			e.x, e.y, e.z = x, y, z
		end
	end
end

-- Swinging an arm, or starting and stopping to sneak.
function EntityView.act(id: number, what: string)
	local e = entities[id]
	if e then
		if what == "swing" then
			e.attack = 0
		else
			e.sneak = what == "sneak"
			e.flat = what == "flat"
		end
		e.still = false
	end
end

function EntityView.hurt(id: number)
	if entities[id] then
		entities[id].flash = 0.3
	end
end

-- Something hit it: it is pushed aside on the screen and comes back. Minecraft knows nothing of this.
function EntityView.knock(id: number, x: number, z: number)
	local e = entities[id]
	if e then
		e.kx, e.kz = math.clamp(e.kx + x, -1.5, 1.5), math.clamp(e.kz + z, -1.5, 1.5)
		e.still = false
	end
end

-- Whoever a ball at this place touches. r: how big it is.
function EntityView.near(x: number, y: number, z: number, r: number): number?
	for id, e in entities do
		local half = e.w / 2 + r
		if id >= 0 and e.kind ~= "item" and math.abs(e.x - x) < half and math.abs(e.z - z) < half and y > e.y - r and y < e.y + e.h + r then
			return id
		end
	end
	return nil
end

function EntityView.remove(id: number)
	local e = entities[id]
	if e then
		e.model:Destroy()
		entities[id] = nil
	end
end

function EntityView.has(id: number): boolean
	return entities[id] ~= nil
end

function EntityView.clear()
	for id in entities do
		EntityView.remove(id)
	end
end

-- The nearest creature the player is pointing at.
function EntityView.raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, reach: number): (number?, number)
	local best, distance = nil, reach
	for id, e in entities do
		if e.kind ~= "item" then
			local half = e.w / 2 + 0.05
			local t = VoxelWorld.rayBox(ox, oy, oz, dx, dy, dz, e.x - half, e.y, e.z - half, e.x + half, e.y + e.h, e.z + half)
			if t and t < distance then
				best, distance = id, t
			end
		end
	end
	return best, distance
end

-- Puts an item in the right hand; "" takes it away.
function EntityView.hold(id: number, name: string)
	local e = entities[id]
	if not e then
		return
	end
	local arm: Piece? = nil
	for i = #e.pieces, 1, -1 do
		local piece = e.pieces[i]
		if piece.limb == "held" then
			piece.part:Destroy()
			table.remove(e.pieces, i)
			table.remove(e.colour, i)
		elseif piece.role == "armR" or piece.role == "reachR" then
			arm = piece
		end
	end
	e.holds = arm ~= nil and name ~= ""
	if arm and name ~= "" then
		local part, cube = ItemModel.build(name, (if Textures.cube(name) then 0.28 else 0.6) * B, WHITE, e.model)
		local offset = if cube
			then CFrame.new(0, -10.5 * PIXEL, -4 * PIXEL) * CFrame.Angles(0, math.pi / 4, 0)
			else CFrame.new(0, -9.5 * PIXEL, -7 * PIXEL) * CFrame.Angles(0, math.pi / 2, 0) * CFrame.Angles(0, 0, -0.35)
		table.insert(e.pieces, { part = part, joint = arm.joint, offset = offset, role = arm.role, tilt = 0, limb = "held" })
		table.insert(e.colour, part.Color)
	end
	e.still = false
end

-- Our own right arm, for the view through our eyes. All parts belong at the same place.
function EntityView.arm(parent: Instance, hash: string?, slim: boolean, pixel: number): { BasePart }
	local skin = if hash then skins[hash] else nil
	local size = Vector3.new(if slim then 3 else 4, 12, 4)
	local part = newPart(Enum.PartType.Block, size * pixel / B, FACES[1], Enum.Material.SmoothPlastic, parent :: Model)
	part.CastShadow = false
	local list: { BasePart } = { part }
	if skin then
		part.Color = average(skin.pixels, unfold(40, 16, size)[Enum.NormalId.Front])
		if skin.content then
			paint(part, skin.content, 40, 16, size, 64, 64)
			local sleeve = newPart(Enum.PartType.Block, (size + Vector3.one * 0.5) * pixel / B, part.Color, Enum.Material.SmoothPlastic, parent :: Model)
			sleeve.Transparency = 1
			sleeve.CastShadow = false
			paint(sleeve, skin.content, 40, 32, size, 64, 64)
			table.insert(list, sleeve)
		end
	end
	return list
end

local TURN = math.pi * 2
local function turnTo(from: number, to: number): number
	return (to - from + math.pi) % TURN - math.pi
end

-- The angles of a joint: forward and up, sideways, and outwards. Follows how Minecraft's creatures move.
local function pose(e: Entity, role: string, now: number): (number, number, number)
	local swing = e.stride * 0.6662
	if role == "head" then
		return e.pitch + (if e.flat then math.pi / 2 - 0.2 else 0), math.clamp(turnTo(e.body, e.yaw), -1.3, 1.3), 0
	elseif role == "leg1" then
		return math.cos(swing) * 1.4 * e.pace, 0, 0
	elseif role == "leg2" then
		return -math.cos(swing) * 1.4 * e.pace, 0, 0
	elseif role == "tail" then
		return -math.cos(swing) * 0.2 * e.pace, math.sin(now * 2 + e.id) * 0.1, 0
	end
	local side = string.sub(role, -1)
	local right = side == "R"
	if role == "armR" or role == "armL" then
		local forward = -math.cos(swing) * e.pace * (if right then 1 else -1) - math.sin(now * 1.34) * 0.05 * (if right then 1 else -1)
		local out = (math.cos(now * 1.8) * 0.05 + 0.05) * (if right then 1 else -1)
		if e.sneak then
			forward -= 0.4
		elseif e.flat then
			forward = math.pi - 0.3 + math.sin(swing * 1.5 + (if right then 0 else math.pi)) * 0.7 * e.pace
		end
		if right and e.holds then
			forward = forward * 0.5 + 0.3
		end
		if right and e.attack < 1 then
			local t = e.attack
			forward += math.sin((1 - (1 - t) ^ 4) * math.pi) * 1.2 + math.sin(t * math.pi) * 0.4
			return forward, math.sin(math.sqrt(t) * TURN) * 0.4, out
		end
		return forward, 0, out
	elseif role == "reachR" or role == "reachL" then
		local hit = if e.attack < 1 then math.sin(e.attack * math.pi) * 0.8 else 0
		return math.pi / 2 - hit + math.sin(now * 1.34) * 0.05, 0, 0
	elseif role == "wingR" or role == "wingL" then
		local flap = if math.abs(e.ty - e.y) > 0.06 then math.abs(math.sin(now * 25)) * 1.2 else 0
		return 0, 0, if right then flap else -flap
	elseif string.sub(role, 1, 6) == "spider" then
		local pair = tonumber(side) :: number
		local left = string.sub(role, 7, 7) == "L"
		local spread = ({ 0.785, 0.393, -0.393, -0.785 })[pair + 1]
		local step = math.cos(swing * 2 + pair * math.pi / 2) * 0.4 * e.pace
		local lift = math.abs(math.sin(swing + pair * math.pi / 2)) * 0.4 * e.pace
		local down = (if pair == 0 or pair == 3 then 0.785 else 0.58) - lift
		return 0, (spread + step) * (if left then 1 else -1), if left then down else -down
	end
	return 0, 0, 0
end

function EntityView.step(dt: number)
	local now = os.clock()
	local camera = Workspace.CurrentCamera
	local eye = if camera then camera.CFrame.Position else Vector3.zero
	local frameTime = dt
	-- All parts are moved in one go, which is much cheaper than one at a time.
	local parts: { BasePart }, frames: { CFrame } = {}, {}
	for _, e in entities do
		-- Far creatures move in fewer, larger steps.
		dt = frameTime + e.debt
		if dt < 0.09 and (Renderer.toStuds(e.x, e.y, e.z) - eye).Magnitude > 32 * B then
			e.debt = dt
			continue
		end
		e.debt = 0
		local ease = 1 - math.exp(-dt * 10)
		local px, pz = e.x, e.z
		e.x += (e.tx - e.x) * ease
		e.y += (e.ty - e.y) * ease
		e.z += (e.tz - e.z) * ease
		e.yaw += turnTo(e.yaw, e.tyaw) * ease
		e.pitch += (e.tpitch - e.pitch) * ease
		-- The legs swing wider with speed, and come to rest when the creature stops.
		local speed = math.sqrt((e.x - px) ^ 2 + (e.z - pz) ^ 2) / math.max(dt, 0.001) / 20
		e.pace += (math.min(speed * 4, 1) - e.pace) * ease
		e.stride += e.pace * dt * 20
		local moving = speed > 0.02
		local off = turnTo(e.body, e.yaw)
		if moving or e.kind ~= "player" then
			e.body += off * ease
		elseif math.abs(off) > 0.87 then
			e.body += off - math.sign(off) * 0.87
		end
		if e.attack < 1 then
			e.attack = math.min(1, e.attack + dt / 0.3)
		end
		local place = Renderer.toStuds(e.x, e.y, e.z)
		if e.kx ~= 0 or e.kz ~= 0 then
			place += Vector3.new(e.kx, math.sqrt(e.kx * e.kx + e.kz * e.kz) * 0.4, e.kz) * B
			local calm = math.exp(-dt * 4)
			e.kx, e.kz = e.kx * calm, e.kz * calm
			if math.abs(e.kx) + math.abs(e.kz) < 0.02 then
				e.kx, e.kz = 0, 0
			end
		end
		local alive = moving or e.pace > 0.01 or e.flash > 0 or e.attack < 1 or math.abs(off) > 0.002 or e.kind == "player" or e.kind == "item" or math.abs(e.tpitch - e.pitch) > 0.002
		-- Creatures that stand still cost nothing.
		if not alive and e.still and e.root and place:FuzzyEq(e.root, 0.0005) then
			continue
		end
		e.still = not alive
		e.root = place
		local root = CFrame.new(place)
		if e.kind == "item" then
			root *= CFrame.new(0, math.sin(now * 2 + e.id) * 0.2, 0) * CFrame.Angles(0, now * 1.5, 0)
		else
			root *= CFrame.Angles(0, e.body, 0)
			if e.flat then
				root *= CFrame.new(0, 0.3 * B, 0.9 * B) * CFrame.Angles(-math.pi / 2, 0, 0)
			end
		end
		for i, piece in e.pieces do
			local forward, sideways, out = pose(e, piece.role, now)
			local joint = piece.joint
			forward -= piece.tilt
			if e.sneak and e.kind == "player" then
				if piece.role == "body" then
					forward -= 0.5
					joint -= Vector3.new(0, 3.2, 0) * PIXEL
				elseif piece.role == "head" then
					joint -= Vector3.new(0, 4.2, 0) * PIXEL
				elseif string.sub(piece.role, 1, 3) == "arm" then
					joint -= Vector3.new(0, 3.2, 0) * PIXEL
				else
					joint += Vector3.new(0, 0, 4) * PIXEL
				end
			end
			local frame = root * CFrame.new(joint * B) * CFrame.Angles(0, sideways, 0) * CFrame.Angles(0, 0, out) * CFrame.Angles(forward, 0, 0)
			table.insert(parts, piece.part)
			table.insert(frames, frame * CFrame.new(piece.offset.Position * B) * piece.offset.Rotation)
			if e.flash > 0 then
				local hurt = e.flash - dt > 0
				piece.part.Color = if hurt then HURT else e.colour[i]
				for _, picture in piece.part:GetChildren() do
					if picture:IsA("Decal") then
						picture.Color3 = if hurt then HURT else WHITE
					end
				end
			end
		end
		e.flash = math.max(0, e.flash - dt)
	end
	if #parts > 0 then
		Workspace:BulkMoveTo(parts, frames, Enum.BulkMoveMode.FireCFrameChanged)
	end
end

return EntityView

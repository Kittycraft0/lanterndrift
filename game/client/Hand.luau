--!strict
-- What we see of ourselves: our hand, or the item in it.
local Workspace = game:GetService("Workspace")
local EntityView = require(script.Parent.EntityView)
local ItemModel = require(script.Parent.ItemModel)

local Hand = {}

local folder = Instance.new("Folder")
folder.Name = "Hand"
folder.Parent = Workspace

local PIXEL = 0.085 -- studs; small and near, so the hand rarely reaches into a wall
local arm: { BasePart } = {}
local item: BasePart? = nil
local cube = false
local shown = ""
local swing, raise, bob, eating = 1, 1, 0, 0

local function clear()
	folder:ClearAllChildren()
	table.clear(arm)
	item = nil
end

-- name: the held item, or "" for the empty hand.
function Hand.hold(name: string, colour: string, skin: string?, slim: boolean, pack: string)
	local key = `{name}/{skin}/{slim}/{pack}`
	if key == shown then
		return
	end
	shown = key
	clear()
	raise = 0
	if name == "" then
		arm = EntityView.arm(folder, skin, slim, PIXEL)
	else
		local built, whole = ItemModel.build(name, 0.4 * PIXEL * 16, Color3.fromHex(colour), folder)
		item, cube = built, whole
		if not whole then
			built.Size = Vector3.new(0.68 * PIXEL * 16, 0.68 * PIXEL * 16, 0.02)
		end
	end
end

function Hand.swing()
	if swing > 0.5 then
		swing = 0
	end
end

local function turn(x: number, y: number, z: number): CFrame
	return CFrame.Angles(math.rad(x), math.rad(y), math.rad(z))
end
-- A block in front of our eyes is this many studs. The hand is small and near, which looks the same.
local NEAR = PIXEL * 16
local function at(x: number, y: number, z: number): CFrame
	return CFrame.new(x * NEAR, y * NEAR, z * NEAR)
end
-- How a hand holds things: turned half away, as in Minecraft.
local BLOCK_POSE = turn(0, 45, 0)
local ITEM_POSE = at(1.13 / 16, 3.2 / 16, 1.13 / 16) * turn(0, -90, 25) * turn(0, 180, 0)
local ARM_POSE = at(-1, 3.6, 3.5) * turn(0, 0, 120) * turn(200, 0, 0) * turn(0, -135, 0) * at(5.6 - 6 / 16, 6 / 16, 0) * turn(0, 0, 180)

-- walked: how far the feet have gone, in blocks. using: seconds the item has been in use, or nil.
function Hand.step(camera: CFrame, dt: number, visible: boolean, walked: number, pace: number, using: number?, eats: boolean)
	swing = math.min(1, swing + dt / 0.3)
	raise = math.min(1, raise + dt / 0.18)
	bob += (pace - bob) * math.min(1, dt * 10)
	eating += ((if using then 1 else 0) - eating) * math.min(1, dt * 12)
	if not visible then
		camera = CFrame.new(0, -5000, 0)
	end
	local quick = math.sqrt(swing)
	local reach, late = math.sin(quick * math.pi), math.sin(swing * swing * math.pi)
	local down = -0.6 * (1 - raise)
	local base = camera * CFrame.new(math.sin(walked * math.pi * 0.6) * 0.05 * bob, -math.abs(math.cos(walked * math.pi * 0.6)) * 0.06 * bob, 0)
	if item then
		local pose = if cube then BLOCK_POSE else ITEM_POSE
		local rest = at(0.56, -0.52 + down, -0.72)
		local hit = at(-0.4 * reach, 0.2 * math.sin(quick * math.pi * 2), -0.2 * math.sin(swing * math.pi))
		local frame = hit * rest * turn(0, 45 - 20 * late, 0) * turn(0, 0, -20 * reach) * turn(-80 * reach, 0, 0) * turn(0, -45, 0) * pose
		if eating > 0.01 and eats then
			local chew = math.abs(math.cos((using or 0) * math.pi * 5)) * 0.1
			frame = at(0, chew * eating, 0) * at(0.6 * eating, -0.5 * eating, 0) * turn(0, 90 * eating, 0) * turn(10 * eating, 0, 0) * turn(0, 0, 30 * eating) * rest * pose
		elseif using then
			frame = frame:Lerp(at(0.3, -0.35, -0.8) * pose, eating)
		end
		item.CFrame = base * frame
	else
		local hit = at(0.64 - 0.3 * reach, -0.6 + down + 0.4 * math.sin(quick * math.pi * 2), -0.72 - 0.4 * math.sin(swing * math.pi))
		local frame = hit * turn(0, 45, 0) * turn(0, 70 * reach, 0) * turn(0, 0, -20 * late) * ARM_POSE
		for _, part in arm do
			part.CFrame = base * frame
		end
	end
end

return Hand

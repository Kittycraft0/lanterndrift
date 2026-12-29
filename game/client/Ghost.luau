--!strict
-- Flying around as our Roblox avatar, away from our body, and throwing balls. See server/GhostMode.
-- The balls are real Roblox parts that bounce off the drawn blocks. Whom they hit is worked out here.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Workspace = game:GetService("Workspace")
local Physics = require(ReplicatedStorage.Shared.Physics)
local Fluids = require(ReplicatedStorage.Shared.Fluids)
local Textures = require(ReplicatedStorage.Shared.Textures)
local Renderer = require(script.Parent.Renderer)
local EntityView = require(script.Parent.EntityView)
local Effects = require(script.Parent.Effects)
local Sounds = require(script.Parent.Sounds)
local Sky = require(script.Parent.Sky)
local Hud = require(script.Parent.Hud)

local Ghost = {}
Ghost.on = false
Ghost.onChange = function(_on: boolean) end

local B = Renderer.BLOCK
local MOST, LIFE = 70, 14 -- balls at once, and seconds until they are gone
local THROW = 34 -- blocks a second
local world = Renderer.world()
local remote: RemoteEvent? = nil

local folder = Instance.new("Folder")
folder.Name = "Ghosts"
folder.Parent = Workspace

-- Avatars ---------------------------------------------------------------------
type Avatar = { id: number, model: Model?, root: BasePart?, idle: AnimationTrack?, fly: AnimationTrack?, moving: boolean?, x: number, y: number, z: number, tx: number, ty: number, tz: number, yaw: number, pitch: number, tyaw: number, place: string, seen: number, speed: number }
local avatars: { [number]: Avatar } = {}

local function dressed(a: Avatar)
	if a.model then
		return
	end
	local bodies = ReplicatedStorage:FindFirstChild("Ghosts")
	local source = bodies and bodies:FindFirstChild(tostring(a.id))
	if not source then
		return -- still on its way
	end
	local model = source:Clone() :: Model
	local root = model:FindFirstChild("HumanoidRootPart") :: BasePart?
	local humanoid = model:FindFirstChildOfClass("Humanoid")
	if not root or not humanoid then
		return
	end
	root.Anchored = true
	model.PrimaryPart = root
	humanoid.EvaluateStateMachine = false
	local player = Players:GetPlayerByUserId(a.id)
	humanoid.DisplayName = if player then player.Name else ""
	if a.id == Players.LocalPlayer.UserId then
		humanoid.DisplayDistanceType = Enum.HumanoidDisplayDistanceType.None
	end
	model.Parent = folder
	a.model, a.root = model, root
	pcall(function()
		local animator = humanoid:FindFirstChildOfClass("Animator") or Instance.new("Animator", humanoid)
		local function load(id: number): AnimationTrack
			local animation = Instance.new("Animation")
			animation.AnimationId = `rbxassetid://{id}`
			local track = animator:LoadAnimation(animation)
			track.Looped = true
			return track
		end
		a.idle, a.fly = load(507766388), load(507767968) -- Roblox's own standing and falling
	end)
end

local function drop(id: number)
	local a = avatars[id]
	if a then
		if a.model then
			a.model:Destroy()
		end
		avatars[id] = nil
	end
end

local function place(a: Avatar, dt: number)
	dressed(a)
	local root = a.root
	if not root then
		return
	end
	local moving = a.speed > 2
	if moving ~= a.moving then
		a.moving = moving
		local start, stop = if moving then a.fly else a.idle, if moving then a.idle else a.fly
		if stop then
			stop:Stop(0.3)
		end
		if start then
			start:Play(0.3)
		end
	end
	local lean = -math.clamp(a.speed / 22, 0, 1) * 0.9
	local bob = math.sin(os.clock() * 2 + a.id) * 0.06
	local frame = CFrame.new(Renderer.toStuds(a.x, a.y + 0.95 + bob, a.z)) * CFrame.Angles(0, a.yaw, 0) * CFrame.Angles(lean, 0, 0)
	root.CFrame = root.CFrame:Lerp(frame, math.min(1, dt * 18))
end

-- Balls -----------------------------------------------------------------------
type Ball = { part: Part, born: number, r: number, last: Vector3, hit: { [number]: number }, wet: boolean, noise: number }
local balls: { Ball } = {}
local SMOOTH = PhysicalProperties.new(0.5, 0.35, 0.78, 1, 1)

local function throw(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, hue: number)
	if #balls >= MOST then
		local old = table.remove(balls, 1) :: Ball
		old.part:Destroy()
	end
	Renderer.setTouchable(true)
	local part = Instance.new("Part")
	part.Name = "Ball"
	part.Shape = Enum.PartType.Ball
	part.Size = Vector3.one * size * B
	part.Color = Color3.fromHSV(hue % 1, 0.75, 1)
	part.Material = Enum.Material.SmoothPlastic
	part.TopSurface, part.BottomSurface = Enum.SurfaceType.Smooth, Enum.SurfaceType.Smooth
	part.CustomPhysicalProperties = SMOOTH
	part.CanTouch, part.CanQuery = false, false
	part.CFrame = CFrame.new(Renderer.toStuds(x, y, z))
	part.Parent = folder
	part.AssemblyLinearVelocity = Vector3.new(vx, vy, vz) * B
	local ball: Ball = { part = part, born = os.clock(), r = size / 2, last = Vector3.new(vx, vy, vz) * B, hit = {}, wet = false, noise = 0 }
	table.insert(balls, ball)
	Sounds.play("player.attack", 0.4, 1.4, part.Position)
end

local function inside(px: number, py: number, pz: number, r: number, x: number, y: number, z: number, h: number): boolean
	return math.abs(px - x) < 0.3 + r and math.abs(pz - z) < 0.3 + r and py > y - r and py < y + h + r
end

-- me: our body in the world, which a ball pushes a little, as a snowball would. Never while we sneak.
local function roll(dt: number, me: Physics.State, sneaking: boolean, playing: boolean)
	local now = os.clock()
	for i = #balls, 1, -1 do
		local ball = balls[i]
		local part = ball.part
		if now - ball.born > LIFE or not part.Parent then
			part:Destroy()
			table.remove(balls, i)
			continue
		end
		local studs = part.Position
		local at = Renderer.toBlocks(studs)
		local v = part.AssemblyLinearVelocity
		-- A sudden turn means that it hit something: crumbs fly and the block is heard.
		if (v - ball.last).Magnitude > 32 and now > ball.noise and ball.last.Magnitude > 20 then
			ball.noise = now + 0.12
			local way = ball.last.Unit
			local hit = world:raycast(at.X, at.Y, at.Z, way.X, way.Y, way.Z, ball.r + 1.2)
			local kind = hit and world.kinds[hit.kind]
			if hit and kind then
				Sounds.play("dig." .. (kind.s or "stone"), 0.7, 0.8, studs)
				Effects.crumble(Renderer.toStuds(hit.x + hit.cx, hit.y + hit.cy, hit.z + hit.cz), (Textures.sides(kind.x)), Color3.fromHex(kind.c or "888888"), math.ceil(ball.r * 20))
			end
		end
		-- In water it slows down and comes up again.
		local wet = Fluids.of(world, world:get(math.floor(at.X), math.floor(at.Y), math.floor(at.Z))) == 1
		if wet then
			if not ball.wet and v.Magnitude > 15 then
				Sounds.play("player.splash", 0.5, 1.2, studs)
			end
			v = v * math.max(0, 1 - 2.5 * dt) + Vector3.new(0, (Workspace.Gravity + 60) * dt, 0)
			part.AssemblyLinearVelocity = v
		end
		ball.wet = wet
		local speed = v.Magnitude
		if speed > 12 and now - ball.born > 0.05 then
			local push = v.Unit
			local function bounce()
				part.AssemblyLinearVelocity = Vector3.new(-v.X * 0.45, math.abs(v.Y) * 0.4 + 18, -v.Z * 0.45)
				Sounds.play("player.hurt", 0.35, 1.5, studs)
			end
			local id = EntityView.near(at.X, at.Y, at.Z, ball.r)
			if id and now > (ball.hit[id] or 0) then
				ball.hit[id] = now + 0.6
				EntityView.hurt(id)
				EntityView.knock(id, push.X * ball.r * 2.4, push.Z * ball.r * 2.4)
				bounce()
			elseif playing and now > (ball.hit[0] or 0) and inside(at.X, at.Y, at.Z, ball.r, me.x, me.y, me.z, me.height) then
				ball.hit[0] = now + 0.6
				if not sneaking then
					me.vx += push.X * 0.3
					me.vz += push.Z * 0.3
					if me.ground then
						me.vy = 0.25
						me.ground = false
					end
				end
				bounce()
			elseif Ghost.on and now - ball.born > 0.5 and now > (ball.hit[-2] or 0) and inside(at.X, at.Y, at.Z, ball.r, Ghost.state.x, Ghost.state.y, Ghost.state.z, 1.8) then
				ball.hit[-2] = now + 0.6
				Ghost.state.vx += push.X * 0.8
				Ghost.state.vy += push.Y * 0.8
				Ghost.state.vz += push.Z * 0.8
				bounce()
			end
			for _, a in avatars do
				if a.id ~= Players.LocalPlayer.UserId and now - ball.born > 0.3 and now > (ball.hit[-a.id - 10] or 0) and inside(at.X, at.Y, at.Z, ball.r, a.x, a.y, a.z, 1.8) then
					ball.hit[-a.id - 10] = now + 0.6
					bounce()
				end
			end
		end
		ball.last = part.AssemblyLinearVelocity
	end
	if #balls == 0 then
		Renderer.setTouchable(false)
	end
end

-- Ourselves -------------------------------------------------------------------
Ghost.state = Physics.new(0, 0, 0)
Ghost.yaw, Ghost.pitch = 0, 0
local before = { x = 0, y = 0, z = 0 }
local clock, sent, nextThrow = 0, 0, 0
local firing = false
local mine: Avatar? = nil

local function newAvatar(id: number, x: number, y: number, z: number, yaw: number): Avatar
	return { id = id, model = nil, root = nil, idle = nil, fly = nil, moving = nil, x = x, y = y, z = z, tx = x, ty = y, tz = z, yaw = yaw, pitch = 0, tyaw = yaw, place = Sky.place(), seen = os.clock(), speed = 0 }
end

local function enter(me: Physics.State, yaw: number, pitch: number)
	Ghost.on = true
	Ghost.state = Physics.new(me.x, me.y + 0.2, me.z)
	Ghost.state.flying = true
	Ghost.state.vy = 0.5
	Ghost.yaw, Ghost.pitch = yaw, pitch
	before.x, before.y, before.z = Ghost.state.x, Ghost.state.y, Ghost.state.z
	mine = newAvatar(Players.LocalPlayer.UserId, me.x, me.y, me.z, yaw)
	avatars[(mine :: Avatar).id] = mine :: Avatar
	Hud.toast("You left your body. WASD fly, Space up, Shift down, click throws, right click throws a big one")
	Ghost.onChange(true)
end

function Ghost.leave(tell: boolean?)
	if Ghost.on then
		Ghost.on = false
		firing = false
		drop(Players.LocalPlayer.UserId)
		mine = nil
		if tell and remote then
			remote:FireServer("off")
		end
		Hud.toast("Back in your body")
		Ghost.onChange(false)
	end
end

-- The place in the world moved on the screen, or we went somewhere else.
function Ghost.clear()
	for _, ball in balls do
		ball.part:Destroy()
	end
	table.clear(balls)
	Renderer.setTouchable(false)
end

function Ghost.try(words: string)
	if remote then
		remote:FireServer("code", words)
	end
end

function Ghost.trigger(down: boolean)
	firing = down and Ghost.on
end

local function eyes(): (Vector3, Vector3)
	local frame = CFrame.Angles(0, Ghost.yaw, 0) * CFrame.Angles(Ghost.pitch, 0, 0)
	return Vector3.new(Ghost.state.x, Ghost.state.y + 1.5, Ghost.state.z), frame.LookVector
end

function Ghost.fire(big: boolean?)
	local now = os.clock()
	if not Ghost.on or now < nextThrow then
		return
	end
	nextThrow = now + (if big then 0.45 else 0.14)
	local from, way = eyes()
	-- Towards what the cross in the middle of the screen points at.
	local hit = world:raycast(from.X, from.Y, from.Z, way.X, way.Y, way.Z, 60)
	local goal = from + way * (if hit then hit.distance else 60)
	local hand = Vector3.new(Ghost.state.x, Ghost.state.y + 1.1, Ghost.state.z) + way * 1.1
	local aim = if (goal - hand).Magnitude > 1.5 then (goal - hand).Unit else way
	local size, hue = if big then 1.3 else 0.45, math.random()
	local v = aim * THROW * (if big then 0.8 else 1) + Vector3.new(Ghost.state.vx, Ghost.state.vy, Ghost.state.vz) * 20
	v = v:Max(-Vector3.one * 95):Min(Vector3.one * 95)
	throw(hand.X, hand.Y, hand.Z, v.X, v.Y, v.Z, size, hue)
	if remote then
		remote:FireServer("ball", { hand.X, hand.Y, hand.Z, v.X, v.Y, v.Z, size, hue }, Sky.place())
	end
end

-- Moves us, everybody else who flies, and the balls.
function Ghost.step(dt: number, free: boolean, held: { [string]: boolean }, me: Physics.State, sneaking: boolean, playing: boolean)
	if Ghost.on then
		local s = Ghost.state
		clock = math.min(clock + dt, Physics.STEP * 5)
		while clock >= Physics.STEP do
			clock -= Physics.STEP
			before.x, before.y, before.z = s.x, s.y, s.z
			local forward = (if free and held.w then 1 else 0) - (if free and held.s then 1 else 0)
			local side = (if free and held.d then 1 else 0) - (if free and held.a then 1 else 0)
			local length = math.max(1, math.sqrt(forward * forward + side * side))
			local sin, cos = math.sin(Ghost.yaw), math.cos(Ghost.yaw)
			s.flying = true
			Physics.step(world, s, {
				mx = (-sin * forward + cos * side) / length, mz = (-cos * forward - sin * side) / length,
				jump = free and held.jump == true, sneak = free and held.sneak == true, sprint = free and held.sprint == true,
			})
		end
		local blend = clock / Physics.STEP
		local a = mine
		if a then
			a.x, a.y, a.z = before.x + (s.x - before.x) * blend, before.y + (s.y - before.y) * blend, before.z + (s.z - before.z) * blend
			a.yaw = Ghost.yaw
			a.speed = math.sqrt(s.vx * s.vx + s.vz * s.vz) * 20
			a.place, a.seen = Sky.place(), os.clock()
		end
		if firing and free then
			Ghost.fire(false)
		end
		sent += dt
		if sent > 0.1 and remote then
			sent = 0
			remote:FireServer("move", s.x, s.y, s.z, Ghost.yaw, Ghost.pitch, Sky.place())
		end
	end
	for id, a in avatars do
		if os.clock() - a.seen > 4 or a.place ~= Sky.place() then
			drop(id)
			continue
		end
		if a ~= mine then
			local ease = 1 - math.exp(-dt * 9)
			local px, pz = a.x, a.z
			a.x += (a.tx - a.x) * ease
			a.y += (a.ty - a.y) * ease
			a.z += (a.tz - a.z) * ease
			a.yaw += ((a.tyaw - a.yaw + math.pi) % (2 * math.pi) - math.pi) * ease
			a.speed += (math.sqrt((a.x - px) ^ 2 + (a.z - pz) ^ 2) / math.max(dt, 0.001) - a.speed) * ease
		end
		place(a, dt)
	end
	if #balls > 0 then
		roll(dt, me, sneaking, playing)
	end
end

-- Where the camera is while we fly: behind us, closer when a wall is in the way.
function Ghost.camera(): (CFrame, number, number, number)
	local a = mine
	local x, y, z = Ghost.state.x, Ghost.state.y, Ghost.state.z
	if a then
		x, y, z = a.x, a.y, a.z
	end
	local frame = CFrame.new(Renderer.toStuds(x, y + 1.7, z)) * CFrame.Angles(0, Ghost.yaw, 0) * CFrame.Angles(Ghost.pitch, 0, 0)
	local back = -frame.LookVector
	local wall = world:raycast(x, y + 1.7, z, back.X, back.Y, back.Z, 4.5)
	return frame + back * ((if wall then math.max(0.3, wall.distance - 0.3) else 4.5) * B), x, y, z
end

-- getBody: our body and where it looks.
function Ghost.start(getBody: () -> (Physics.State, number, number))
	task.spawn(function()
		local r = ReplicatedStorage:WaitForChild("Ghost") :: RemoteEvent
		remote = r
		r.OnClientEvent:Connect(function(what: string, who: any, a: any, b: any, c: any, d: any, e: any, f: any)
			if what == "on" then
				enter(getBody())
			elseif what == "off" then
				Ghost.leave()
			elseif what == "no" then
				Hud.toast("Nothing happens.")
			elseif what == "gone" then
				drop(who)
			elseif what == "move" and f == Sky.place() then
				local other = avatars[who]
				if not other then
					other = newAvatar(who, a, b, c, d)
					avatars[who] = other
				end
				other.tx, other.ty, other.tz, other.tyaw, other.pitch, other.seen, other.place = a, b, c, d, e, os.clock(), f
			elseif what == "ball" and b == Sky.place() then
				throw(a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8])
			end
		end)
	end)
end

return Ghost

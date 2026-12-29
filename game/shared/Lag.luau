--!strict
-- Notices when seeing further makes the game slow on this computer, and says so.
local Lag = {}

local WINDOW = 5 -- seconds of play for one measurement
local SLOW = 50 -- frames a second; above that nobody needs a warning
local BAD = 25
local QUIET = 300 -- seconds between two hints about a slow game

export type State = { view: number, frames: number, time: number, rate: number?, before: { view: number, rate: number }?, bad: number, told: number }
function Lag.new(view: number): State
	return { view = view, frames = 0, time = 0, rate = nil, before = nil, bad = 0, told = -QUIET }
end

-- Once a frame. steady: nothing is being loaded, and the window is in front. Returns what to tell the player.
function Lag.step(state: State, now: number, dt: number, view: number, steady: boolean): string?
	if view ~= state.view then
		-- Only going further can make it slower. What counts is the rate before the first of several steps.
		if view < state.view then
			state.before = nil
		elseif not state.before and state.rate then
			state.before = { view = state.view, rate = state.rate }
		end
		state.view, state.rate, state.frames, state.time, state.bad = view, nil, 0, 0, 0
	end
	if not steady or dt > 0.5 then
		state.frames, state.time = 0, 0
		return nil
	end
	state.frames += 1
	state.time += dt
	if state.time < WINDOW then
		return nil
	end
	local rate = state.frames / state.time
	state.rate, state.frames, state.time = rate, 0, 0
	local before = state.before
	state.before = nil
	if before and rate < SLOW and rate < before.rate * 0.85 then
		state.told = now
		return `Lag warning: {view} chunks run at {math.floor(rate + 0.5)} frames a second here, {before.view} chunks ran at {math.floor(before.rate + 0.5)}`
	end
	state.bad = if rate < BAD then state.bad + 1 else 0
	if state.bad >= 3 and view > 8 and now - state.told > QUIET then
		state.told, state.bad = now, 0
		return `Lag warning: only {math.floor(rate + 0.5)} frames a second. A shorter view may help (M, Options)`
	end
	return nil
end

return Lag

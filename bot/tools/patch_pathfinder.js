// Idempotent fixes to mineflayer-pathfinder 2.4.5, applied at startup (an npm install would undo hand edits).
// From upstream PR #375 and Mindcraft's pathfinder patch (MIT):
//  1. goto(): an empty 'noPath' result resolved as success, so callers thought they had arrived.
//  2. stop() with no path left stopPathing set; the next path was cancelled at once.
//  3. digging waited for onGround: a bot floating in a flooded pit never dug out.
const fs = require('fs'), path = require('path'), vm = require('vm');
const dir = path.join(__dirname, '../node_modules/mineflayer-pathfinder');
const edits = [
  ['lib/goto.js',
    `      if (results.path.length === 0) {
        cleanup()
      } else if (results.status === 'noPath') {`,
    `      if (results.status === 'noPath') { // patched: noPath first
        cleanup(error('NoPath', 'No path to the goal!'))
      } else if (results.path.length === 0 && results.status !== 'timeout') {
        cleanup()
      } else if (results.status === 'noPath') {`],
  ['index.js',
    `  bot.pathfinder.stop = () => {
    stopPathing = true
  }`,
    `  bot.pathfinder.stop = () => {
    if (path.length === 0) { stop(); return } // patched: nothing to finish, stop now
    stopPathing = true
  }`],
  ['index.js',
    `      if (!digging && bot.entity.onGround) {`,
    `      if (!digging && (bot.entity.onGround || bot.entity.isInWater)) { // patched: dig while floating too`],
  // 4. In water, 0.2-0.4 off the column centre, the 0.6-wide box sat half under the ceiling of the next column and never
  //    rose (feet at ceiling - 1.8, forward+jump, 'success' path). Flowing water pushes nearly as hard as a swim stroke,
  //    so steering partly sideways never won: steer only across the direction of travel until centred.
  ['index.js',
    [`    if (bot.entity.isInWater) {
      bot.setControlState('jump', true)
      bot.setControlState('sprint', false)`,
    `    if (bot.entity.isInWater) {
      { const cx = Math.floor(p.x) + 0.5 - p.x, cz = Math.floor(p.z) + 0.5 - p.z // patched: centre before the step
        if (bot.entity.isCollidedHorizontally && (Math.abs(cx) > 0.18 || Math.abs(cz) > 0.18) && performance.now() - lastNodeTime > 700) bot.look(Math.atan2(-cx, -cz), 0) }
      bot.setControlState('jump', true)
      bot.setControlState('sprint', false)`],
    `    if (bot.entity.isInWater) {
      { // patched: centre across the direction of travel before the step up
        const cx = Math.floor(p.x) + 0.5 - p.x, cz = Math.floor(p.z) + 0.5 - p.z
        const diag = Math.abs(dx) > 0.6 && Math.abs(dz) > 0.6, alongX = Math.abs(dx) >= Math.abs(dz)
        const sx = diag || !alongX ? cx : 0, sz = diag || alongX ? cz : 0
        if (nextPoint.y - p.y > 0.3 && Math.max(Math.abs(sx), Math.abs(sz)) > 0.12 && performance.now() - lastNodeTime > 500) bot.look(Math.atan2(-sx, -sz), 0)
      }
      bot.setControlState('jump', true)
      bot.setControlState('sprint', false)`],
  // 5. After placing a block the bot walks back to returnPos, and nothing else runs until it is within 0.2 of it, height
  //    included, with no time limit and across new goals. Fallen or pushed off, it held 'forward' for up to 17 minutes
  //    with every goal ignored: 63 of 120 stalls on 25 Dec (path_update 30-1000 s old, moving=false, keys=forward).
  ['index.js',
    `      if (!moveToBlock(returningPos)) return
      returningPos = null
    }`,
    `      // patched: level distance only, and give up when it is out of reach or takes over 1.5 s
      const rd = Math.hypot(returningPos.x + 0.5 - bot.entity.position.x, returningPos.z + 0.5 - bot.entity.position.z)
      if (!returningSince) returningSince = performance.now()
      if (rd > 0.2) {
        if (rd < 2.5 && Math.abs(returningPos.y - bot.entity.position.y) < 1.2 && performance.now() - returningSince < 1500) { moveToBlock(returningPos); return }
        bot.emit('path_fix', 'return')
      }
      returningPos = null
      returningSince = 0
      bot.setControlState('forward', false)
    }`],
  ['index.js',
    `  let returningPos = null
  let stopPathing = false`,
    `  let returningPos = null
  let returningSince = 0 // patched
  let goalReplans = 0 // patched
  let stopPathing = false`],
  // 6. A finished path that is not at the goal left pathUpdated set: no new path, standing still until the caller's timeout.
  ['index.js',
    `          bot.emit('goal_reached', stateGoal)
          stateGoal = null
        }
        fullStop()
        return
      }
      // not done yet`,
    `          bot.emit('goal_reached', stateGoal)
          stateGoal = null
        } else if (!dynamicGoal && stateGoal && !astartTimedout && goalReplans < 4) { // patched: plan again from here
          goalReplans++
          pathUpdated = false
          bot.emit('path_fix', 'replan')
        }
        fullStop()
        return
      }
      // not done yet`],
  ['index.js',
    `    dynamicGoal = dynamic
    bot.emit('goal_updated', goal, dynamic)`,
    `    dynamicGoal = dynamic
    goalReplans = 0 // patched
    bot.emit('goal_updated', goal, dynamic)`],
  // 7. 'back' left held by an interrupted moveToEdge cancelled 'forward' (keys=forward+back, no movement).
  ['index.js',
    `    bot.look(Math.atan2(-dx, -dz), 0)
    bot.setControlState('forward', true)
    bot.setControlState('jump', false)`,
    `    bot.look(Math.atan2(-dx, -dz), 0)
    if (bot.controlState.back) { bot.setControlState('back', false); bot.setControlState('sneak', false) } // patched
    bot.setControlState('forward', true)
    bot.setControlState('jump', false)`],
  // 8. A step that failed for 3.5 s was planned again from the same cell, for ever. Remember it for 2 minutes and plan
  //    around it (lib/movements.js drops it from the neighbours).
  ['index.js',
    [`      // should never take this long to go to the next node
      resetPath('stuck')`,
    `      // should never take this long to go to the next node
      if (nextPoint.hash) { // patched: remember the failed step
        const bad = (stateMovements.badSteps ||= new Map())
        const fy = bot.entity.onGround ? Math.ceil(p.y - 0.001) : Math.floor(p.y)
        if (bad.size > 300) bad.clear()
        bad.set(Math.floor(p.x) + ',' + fy + ',' + Math.floor(p.z) + '>' + nextPoint.hash, Date.now() + 120000)
        bot.emit('path_fix', 'badStep')
      }
      resetPath('stuck')`],
    `      // should never take this long to go to the next node
      if (nextPoint.hash) { // patched: remember the failed step
        const bad = (stateMovements.badSteps ||= new Map())
        const fy = bot.entity.onGround ? Math.ceil(p.y - 0.001) : Math.floor(p.y)
        if (bad.size > 300) bad.clear()
        bad.set(Math.floor(p.x) + ',' + fy + ',' + Math.floor(p.z) + '>' + nextPoint.hash, Date.now() + 120000)
        const kind = (bot.entity.isInWater ? 'water' : bot.entity.onGround ? 'ground' : 'air') + (nextPoint.y - fy > 0.4 ? 'Up' : nextPoint.y - fy < -0.6 ? 'Down' : 'Level') + (Math.abs(dx) > 0.6 && Math.abs(dz) > 0.6 ? 'Diag' : '')
        bot.emit('path_fix', 'badStep', kind, p.x.toFixed(2) + ',' + p.y.toFixed(2) + ',' + p.z.toFixed(2) + ' > ' + nextPoint.hash)
      }
      resetPath('stuck')`],
  ['lib/movements.js',
    `    this.getMoveUp(node, neighbors)

    return neighbors`,
    `    this.getMoveUp(node, neighbors)

    if (this.badSteps && this.badSteps.size) { // patched: steps that just failed
      const now = Date.now()
      return neighbors.filter((m) => !(this.badSteps.get(node.hash + '>' + m.hash) > now))
    }
    return neighbors`],
  // 9. A diagonal step up needs a sprint: at walking speed the physics check never passes, so the bot stood still with no
  //    keys held (22 stalls on 25 Dec, all of them this move, where sprinting is off). Straight steps reach the same cell.
  ['lib/movements.js',
    `    if (y === 1) { // Case jump up by 1
      if (blockC.height`,
    `    if (y === 1) { // Case jump up by 1
      if (!this.allowSprinting) return // patched
      if (blockC.height`],
  // 10. mineflayer puts the held item back in a loop with no pause and no end: with the pack full and the click not taking,
  //     the whole process span there, all four bots still and 3 GB of memory gone (27 Dec 00:15). At most 30 clicks.
  ['../mineflayer/lib/plugins/inventory.js',
    `    while (window.selectedItem) {
      const item = window.findItemRange(`,
    `    let clicks = 0 // patched
    while (window.selectedItem) {
      if (++clicks > 3) await new Promise((resolve) => setTimeout(resolve, 60)) // patched
      if (clicks > 30) { bot.emit('path_fix', 'cursorStuck'); window.selectedItem = null; break } // patched
      const item = window.findItemRange(`],
  // 11. The walking simulation reads blocks from the fast tables when they are there (worlds/minecraft/fastblock.js).
  ['lib/physics.js',
    `this.world = { getBlock: (pos) => { return bot.blockAt(pos, false) } }`,
    `this.world = { getBlock: (pos) => { const f = bot.pathfinder?.movements?.__at; return f ? f(pos) : bot.blockAt(pos, false) } } // patched`],
  // 12. The thinking time per tick was read once, when the search began: a search begun in a slow moment kept 4 ms a tick to
  //     the end. And the time limit counted the clock, not the thinking: at 1-2 ticks a second 12 s held about 0.1 s of
  //     search, and the way to the portal failed 5 times in 11 minutes (life #707). Ask every tick, and give up only once
  //     it has really thought for minWork ms (or 4 times the limit has gone by).
  ['lib/astar.js',
    `  compute () {
    const computeStartTime = performance.now()
    while (!this.openHeap.isEmpty()) {
      if (performance.now() - computeStartTime > this.tickTimeout) { // compute time per tick
        return this.makeResult('partial', this.bestNode)
      }
      if (performance.now() - this.startTime > this.timeout) { // total compute time`,
    `  compute () {
    const computeStartTime = performance.now()
    const share = this.budget ? this.budget() : this.tickTimeout // patched
    while (!this.openHeap.isEmpty()) {
      if (performance.now() - computeStartTime > share) { // compute time per tick
        this.worked = (this.worked || 0) + performance.now() - computeStartTime // patched
        return this.makeResult('partial', this.bestNode)
      }
      if (performance.now() - this.startTime > this.timeout && (!this.minWork || (this.worked || 0) + performance.now() - computeStartTime > this.minWork || performance.now() - this.startTime > this.timeout * 4)) { // total compute time, patched`],
  ['index.js',
    `    const astarContext = new AStar(start, movements, goal, timeout, tickTimeout, searchRadius)
    let result`,
    `    const astarContext = new AStar(start, movements, goal, timeout, tickTimeout, searchRadius)
    if (options.tickTimeout === undefined && bot.pathfinder.budget) { astarContext.budget = bot.pathfinder.budget; astarContext.minWork = bot.pathfinder.minWork } // patched
    let result`],
  // 13. A diagonal step past an open shaft at the corner: the jump slid along the wall into it. All three falls whose last
  //     second was recorded in full (7, 25 and 68 blocks) were this step up. Dear going up, a little dearer on the level.
  ['lib/movements.js',
    [`    const blockD = this.getBlock(node, dir.x, -1, dir.z)
    if (this.openShaft(node, dir.x, 0) || this.openShaft(node, 0, dir.z)) cost += y === 1 ? 50 : 2 // patched
    if (y === 1) { // Case jump up by 1`,
    `    const blockD = this.getBlock(node, dir.x, -1, dir.z)
    if (y === 1) { // Case jump up by 1`],
    `    const blockD = this.getBlock(node, dir.x, -1, dir.z)
    // the body is 0.6 wide: between two corners it brushes both, and one of them may be lava, fire or a cactus
    if ([blockB1, blockC1, blockB2, blockC2].some((b) => this.blocksToAvoid.has(b.type))) return // patched
    if (this.openShaft(node, dir.x, 0) || this.openShaft(node, 0, dir.z)) cost += y === 1 ? 50 : 2 // patched
    if (y === 1) { // Case jump up by 1`],
  ['lib/movements.js',
    [`  openShaft (node, dx, dz) { // patched: nothing to land on within 4 below the feet, and nothing in the way at foot height
    for (let k = 0; k >= -4; k--) { const b = this.getBlock(node, dx, k, dz); if (b.physical || b.climbable || (b.liquid && b.safe)) return false }
    return true
  }

  getLandingBlock (node, dir) {`,
    `  getLandingBlock (node, dir) {`],
    `  openShaft (node, dx, dz) { // patched: nothing to land on within 4 below the feet, and nothing in the way at foot height
    for (let k = 0; k >= -4; k--) { const b = this.getBlock(node, dx, k, dz); if (b.liquid && !b.safe) return true /* lava, however shallow */; if (b.physical || b.climbable || (b.liquid && b.safe)) return false }
    return true
  }

  getLandingBlock (node, dir) {`],
  // 15. fullStop() moves the bot to the centre of the cell it is in: a tenth of a block past an edge, that was the middle of
  //     the shaft (the traces of the falls end on an exact .5). Over a deep drop, move back onto the ledge it still touches.
  ['index.js',
    `    const blockX = Math.floor(bot.entity.position.x) + 0.5
    const blockZ = Math.floor(bot.entity.position.z) + 0.5
`,
    `    if (backOntoLedge()) return // patched
    const blockX = Math.floor(bot.entity.position.x) + 0.5
    const blockZ = Math.floor(bot.entity.position.z) + 0.5
`],
  ['index.js',
    `  function fullStop () {`,
    `  function backOntoLedge () { // patched: true when it stands over a deep drop (never centre it there)
    const p = bot.entity.position, at = { x: Math.floor(p.x), y: Math.floor(p.y + 0.01), z: Math.floor(p.z) }
    if (!stateMovements || bot.entity.isInWater || !stateMovements.openShaft(at, 0, 0)) return false
    const fx = p.x - at.x, fz = p.z - at.z, sx = fx < 0.35 ? -1 : fx > 0.65 ? 1 : 0, sz = fz < 0.35 ? -1 : fz > 0.65 ? 1 : 0
    for (const [x, z] of [[sx, 0], [0, sz], [sx, sz]]) {
      if ((!x && !z) || stateMovements.openShaft(at, x, z)) continue
      if (stateMovements.getBlock(at, x, 0, z).physical || stateMovements.getBlock(at, x, 1, z).physical) continue
      if (x) p.x = x < 0 ? at.x - 0.31 : at.x + 1.31
      if (z) p.z = z < 0 ? at.z - 0.31 : at.z + 1.31
      bot.emit('path_fix', 'backOntoLedge')
      return true
    }
    return true
  }

  function fullStop () {`],
  // 14. Sprinting carried it one cell past its step and over an edge: 19 blocks (1 health left) and 33 blocks (27 Dec 02:32,
  //     02:40). With a drop just beyond the next step, walk that step.
  ['index.js',
    `    } else if (stateMovements.allowSprinting && physics.canStraightLine(path, true)) {
      bot.setControlState('jump', false)
      bot.setControlState('sprint', true)`,
    `    } else if (stateMovements.allowSprinting && physics.canStraightLine(path, true)) {
      bot.setControlState('jump', false)
      const edge = dropBeyond(nextPoint, dx, dz) // patched
      if (edge && nextPoint.hash !== lastEdge) { lastEdge = nextPoint.hash; bot.emit('path_fix', 'edgeWalk') }
      bot.setControlState('sprint', !edge)`],
  ['index.js',
    `  let goalReplans = 0 // patched
  let stopPathing = false`,
    `  let goalReplans = 0 // patched
  let stopPathing = false
  let lastEdge = null // patched
  function dropBeyond (next, dx, dz) { // patched: nothing to land on in the cell past this step, the way it is going
    const at = { x: Math.floor(next.x), y: Math.min(Math.floor(next.y + 0.01), Math.floor(bot.entity.position.y + 0.01)), z: Math.floor(next.z) }
    const sx = Math.abs(dx) > 0.3 ? Math.sign(dx) : 0, sz = Math.abs(dz) > 0.3 ? Math.sign(dz) : 0
    const open = (x, z) => (x || z) && stateMovements.openShaft(at, x, z)
    return !!(open(sx, 0) || open(0, sz) || open(sx, sz))
  }`],
  // 16. A last look before every step: nothing to land on a step ahead (the ground changed since the plan, or it was moved off
  //     its way): stop, remember the step, plan again from here.
  ['index.js',
    `      dx = nextPoint.x - p.x
      dz = nextPoint.z - p.z
    }

    bot.look(Math.atan2(-dx, -dz), 0)`,
    `      dx = nextPoint.x - p.x
      dz = nextPoint.z - p.z
    }

    if (walksOff(p, dx, dz, nextPoint)) { // patched
      if (nextPoint.hash) (stateMovements.badSteps ||= new Map()).set(Math.floor(p.x) + ',' + (bot.entity.onGround ? Math.ceil(p.y - 0.001) : Math.floor(p.y)) + ',' + Math.floor(p.z) + '>' + nextPoint.hash, Date.now() + 20000)
      bot.emit('ledge_stop', p.clone(), nextPoint)
      resetPath('ledge')
      fullStop()
      return
    }

    bot.look(Math.atan2(-dx, -dz), 0)`],
  ['index.js',
    [`  function walksOff (p, dx, dz, next) { // patched
    const far = Math.hypot(dx, dz)
    if (bot.entity.isInWater || far < 0.05) return false
    const y = Math.floor(p.y + 0.01), k = Math.min(0.6, far) / far
    const ax = Math.floor(p.x + dx * k), az = Math.floor(p.z + dz * k)
    if (!stateMovements.openShaft({ x: ax, y, z: az }, 0, 0)) return false
    // stepping up: the block to land on is above the feet (standing on a chest or farmland, feet at .88)
    if (next.y > y + 0.5 && !stateMovements.openShaft({ x: ax, y: Math.floor(next.y + 0.01), z: az }, 0, 0)) return false
    // a planned diagonal step brushes past its corners; the cell it ends on is what counts
    const nx = Math.floor(next.x), nz = Math.floor(next.z)
    return !(Math.abs(dx) > 0.3 && Math.abs(dz) > 0.3 && far < 1.6 && Math.abs(next.y - p.y) < 1.6 && !stateMovements.openShaft({ x: nx, y: Math.floor(next.y + 0.01), z: nz }, 0, 0))
  }

  function backOntoLedge () {`,
    `  function backOntoLedge () {`],
    `  function walksOff (p, dx, dz, next) { // patched
    const far = Math.hypot(dx, dz)
    if (bot.entity.isInWater || bot.entity.isInLava /* every way out starts over it */ || far < 0.05) return false
    const y = Math.floor(p.y + 0.01), k = Math.min(0.6, far) / far
    const ax = Math.floor(p.x + dx * k), az = Math.floor(p.z + dz * k)
    if (!stateMovements.openShaft({ x: ax, y, z: az }, 0, 0)) return false
    // stepping up: the block to land on is above the feet (standing on a chest or farmland, feet at .88)
    if (next.y > y + 0.5 && !stateMovements.openShaft({ x: ax, y: Math.floor(next.y + 0.01), z: az }, 0, 0)) return false
    // a planned diagonal step brushes past its corners; the cell it ends on is what counts
    const nx = Math.floor(next.x), nz = Math.floor(next.z)
    return !(Math.abs(dx) > 0.3 && Math.abs(dz) > 0.3 && far < 1.6 && Math.abs(next.y - p.y) < 1.6 && !stateMovements.openShaft({ x: nx, y: Math.floor(next.y + 0.01), z: nz }, 0, 0))
  }

  function backOntoLedge () {`],
  // 17. When the mob it follows moves, the old path is dropped with the keys left down. While the next search ran, or found
  //     no way, 'forward' stayed held and it walked blind: chasing a magma cube, 29 blocks into lava at full health (life
  //     #711, 'forward' in every sample of the fall). No path: let go of the keys the path pressed.
  ['index.js',
    `    if (path.length === 0) {
      return
    }

    let nextPoint = path[0]`,
    `    if (path.length === 0) {
      if (steering) { steering = false; bot.clearControlStates(); bot.emit('path_fix', 'blindKeys') } // patched
      return
    }

    let nextPoint = path[0]`],
  ['index.js',
    `    // check for futility`,
    `    if (bot.controlState.forward) steering = true // patched
    // check for futility`],
  ['index.js',
    `    bot.clearControlStates()

    // Force horizontal`,
    `    bot.clearControlStates()
    steering = false // patched

    // Force horizontal`],
  ['index.js',
    `  let stateGoal = null`,
    `  let steering = false // patched: the keys down are the path's
  let stateGoal = null`],
  // 20. Crouched at an edge the game looks 0.6 under the feet for something to stand on. This looked for any block in the
  //     column at body height, so beside a wall crouching held nothing back and it walked off.
  ['../prismarine-physics/index.js',
    `  physics.adjustPositionHeight = (pos) => {`,
    `  function overDrop (world, pos, dx, dz) { // patched
    const b = getPlayerBB(pos).offset(dx, 0, dz)
    return !getSurroundingBBs(world, b).some((s) => s.maxX > b.minX && s.minX < b.maxX && s.maxZ > b.minZ && s.minZ < b.maxZ && s.maxY > b.minY - 0.6 && s.minY < b.minY)
  }

  physics.adjustPositionHeight = (pos) => {`],
  ['../prismarine-physics/index.js',
    `for (; dx !== 0 && getSurroundingBBs(world, getPlayerBB(pos).offset(dx, 0, 0)).length === 0; oldVelX = dx) {`,
    `for (; dx !== 0 && overDrop(world, pos, dx, 0); oldVelX = dx) { // patched`],
  ['../prismarine-physics/index.js',
    `for (; dz !== 0 && getSurroundingBBs(world, getPlayerBB(pos).offset(0, 0, dz)).length === 0; oldVelZ = dz) {`,
    `for (; dz !== 0 && overDrop(world, pos, 0, dz); oldVelZ = dz) { // patched`],
  ['../prismarine-physics/index.js',
    `while (dx !== 0 && dz !== 0 && getSurroundingBBs(world, getPlayerBB(pos).offset(dx, 0, dz)).length === 0) {`,
    `while (dx !== 0 && dz !== 0 && overDrop(world, pos, dx, dz)) { // patched`],
  // 21. The game's player is 0.6f wide, half of it 0.30000001192. With 0.3 the bot stood 1.2e-8 inside every wall it touched, and
  //     this server refuses such a move: 7 to 23 set-backs in 2 s at a wall, none with the true width (28 Dec).
  ['../prismarine-physics/index.js',
    `    playerHalfWidth: 0.3,`,
    `    playerHalfWidth: 0.30000001192092896, // patched`],
  // 22. Following, after Baritone's rules (ideas, not its code). While a search ran the path was replaced every tick, a step
  //     reached was never counted, and after 3.5 s of plain running it called itself stuck and marked a good step bad: the
  //     clock now starts again with every step not aimed at in the last 15 s. Already in the cell of a later step: go on
  //     from there. In water it held 'jump' whatever the path said and bobbed over steps on the bottom it never reached:
  //     swim over them, sink when the way goes down, wade where it is shallow. bot.pathfinder.oldFollow: as it was.
  ['index.js',
    `    const p = bot.entity.position

    // Handle digging`,
    `    const p = bot.entity.position
    if (!bot.pathfinder.oldFollow && !digging && !placing) { // patched
      const k = aheadOnPath()
      if (k > 0) { path.splice(0, k); lastNodeTime = performance.now(); bot.emit('path_fix', 'ahead') }
      nextPoint = path[0]
      const h = nextPoint.hash, now = performance.now()
      if (h && h !== aimedAt) {
        aimedAt = h
        if (!(aimed.get(h) > now - 15000)) lastNodeTime = now
        if (aimed.size > 200) aimed.clear()
        aimed.set(h, now)
      }
    }

    // Handle digging`],
  ['index.js',
    `    if (Math.abs(dx) <= 0.35 && Math.abs(dz) <= 0.35 && Math.abs(dy) < 1) {
      // arrived at next point`,
    `    if (Math.abs(dx) <= 0.35 && Math.abs(dz) <= 0.35 && (Math.abs(dy) < 1 || swimsOver(p))) { // patched
      // arrived at next point`],
  ['index.js',
    `    if (performance.now() - lastNodeTime > 3500) {`,
    `    if (!bot.pathfinder.oldFollow) keysAfter(p, dx, dz, nextPoint) // patched
    const rise = nextPoint.y - p.y, drop = p.y - nextPoint.y
    const diagonal = Math.abs(dx) > 0.6 && Math.abs(dz) > 0.6
    let stepLimit = bot.entity.isInWater ? 4500 : rise > 0.4 ? (diagonal ? 4500 : 3500) : drop > 0.6 ? 1800 + Math.min(3000, drop * 350) : (diagonal ? 2500 : 1800)
    stepLimit += Math.min(2500, Math.max(0, (nextPoint.cost || 1) - 1) * 250)
    const tickAt = performance.now(), lag = tickAt - (bot.pathfinder.followedAt || tickAt)
    bot.pathfinder.followedAt = tickAt
    if (lag > 1000) lastNodeTime = Math.min(tickAt, lastNodeTime + lag) // the whole process stood still: not the step's fault
    if (performance.now() - lastNodeTime > stepLimit) {`],
  ['index.js',
    `  function monitorMovement () {`,
    `  let aimedAt = null // patched
  let refused = 0
  let searchOf = null, searchFrom = null
  const onwardDue = () => { const t = performance.now() - astarContext.startTime, d = searchFrom.distanceTo(bot.entity.position); return (t > 3000 && d > 12) || (t > 8000 && d > 4) }
  const aimed = new Map()
  function takeNew (results) { // a better guess while it still searches is no reason to turn round: finish the piece begun
    if (results.status !== 'partial') { if (placing) { placing = false; bot.setControlState('back', false); bot.setControlState('sneak', false) } return true }
    if (path.length > 2 || digging || placing) return false
    if (performance.now() - astarContext.startTime < 3000) { const i = results.path.findIndex((n) => n.toPlace.length); if (i >= 0) results.path.length = i }
    return true
  }
  const plain = (n) => n.toBreak.length === 0 && n.toPlace.length === 0
  function aheadOnPath () { // the step, up to 5 on, whose cell the feet are in already
    const p = bot.entity.position
    if (!bot.entity.onGround && !bot.entity.isInWater) return 0
    let far = 0
    for (let i = 0; i < Math.min(6, path.length); i++) {
      const n = path[i]
      if (!plain(n)) break
      if (i && Math.abs(n.x - p.x) <= 0.35 && Math.abs(n.z - p.z) <= 0.35 && Math.abs(n.y - p.y) < 0.6) far = i
    }
    return far
  }
  const wetCell = (n, dy) => !!stateMovements.getBlock({ x: Math.floor(n.x), y: Math.floor(n.y + 0.01), z: Math.floor(n.z) }, 0, dy, 0).liquid
  function swimsOver (p) { // afloat above a step on the bottom, and the way does not go down from there
    if (bot.pathfinder.oldFollow || !bot.entity.isInWater || path.length < 2) return false
    const n = path[0], after = path[1]
    return n.y <= p.y && p.y - n.y < 2.2 && plain(after) && after.y >= n.y - 0.1 && wetCell(n, 0) && (p.y - n.y < 1.2 || wetCell(n, 1))
  }
  function sinks (p) { // down where the way goes down; on the bottom where it can stand with its head out
    const n = path[0]
    if (n.y < p.y - 0.35) return !swimsOver(p)
    return n.y <= p.y + 0.1 && !wetCell(p, 1) && !!stateMovements.getBlock({ x: Math.floor(p.x), y: Math.floor(p.y + 0.01), z: Math.floor(p.z) }, 0, -1, 0).physical
  }
  function keysAfter (p, dx, dz, next) { // the keys as chosen, and what they leave out
    if (bot.entity.isInWater) { refused = 0; bot.setControlState('jump', !sinks(p)); return }
    if (bot.controlState.forward) { refused = 0; return }
    // The simulation saw no way: it stood with no key down until the clock ran out. Walk on, jump at a step close ahead.
    refused ||= performance.now()
    if (performance.now() - refused < 350) return
    steering = true
    bot.setControlState('forward', true)
    bot.setControlState('jump', bot.entity.onGround && next.y > p.y + 0.4 && Math.hypot(dx, dz) < 1.35)
  }

  function monitorMovement () {`],
  // 23. One search ran on from where the walk began, up to its limit of 12 s, while the bot was long on its way along the best
  //     piece found: then the whole walk failed. Twelve blocks on and 3 s in (4 and 8 where it
  //     builds its way): search again from here.
  ['index.js',
    `    if (astarContext && astartTimedout) {
      const results = astarContext.compute()`,
    `    if (astarContext && astartTimedout && !bot.pathfinder.oldFollow) { // patched
      if (astarContext !== searchOf) { searchOf = astarContext; searchFrom = bot.entity.position.clone() }
      if (!digging && !placing && stateGoal && (bot.entity.onGround || bot.entity.isInWater) && onwardDue()) {
        bot.emit('path_fix', 'onward')
        resetPath('onward', false)
        astartTimedout = false
      }
    }
    if (astarContext && astartTimedout) {
      const results = astarContext.compute()`],
  // 24. While it searched, every tick's best guess became the path: it ran to and fro between guesses, and set out to bridge
  //     toward one it had left, 5 blocks off, crouched against a tree until the walk failed. A piece begun is finished; no
  //     floor is laid in the first 3 s of a search; a block out of reach is given up.
  ['index.js',
    `      path = results.path
      astartTimedout = results.status === 'partial'
    }`,
    `      if (bot.pathfinder.oldFollow || takeNew(results)) path = results.path // patched
      astartTimedout = results.status === 'partial'
    }`],
  ['index.js',
    `    if (placing || nextPoint.toPlace.length > 0) {
      if (!placing) {`,
    `    if (placing || nextPoint.toPlace.length > 0) {
      if (!bot.pathfinder.oldFollow) { // patched
        if (!placing && astarContext && astartTimedout && performance.now() - astarContext.startTime < 3000) { path = []; fullStop(); return }
        if (placing && placingBlock && Math.hypot(placingBlock.x + 0.5 - p.x, placingBlock.y - p.y, placingBlock.z + 0.5 - p.z) > 5) { bot.emit('path_fix', 'placeFar'); placing = false; resetPath('place_far'); return }
      }
      if (!placing) {`],
  // 25. The route was planned from one height and the bot stood a block lower (planned in the air, slipped off): under a leaf or
  //     a roof it bounced against the block in front for 3.5 s, or against a wall two high, and then the step was banned for two
  //     minutes, with it the right answer (break the leaf, jump). Before a step up: is there room over the head from where it
  //     really stands, and is it one jump? If not, plan again from here at once (tests/shared/leaf_step.js).
  ['index.js',
    `  bot.on('chunkColumnLoad', (chunk) => {`,
    `  const lowSteps = new Map()
  function solidAt (x, y, z) { const b = bot.blockAt(new Vec3(x, y, z), false); return !!b && b.boundingBox === 'block' && !stateMovements.getBlock({ x, y, z }, 0, 0, 0).safe }
  function noRoom (p, dx, dz, n) { // patched: why this step up cannot work from here, or null
    const wet = bot.entity.isInWater
    if ((!bot.entity.onGround && !wet) || Math.hypot(dx, dz) > 1.6) return null
    const x = Math.floor(p.x), z = Math.floor(p.z), feet = stateMovements.getBlock({ x, y: Math.floor(p.y + 0.01), z }, 0, 0, 0)
    if (feet.climbable) return null
    if (n.y - p.y < 0.6) { // level or down: the floor that was to be dug is there still, or a block at the height of the head
      const cx = Math.floor(n.x), cz = Math.floor(n.z)
      if (n.y - p.y < -0.6) return !wet && cx === x && cz === z && Math.abs(dx) < 0.35 && Math.abs(dz) < 0.35 && solidAt(x, Math.ceil(p.y - 0.01) - 1, z) ? 'floor' : null
      return (cx !== x || cz !== z) && Math.abs(n.y - p.y) < 0.3 && Math.abs(n.y - Math.round(n.y)) < 0.13 && solidAt(cx, Math.round(n.y) + 1, cz) ? 'face' : null
    }
    if (!wet && n.y - p.y > 1.26) return 'high'
    const top = Math.floor(n.y + 1.79)
    for (let y = Math.floor(p.y + 1.81); y <= top; y++) if (solidAt(x, y, z)) return 'head'
    const nx = Math.floor(n.x), nz = Math.floor(n.z)
    for (let y = Math.floor(n.y + 1); y <= top; y++) if (solidAt(nx, y, nz)) return 'front'
    return null
  }
  function planFromHere (p, n, why) { // patched
    const now = performance.now(), key = Math.floor(p.x) + ',' + Math.floor(p.y + 0.01) + ',' + Math.floor(p.z) + '>' + n.hash
    if (lowSteps.size > 200) lowSteps.clear()
    const seen = lowSteps.get(key), k = seen && now - seen.at < 10000 ? seen.k + 1 : 1
    lowSteps.set(key, { k, at: now })
    if (k > 2 && n.hash) (stateMovements.badSteps ||= new Map()).set(Math.floor(p.x) + ',' + (bot.entity.onGround ? Math.ceil(p.y - 0.001) : Math.floor(p.y)) + ',' + Math.floor(p.z) + '>' + n.hash, Date.now() + 20000)
    bot.emit('path_fix', 'noRoom' + why[0].toUpperCase() + why.slice(1))
    resetPath('no_room')
  }

  bot.on('chunkColumnLoad', (chunk) => {`],
  ['index.js',
    `    let dx = nextPoint.x - p.x
    const dy = nextPoint.y - p.y
    let dz = nextPoint.z - p.z`,
    `    let dx = nextPoint.x - p.x
    const dy = nextPoint.y - p.y
    let dz = nextPoint.z - p.z
    if (!bot.pathfinder.oldFollow) { const why = noRoom(p, dx, dz, nextPoint); if (why) { planFromHere(p, nextPoint, why); return } } // patched`],
  // 26. The steps ahead for the air reflex: it hauled the bot back up a waterfall 0.4 s before the way out at its foot.
  ['index.js',
    `  bot.pathfinder.isMining = () => digging`,
    `  let kept = [], keptAt = 0 // patched
  bot.pathfinder.route = () => path.length || !stateGoal || performance.now() - keptAt > 800 ? path : kept // between two plans: the last one
  bot.pathfinder.isMining = () => digging`],
  // 27. In a water column one cell wide there was no move at all, neither up nor down: 'No path' after one cell, and the bot was
  //     left to fallbacks (waterfalls on the farm hill). Straight up and down through water, at most 12 cells with the head under.
  ['lib/movements.js',
    `  getMoveUp (node, neighbors) {`,
    `  getMoveSwim (node, neighbors) { // patched
    const water = this.waterId ||= this.bot.registry.blocksByName.water.id
    if (this.getBlock(node, 0, 0, 0).type !== water) return
    const under = node.under || 0, above = this.getBlock(node, 0, 1, 0), below = this.getBlock(node, 0, -1, 0)
    if (above.type === water) {
      const over = this.getBlock(node, 0, 2, 0)
      if (over.safe || over.type === water) { const m = new Move(node.x, node.y + 1, node.z, node.remainingBlocks, 1.5 + this.liquidCost, [], []); m.under = over.type === water ? under + 1 : 0; if (m.under <= 12) neighbors.push(m) }
    }
    if (below.type === water && under < 12) {
      const m = new Move(node.x, node.y - 1, node.z, node.remainingBlocks, 2 + this.liquidCost + (under > 5 ? under - 5 : 0), [], []); m.under = under + 1
      neighbors.push(m)
    } else if (below.safe && !below.liquid) { // the water ends in the air: out at its foot
      const land = this.getLandingBlock(node, { x: 0, z: 0 })
      if (land) neighbors.push(new Move(land.position.x, land.position.y, land.position.z, node.remainingBlocks, 2 + this.liquidCost, [], []))
    }
  }

  getMoveUp (node, neighbors) {`],
  ['lib/movements.js',
    `    this.getMoveDown(node, neighbors)`,
    `    this.getMoveSwim(node, neighbors) // patched
    this.getMoveDown(node, neighbors)`],
  // 28. The follower presses jump in water and lets go again in the same tick when it wants to sink, but one press queues a jump
  //     (bot.jumpQueued): it swam up while diving and bobbed at the top until the step failed (350 times a day). Called after
  //     each round of the follower (body.js). It also keeps the last route for the air reflex.
  ['index.js',
    `  bot.on('physicsTick', monitorMovement)`,
    `  bot.on('physicsTick', monitorMovement)
  bot.pathfinder.afterKeys = () => { // patched
    if (path.length) { kept = path; keptAt = performance.now() }
    if (bot.jumpQueued && !bot.controlState.jump) bot.jumpQueued = false
  }`],
  // 29. Out of deep water onto the bank: the height was measured from the ground below the water, so every pool two deep was
  //     'too high to jump' and the bot had no path out of it. A swimmer starts from the cell it floats in.
  ['lib/movements.js',
    `    if (blockC.height - block0.height > 1.2) return // Too high to jump`,
    `    if (blockC.height - (this.getBlock(node, 0, 0, 0).liquid ? Math.max(block0.height, node.y) : block0.height) > 1.2) return // Too high to jump; patched for swimmers`],
];
const done = [];
for (const [file, from, to] of edits) {
  const f = path.join(dir, file);
  let s;
  try { s = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
  const eol = s.includes('\r\n') ? '\r\n' : '\n';
  const b = to.replace(/\n/g, eol);
  if (s.includes(b)) continue;
  const a = [].concat(from).map((x) => x.replace(/\n/g, eol)).find((x) => s.includes(x)); // any known earlier text
  if (!a) { done.push(`${file}: pattern not found (pathfinder changed?)`); continue; }
  const out = s.replace(a, () => b);
  try { new vm.Script(`(function(){${out}\n})`); } catch (e) { done.push(`${file}: NOT patched, it would no longer parse: ${e.message}`); continue; } // a broken file here stops every bot
  fs.writeFileSync(f, out);
  done.push(`${file}: patched`);
}
module.exports = done;
if (require.main === module) console.log(done.join('\n') || 'already patched');

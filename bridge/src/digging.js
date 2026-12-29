'use strict'
// How long a block takes to break. tools.json was read from a real server (26.3): for every block its
// hardness, whether it needs the right tool, and how fast each tool is.
const { ways, blocks } = require('./tools.json')

const level = (list, name) => list.find(e => e.name === name)?.lvl ?? 0

// tool: the name of what is held. effects: levels, starting at 1. Returns ms, or Infinity.
function breakTime (block, tool, { creative, enchantments = [], haste = 0, fatigue = 0, wet = false, aqua = 0, ground = true } = {}) {
  if (creative) return 0
  const known = blocks[block.name]
  const hardness = known ? known[0] : block.hardness ?? 0
  if (hardness < 0) return Infinity
  const [fast, right] = (known && ways[known[2]][tool]) || [1, 0]
  let speed = fast
  if (speed > 1) {
    const efficiency = level(enchantments, 'efficiency')
    if (efficiency > 0) speed += efficiency * efficiency + 1
  }
  speed *= 1 + 0.2 * haste
  if (fatigue > 0) speed *= [0.3, 0.09, 0.0027, 0.00081][Math.min(fatigue, 4) - 1]
  if (wet && !aqua) speed /= 5
  if (!ground) speed /= 5
  if (hardness === 0) return 0
  const step = speed / hardness / (!known || !known[1] || right ? 30 : 100)
  return step >= 1 ? 0 : Math.ceil(1 / step - 1e-6) * 50
}

module.exports = { breakTime, level }

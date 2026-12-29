// Idempotent patches for chunk parsing, shared COW columns, unread packet skipping,
// decompression caching, and per-role viewDistance in node_modules (excluding mineflayer-pathfinder).
const fs = require('fs'), path = require('path'), vm = require('vm');
const NM = path.join(__dirname, '../node_modules');

const edits = [
  // 1. BitArrayNoSpan: read uint32 pairs directly from SmartBuffer._buff instead of 25k method calls per chunk
  ['prismarine-chunk/src/pc/common/BitArrayNoSpan.js',
    `  readBuffer (smartBuffer, size = this.data.length) {
    // Validate size to prevent Infinity or invalid values
    if (!Number.isFinite(size) || size < 0 || size > 1000000) {
      console.warn(\`Invalid size in BitArray.readBuffer: \${size}, using default size\`)
      size = this.data.length
    }

    if (size !== this.data.length) {
      this.data = new Uint32Array(size)
      // Read the actual data instead of just skipping
      for (let i = 0; i < size; i += 2) {
        this.data[i + 1] = smartBuffer.readUInt32BE()
        this.data[i] = smartBuffer.readUInt32BE()
      }
      return
    }

    for (let i = 0; i < this.data.length; i += 2) {
      this.data[i + 1] = smartBuffer.readUInt32BE()
      this.data[i] = smartBuffer.readUInt32BE()
    }
    return this
  }`,
    `  readBuffer (smartBuffer, size = this.data.length) { // patched: fast bulk buffer read
    if (!Number.isFinite(size) || size < 0 || size > 1000000) {
      console.warn(\`Invalid size in BitArray.readBuffer: \${size}, using default size\`)
      size = this.data.length
    }
    if (size !== this.data.length) this.data = new Uint32Array(size)
    const buf = smartBuffer._buff, off = smartBuffer._readOffset
    if (buf && off !== undefined && off + size * 4 <= buf.length) {
      const dst = this.data
      for (let i = 0, p = off; i < size; i += 2, p += 8) {
        dst[i + 1] = buf.readUInt32BE(p)
        dst[i] = buf.readUInt32BE(p + 4)
      }
      smartBuffer._readOffset = off + size * 4
      return this
    }
    for (let i = 0; i < size; i += 2) {
      this.data[i + 1] = smartBuffer.readUInt32BE()
      this.data[i] = smartBuffer.readUInt32BE()
    }
    return this
  }`],

  // 2. ChunkColumn: skip throwaway section allocations when options.empty is set,
  //    skip unused skyLight allocation/parsing unless globalThis.__keepSkyLight is true,
  //    read blockLight directly without Buffer.from + SmartBuffer, and support COW forkShared().
  ['prismarine-chunk/src/pc/1.18/ChunkColumn.js',
    `      this.sections = options?.sections ?? Array.from(
        { length: this.numSections }, _ => new ChunkSection({ noSizePrefix, hasFluidCount, maxBitsPerBlock: this.maxBitsPerBlock })
      )
      this.biomes = options?.biomes ?? Array.from(
        { length: this.numSections }, _ => new BiomeSection({ noSizePrefix })
      )`,
    `      this.sections = options?.sections ?? (options?.empty ? Array(this.numSections) : Array.from( // patched: skip throwaway sections
        { length: this.numSections }, _ => new ChunkSection({ noSizePrefix, hasFluidCount, maxBitsPerBlock: this.maxBitsPerBlock })
      ))
      this.biomes = options?.biomes ?? (options?.empty ? Array(this.numSections) : Array.from(
        { length: this.numSections }, _ => new BiomeSection({ noSizePrefix })
      ))`],

  ['prismarine-chunk/src/pc/1.18/ChunkColumn.js',
    `      this.blockEntities = options?.blockEntities ?? {}
    }`,
    `      this.blockEntities = options?.blockEntities ?? {}
      if (options?.cow) {
        this._cow = true
        this._ownSec = options.ownSec || new Uint8Array(this.numSections)
        this._ownBio = options.ownBio || new Uint8Array(this.numSections)
        this._ownBL = options.ownBL || new Uint8Array(this.numSections + 2)
        this._ownSL = options.ownSL || new Uint8Array(this.numSections + 2)
        this._ownMasks = false
        this._ownBE = false
      }
    }

    forkShared () {
      const col = new ChunkColumn({
        minY: this.minY,
        worldHeight: this.worldHeight,
        sections: this.sections.slice(),
        biomes: this.biomes.slice(),
        skyLightMask: this.skyLightMask,
        emptySkyLightMask: this.emptySkyLightMask,
        skyLightSections: this.skyLightSections.slice(),
        blockLightMask: this.blockLightMask,
        emptyBlockLightMask: this.emptyBlockLightMask,
        blockLightSections: this.blockLightSections.slice(),
        blockEntities: this.blockEntities,
        cow: true
      })
      return col
    }

    _cloneBitArray (ba) {
      return new BitArray({ bitsPerValue: ba.bitsPerValue, capacity: ba.capacity, data: ba.data.slice().buffer })
    }

    _cloneContainer (c) {
      if (c.value !== undefined) {
        return new c.constructor({ noSizePrefix: c.noSizePrefix, value: c.value, bitsPerValue: c.bitsPerValue, capacity: c.capacity, maxBits: c.maxBits, maxBitsPerBlock: c.maxBitsPerBlock })
      }
      if (c.palette) {
        return new c.constructor({ noSizePrefix: c.noSizePrefix, palette: c.palette.slice(), maxBits: c.maxBits, maxBitsPerBlock: c.maxBitsPerBlock, data: this._cloneBitArray(c.data) })
      }
      return new c.constructor({ noSizePrefix: c.noSizePrefix, data: this._cloneBitArray(c.data) })
    }

    _ensureOwnMasks () {
      if (!this._cow || this._ownMasks) return
      this.skyLightMask = this._cloneBitArray(this.skyLightMask)
      this.emptySkyLightMask = this._cloneBitArray(this.emptySkyLightMask)
      this.blockLightMask = this._cloneBitArray(this.blockLightMask)
      this.emptyBlockLightMask = this._cloneBitArray(this.emptyBlockLightMask)
      this._ownMasks = true
    }

    _ensureOwnSection (idx) {
      if (!this._cow || this._ownSec[idx]) return
      const s = this.sections[idx]
      if (s) this.sections[idx] = new ChunkSection({ noSizePrefix: s.noSizePrefix, hasFluidCount: s.hasFluidCount, data: this._cloneContainer(s.data), solidBlockCount: s.solidBlockCount, fluidCount: s.fluidCount })
      this._ownSec[idx] = 1
    }

    _ensureOwnBiome (idx) {
      if (!this._cow || this._ownBio[idx]) return
      const b = this.biomes[idx]
      if (b) this.biomes[idx] = new BiomeSection({ noSizePrefix: b.noSizePrefix, data: this._cloneContainer(b.data) })
      this._ownBio[idx] = 1
    }

    _ensureOwnBE () {
      if (!this._cow || this._ownBE) return
      this.blockEntities = { ...this.blockEntities }
      this._ownBE = true
    }`],

  ['prismarine-chunk/src/pc/1.18/ChunkColumn.js',
    `    setBlockStateId (pos, stateId) {
      const section = this.sections[(pos.y - this.minY) >> 4]
      if (section) { section.set(toSectionPos(pos, this.minY), stateId) }
    }`,
    `    setBlockStateId (pos, stateId) {
      const idx = (pos.y - this.minY) >> 4
      this._ensureOwnSection(idx)
      const section = this.sections[idx]
      if (section) { section.set(toSectionPos(pos, this.minY), stateId) }
    }`],

  ['prismarine-chunk/src/pc/1.18/ChunkColumn.js',
    `    setBlockLight (pos, light) {
      const sectionIndex = getLightSectionIndex(pos, this.minY)
      let section = this.blockLightSections[sectionIndex]`,
    `    setBlockLight (pos, light) {
      const sectionIndex = getLightSectionIndex(pos, this.minY)
      if (this._cow && !this._ownBL[sectionIndex] && this.blockLightSections[sectionIndex]) {
        this._ensureOwnMasks()
        this.blockLightSections[sectionIndex] = this._cloneBitArray(this.blockLightSections[sectionIndex])
        this._ownBL[sectionIndex] = 1
      }
      let section = this.blockLightSections[sectionIndex]`],

  ['prismarine-chunk/src/pc/1.18/ChunkColumn.js',
    `    setSkyLight (pos, light) {
      const sectionIndex = getLightSectionIndex(pos, this.minY)
      let section = this.skyLightSections[sectionIndex]`,
    `    setSkyLight (pos, light) {
      const sectionIndex = getLightSectionIndex(pos, this.minY)
      if (this._cow && !this._ownSL[sectionIndex] && this.skyLightSections[sectionIndex]) {
        this._ensureOwnMasks()
        this.skyLightSections[sectionIndex] = this._cloneBitArray(this.skyLightSections[sectionIndex])
        this._ownSL[sectionIndex] = 1
      }
      let section = this.skyLightSections[sectionIndex]`],

  ['prismarine-chunk/src/pc/1.18/ChunkColumn.js',
    `    setBiome (pos, biomeId) {
      const biome = this.biomes[(pos.y - this.minY) >> 4]
      if (biome) { biome.set(toBiomePos(pos, this.minY), biomeId) }
    }`,
    `    setBiome (pos, biomeId) {
      const idx = (pos.y - this.minY) >> 4
      this._ensureOwnBiome(idx)
      const biome = this.biomes[idx]
      if (biome) { biome.set(toBiomePos(pos, this.minY), biomeId) }
    }
    setBlockEntity (pos, tag) { this._ensureOwnBE(); return super.setBlockEntity(pos, tag) }
    removeBlockEntity (pos) { this._ensureOwnBE(); return super.removeBlockEntity(pos) }`],

  ['prismarine-chunk/src/pc/1.18/ChunkColumn.js',
    `    loadParsedLight (skyLight, blockLight, skyLightMask, blockLightMask, emptySkyLightMask, emptyBlockLightMask) {
      function readSection (sections, data, lightMask, pLightMask, emptyMask, pEmptyMask) {
        let currentSectionIndex = 0
        const incomingLightMask = BitArray.fromLongArray(pLightMask, 1)
        const incomingEmptyMask = BitArray.fromLongArray(pEmptyMask, 1)

        for (let y = 0; y < sections.length; y++) {
          const isEmpty = incomingEmptyMask.get(y)
          if (!incomingLightMask.get(y) && !isEmpty) { continue }

          emptyMask.set(y, isEmpty)
          lightMask.set(y, 1 - isEmpty)

          const bitArray = new BitArray({
            bitsPerValue: 4,
            capacity: 4096
          })
          sections[y] = bitArray

          if (!isEmpty) {
            const sectionReader = Buffer.from(data[currentSectionIndex++])
            bitArray.readBuffer(SmartBuffer.fromBuffer(sectionReader))
          }
        }
      }

      readSection(this.skyLightSections, skyLight, this.skyLightMask, skyLightMask, this.emptySkyLightMask, emptySkyLightMask)
      readSection(this.blockLightSections, blockLight, this.blockLightMask, blockLightMask, this.emptyBlockLightMask, emptyBlockLightMask)
    }`,
    `    loadParsedLight (skyLight, blockLight, skyLightMask, blockLightMask, emptySkyLightMask, emptyBlockLightMask) { // patched: skip unused skyLight & fast direct light decode
      this._ensureOwnMasks()
      const readSection = (sections, ownArr, data, lightMask, pLightMask, emptyMask, pEmptyMask) => {
        let currentSectionIndex = 0
        const incomingLightMask = BitArray.fromLongArray(pLightMask, 1)
        const incomingEmptyMask = BitArray.fromLongArray(pEmptyMask, 1)
        for (let y = 0; y < sections.length; y++) {
          const isEmpty = incomingEmptyMask.get(y)
          if (!incomingLightMask.get(y) && !isEmpty) { continue }
          emptyMask.set(y, isEmpty)
          lightMask.set(y, 1 - isEmpty)
          const bitArray = new BitArray({ bitsPerValue: 4, capacity: 4096 })
          sections[y] = bitArray
          if (ownArr) ownArr[y] = 1
          if (!isEmpty) {
            const raw = data[currentSectionIndex++]
            if (raw && raw.length === 2048) {
              const u = bitArray.data
              if (Buffer.isBuffer(raw)) {
                for (let i = 0, p = 0; i < 512; i += 2, p += 8) {
                  u[i + 1] = raw.readUInt32BE(p)
                  u[i] = raw.readUInt32BE(p + 4)
                }
              } else {
                for (let i = 0, p = 0; i < 512; i += 2, p += 8) {
                  u[i + 1] = ((raw[p] << 24) | (raw[p + 1] << 16) | (raw[p + 2] << 8) | raw[p + 3]) >>> 0
                  u[i] = ((raw[p + 4] << 24) | (raw[p + 5] << 16) | (raw[p + 6] << 8) | raw[p + 7]) >>> 0
                }
              }
            } else {
              bitArray.readBuffer(SmartBuffer.fromBuffer(Buffer.from(raw)))
            }
          }
        }
      }
      if (globalThis.__keepSkyLight && skyLight) {
        readSection(this.skyLightSections, this._ownSL, skyLight, this.skyLightMask, skyLightMask, this.emptySkyLightMask, emptySkyLightMask)
      }
      if (blockLight) {
        readSection(this.blockLightSections, this._ownBL, blockLight, this.blockLightMask, blockLightMask, this.emptyBlockLightMask, emptyBlockLightMask)
      }
    }`],

  // 3. minecraft-protocol serializer: read skyLight/blockLight byte arrays in packet_map_chunk & packet_update_light as zero-copy ByteArray instead of 40k u8 push loop
  ['minecraft-protocol/src/transforms/serializer.js',
    `  const mergedProtocol = merge(mcData.protocol, customPackets?.[mcData.version.majorVersion] ?? {})`,
    `  const mergedProtocol = merge(mcData.protocol, customPackets?.[mcData.version.majorVersion] ?? {})
  if (state === 'play' && direction === 'toClient' && mergedProtocol.play?.toClient?.types) { // patched: ByteArray light sections
    const T = mergedProtocol.play.toClient.types
    const patchLight = (def) => {
      if (!Array.isArray(def) || def[0] !== 'container' || !Array.isArray(def[1])) return
      for (const f of def[1]) {
        if ((f.name === 'skyLight' || f.name === 'blockLight') && Array.isArray(f.type) && f.type[0] === 'array' && Array.isArray(f.type[1]?.type) && f.type[1].type[0] === 'array') {
          f.type = ['array', { countType: f.type[1].countType || 'varint', type: 'ByteArray' }]
        }
      }
    }
    patchLight(T.packet_map_chunk)
    patchLight(T.packet_update_light)
  }`],

  // 4. minecraft-protocol compression: short-lived shared LRU cache for large compressed packets (>= 1024 B)
  ['minecraft-protocol/src/transforms/compression.js',
    `class Decompressor extends Transform {`,
    `const __decompCache = new Map() // patched: shared inflate cache across bots in one process
function __hashBuf (b) {
  let h = (2166136261 ^ b.length) >>> 0
  const n = b.length, step = n > 64 ? (n >> 4) : 1
  for (let i = 0; i < n; i += step) h = Math.imul(h ^ b[i], 16777619) >>> 0
  return h
}
class Decompressor extends Transform {`],

  ['minecraft-protocol/src/transforms/compression.js',
    `      try {
        const newBuf = zlib.unzipSync(chunk.slice(size), { finishFlush: 2 })
        if (newBuf.length !== value && !this.hideErrors) {
          console.error('uncompressed length should be ' + value + ' but is ' + newBuf.length)
        }
        this.push(newBuf)
        return cb()
      }`,
    `      try {
        if (chunk.length >= 1024) {
          const key = chunk.length + ':' + __hashBuf(chunk)
          const hit = __decompCache.get(key)
          const now = Date.now()
          if (hit && now - hit.at < 30000 && hit.compressed.equals(chunk)) {
            hit.at = now
            this.push(hit.decompressed)
            return cb()
          }
          const newBuf = zlib.unzipSync(chunk.slice(size), { finishFlush: 2 })
          if (newBuf.length !== value && !this.hideErrors) {
            console.error('uncompressed length should be ' + value + ' but is ' + newBuf.length)
          }
          if (__decompCache.size >= 320) {
            for (const [k, v] of __decompCache) {
              if (now - v.at >= 30000 || __decompCache.size >= 320) __decompCache.delete(k)
              if (__decompCache.size < 256) break
            }
          }
          __decompCache.set(key, { compressed: Buffer.from(chunk), decompressed: newBuf, at: now })
          this.push(newBuf)
          return cb()
        }
        const newBuf = zlib.unzipSync(chunk.slice(size), { finishFlush: 2 })
        if (newBuf.length !== value && !this.hideErrors) {
          console.error('uncompressed length should be ' + value + ' but is ' + newBuf.length)
        }
        this.push(newBuf)
        return cb()
      }`],

  // 5. minecraft-protocol Client: drop unread play packets before protodef parsing
  ['minecraft-protocol/src/client.js',
    `const debugSkip = process.env.DEBUG_SKIP?.split(',') ?? []`,
    `const debugSkip = process.env.DEBUG_SKIP?.split(',') ?? []
const __unreadPlay = new Set(['world_particles', 'sound_effect', 'named_sound_effect', 'entity_sound_effect', 'stop_sound', 'boss_bar', 'bossbar', 'boss_bar_update', 'scoreboard_objective', 'scoreboard_score', 'scoreboard_display_objective', 'teams', 'scoreboard_team', 'set_title_text', 'set_title_subtitle', 'set_title_time', 'clear_titles', 'action_bar', 'block_break_animation', 'world_event', 'advancements', 'select_advancement_tab', 'declare_recipes', 'recipe_book_add', 'recipe_book_remove', 'recipe_book_settings', 'declare_commands', 'statistics', 'chunk_biomes', 'tracked_waypoint', 'server_data', 'server_links', 'custom_report_details', 'hurt_animation'])
const __skipPlayIdsCache = {}
function __getSkipIds (version) {
  if (__skipPlayIdsCache[version]) return __skipPlayIdsCache[version]
  const ids = new Set()
  try {
    const map = require('minecraft-data')(version).protocol.play.toClient.types.packet[1][0].type[1].mappings
    for (const [id, name] of Object.entries(map)) {
      if (__unreadPlay.has(name)) ids.add(parseInt(id, 16))
    }
  } catch (_) {}
  return (__skipPlayIdsCache[version] = ids)
}`],

  ['minecraft-protocol/src/client.js',
    `    this.splitter.recognizeLegacyPing = state === states.HANDSHAKING`,
    `    this.splitter.recognizeLegacyPing = state === states.HANDSHAKING
    if (!this.isServer && state === states.PLAY && this.deserializer && !this.deserializer.__protoSkips && !globalThis.__disableProtoSkip) { // patched: drop unread play packets
      const ids = __getSkipIds(this.version)
      if (ids.size) {
        const d = this.deserializer
        d.__protoSkips = true
        const read = d._transform.bind(d)
        d._transform = (chunk, enc, cb) => {
          const b0 = chunk[0]
          const id = b0 < 128 ? b0 : (b0 & 127) | ((chunk[1] & 127) << 7)
          if (ids.has(id)) return cb()
          return read(chunk, enc, cb)
        }
      }
    }`],

  // 6. mineflayer blocks.js: shared COW chunk cache across bots + tick-spread far chunk loading
  ['mineflayer/lib/plugins/blocks.js',
    `const { OctahedronIterator } = require('prismarine-world').iterators`,
    `const { OctahedronIterator } = require('prismarine-world').iterators
const __sharedChunks = new Map() // patched: shared COW parsed chunks across in-process bots
function __chunkHash (buf, bl) {
  let h = (2166136261 ^ buf.length) >>> 0
  const n = buf.length, step = n > 128 ? (n >> 5) : 1
  for (let i = 0; i < n; i += step) h = Math.imul(h ^ buf[i], 16777619) >>> 0
  if (bl) {
    for (let i = 0; i < bl.length; i++) {
      const s = bl[i]
      if (s && s.length) h = Math.imul(h ^ s.length ^ s[0] ^ s[s.length >> 1], 16777619) >>> 0
    }
  }
  return h
}
function __arrEq (a, b) {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
function __lightEq (a, b) {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if (!x || !y || x.length !== y.length) return false
    if (Buffer.isBuffer(x) && Buffer.isBuffer(y)) { if (!x.equals(y)) return false }
    else { for (let j = 0; j < x.length; j++) if (x[j] !== y[j]) return false }
  }
  return true
}
function __dataEq (a, b) {
  if (a === b) return true
  if (!a || !b || a.length === undefined || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if ((x && typeof x === 'object') || (y && typeof y === 'object')) { if (!__dataEq(x, y)) return false }
    else if (x !== y) return false
  }
  return true
}
function __dataEq (a, b) {
  if (a === b) return true
  if (!a || !b || a.length === undefined || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if ((x && typeof x === 'object') || (y && typeof y === 'object')) { if (!__dataEq(x, y)) return false }
    else if (x !== y) return false
  }
  return true
}`],

  ['mineflayer/lib/plugins/blocks.js',
    `function __lightEq (a, b) {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if (!x || !y || x.length !== y.length) return false
    if (Buffer.isBuffer(x) && Buffer.isBuffer(y)) { if (!x.equals(y)) return false }
    else { for (let j = 0; j < x.length; j++) if (x[j] !== y[j]) return false }
  }
  return true
}`,
    `function __lightEq (a, b) {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if (!x || !y || x.length !== y.length) return false
    if (Buffer.isBuffer(x) && Buffer.isBuffer(y)) { if (!x.equals(y)) return false }
    else { for (let j = 0; j < x.length; j++) if (x[j] !== y[j]) return false }
  }
  return true
}
function __dataEq (a, b) {
  if (a === b) return true
  if (!a || !b || a.length === undefined || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if ((x && typeof x === 'object') || (y && typeof y === 'object')) { if (!__dataEq(x, y)) return false }
    else if (x !== y) return false
  }
  return true
}`],

  ['mineflayer/lib/plugins/blocks.js',
    `  function delColumn (chunkX, chunkZ) {
    bot.world.unloadColumn(chunkX, chunkZ)
  }

  function addColumn (args) {
    if (!args.bitMap && args.groundUp) {
      // stop storing the chunk column
      delColumn(args.x, args.z)
      return
    }
    let column = bot.world.getColumn(args.x, args.z)
    if (!column) {
      // Allocates new chunk object while taking world's custom min/max height into account
      column = new Chunk({ minY: bot.game.minY, worldHeight: bot.game.height })
    }

    try {
      column.load(args.data, args.bitMap, args.skyLightSent, args.groundUp)
      if (args.biomes !== undefined) {
        column.loadBiomes(args.biomes)
      }
      if (args.skyLight !== undefined) {
        column.loadParsedLight(args.skyLight, args.blockLight, args.skyLightMask, args.blockLightMask, args.emptySkyLightMask, args.emptyBlockLightMask)
      }
      bot.world.setColumn(args.x, args.z, column)
    } catch (e) {
      bot.emit('error', e)
    }
  }`,
    `  const pendingChunks = new Map()
  let drainTimer = null
  const flushPendingChunk = (cx, cz) => {
    const key = cx + ',' + cz
    const pkt = pendingChunks.get(key)
    if (!pkt) return
    pendingChunks.delete(key)
    loadMapChunkNow(pkt)
  }
  const scheduleDrain = () => {
    if (drainTimer || !pendingChunks.size) return
    drainTimer = setTimeout(() => {
      drainTimer = null
      const t0 = performance.now()
      let n = 0
      for (const [k, pkt] of pendingChunks) {
        pendingChunks.delete(k)
        loadMapChunkNow(pkt)
        n++
        if (n >= 2 && performance.now() - t0 >= 6) break
      }
      if (pendingChunks.size) scheduleDrain()
    }, 0)
    drainTimer.unref?.()
  }

  function delColumn (chunkX, chunkZ) {
    pendingChunks.delete(chunkX + ',' + chunkZ)
    bot.world.unloadColumn(chunkX, chunkZ)
  }

  function addColumn (args) {
    if (!args.bitMap && args.groundUp) {
      delColumn(args.x, args.z)
      return
    }
    const existing = bot.world.getColumn(args.x, args.z)
    const canShare = !existing && args.groundUp !== false && Buffer.isBuffer(args.data) && typeof Chunk.prototype?.forkShared === 'function'
    if (canShare) {
      const key = bot.game.minY + ':' + bot.game.height + ':' + args.data.length + ':' + __chunkHash(args.data, args.blockLight)
      const hit = __sharedChunks.get(key)
      if (hit && hit.data.equals(args.data) && __arrEq(hit.blMask, args.blockLightMask) && __arrEq(hit.eblMask, args.emptyBlockLightMask) && __lightEq(hit.bl, args.blockLight)) {
        __sharedChunks.delete(key)
        __sharedChunks.set(key, hit)
        bot.world.setColumn(args.x, args.z, hit.tpl.forkShared())
        return
      }
      try {
        const tpl = new Chunk({ minY: bot.game.minY, worldHeight: bot.game.height, empty: true })
        tpl.load(args.data, args.bitMap, args.skyLightSent, args.groundUp)
        if (args.biomes !== undefined) tpl.loadBiomes(args.biomes)
        if (args.skyLight !== undefined) tpl.loadParsedLight(args.skyLight, args.blockLight, args.skyLightMask, args.blockLightMask, args.emptySkyLightMask, args.emptyBlockLightMask)
        if (__sharedChunks.size >= 400) __sharedChunks.delete(__sharedChunks.keys().next().value)
        __sharedChunks.set(key, {
          tpl,
          data: args.data,
          blMask: args.blockLightMask,
          eblMask: args.emptyBlockLightMask,
          bl: args.blockLight
        })
        bot.world.setColumn(args.x, args.z, tpl.forkShared())
      } catch (e) {
        bot.emit('error', e)
      }
      return
    }
    let column = existing
    if (!column) {
      column = new Chunk({ minY: bot.game.minY, worldHeight: bot.game.height, empty: true })
    }
    try {
      column.load(args.data, args.bitMap, args.skyLightSent, args.groundUp)
      if (args.biomes !== undefined) column.loadBiomes(args.biomes)
      if (args.skyLight !== undefined) column.loadParsedLight(args.skyLight, args.blockLight, args.skyLightMask, args.blockLightMask, args.emptySkyLightMask, args.emptyBlockLightMask)
      bot.world.setColumn(args.x, args.z, column)
    } catch (e) {
      bot.emit('error', e)
    }
  }`],

  ['mineflayer/lib/plugins/blocks.js',
    `      if (hit && hit.data.equals(args.data) && __arrEq(hit.blMask, args.blockLightMask) && __arrEq(hit.eblMask, args.emptyBlockLightMask) && __lightEq(hit.bl, args.blockLight)) {
        __sharedChunks.delete(key)
        __sharedChunks.set(key, hit)
        bot.world.setColumn(args.x, args.z, hit.tpl.forkShared())
        return
      }`,
    `      if (hit && hit.data.equals(args.data) && __dataEq(hit.biomes, args.biomes) && __arrEq(hit.blMask, args.blockLightMask) && __arrEq(hit.eblMask, args.emptyBlockLightMask) && __arrEq(hit.slMask, args.skyLightMask) && __arrEq(hit.eslMask, args.emptySkyLightMask) && __lightEq(hit.bl, args.blockLight) && __lightEq(hit.sl, args.skyLight)) {
        __sharedChunks.delete(key)
        __sharedChunks.set(key, hit)
        bot.world.setColumn(args.x, args.z, hit.tpl.forkShared())
        return
      }`],

  ['mineflayer/lib/plugins/blocks.js',
    `          data: args.data,
          blMask: args.blockLightMask,
          eblMask: args.emptyBlockLightMask,
          bl: args.blockLight
        })`,
    `          data: args.data,
          biomes: args.biomes,
          blMask: args.blockLightMask,
          eblMask: args.emptyBlockLightMask,
          slMask: args.skyLightMask,
          eslMask: args.emptySkyLightMask,
          bl: args.blockLight,
          sl: args.skyLight
        })`],

  ['mineflayer/lib/plugins/blocks.js',
    `  bot._client.on('update_light', (packet) => {
    let column = bot.world.getColumn(packet.chunkX, packet.chunkZ)`,
    `  bot._client.on('update_light', (packet) => {
    if (pendingChunks.size) flushPendingChunk(packet.chunkX, packet.chunkZ)
    let column = bot.world.getColumn(packet.chunkX, packet.chunkZ)`],

  ['mineflayer/lib/plugins/blocks.js',
    `  bot._client.on('map_chunk', (packet) => {
    addColumn({
      x: packet.x,
      z: packet.z,
      bitMap: packet.bitMap,
      heightmaps: packet.heightmaps,
      biomes: packet.biomes,
      skyLightSent: bot.game.dimension === 'overworld',
      groundUp: packet.groundUp,
      data: packet.chunkData,
      trustEdges: packet.trustEdges,
      skyLightMask: packet.skyLightMask,
      blockLightMask: packet.blockLightMask,
      emptySkyLightMask: packet.emptySkyLightMask,
      emptyBlockLightMask: packet.emptyBlockLightMask,
      skyLight: packet.skyLight,
      blockLight: packet.blockLight
    })

    if (typeof packet.blockEntities !== 'undefined') {
      const column = bot.world.getColumn(packet.x, packet.z)
      if (!column) {
        if (!hideErrors) console.warn('Ignoring block entities as chunk failed to load at', packet.x, packet.z)
        return
      }
      for (const blockEntity of packet.blockEntities) {
        if (blockEntity.x !== undefined) { // 1.17+
          column.setBlockEntity(blockEntity, blockEntity.nbtData)
        } else {
          const pos = new Vec3(blockEntity.value.x.value & 0xf, blockEntity.value.y.value, blockEntity.value.z.value & 0xf)
          column.setBlockEntity(pos, blockEntity)
        }
      }
    }
  })`,
    `  function loadMapChunkNow (packet) {
    addColumn({
      x: packet.x,
      z: packet.z,
      bitMap: packet.bitMap,
      heightmaps: packet.heightmaps,
      biomes: packet.biomes,
      skyLightSent: bot.game.dimension === 'overworld',
      groundUp: packet.groundUp,
      data: packet.chunkData,
      trustEdges: packet.trustEdges,
      skyLightMask: packet.skyLightMask,
      blockLightMask: packet.blockLightMask,
      emptySkyLightMask: packet.emptySkyLightMask,
      emptyBlockLightMask: packet.emptyBlockLightMask,
      skyLight: packet.skyLight,
      blockLight: packet.blockLight
    })

    if (typeof packet.blockEntities !== 'undefined') {
      const column = bot.world.getColumn(packet.x, packet.z)
      if (!column) {
        if (!hideErrors) console.warn('Ignoring block entities as chunk failed to load at', packet.x, packet.z)
        return
      }
      for (const blockEntity of packet.blockEntities) {
        if (blockEntity.x !== undefined) { // 1.17+
          column.setBlockEntity(blockEntity, blockEntity.nbtData)
        } else {
          const pos = new Vec3(blockEntity.value.x.value & 0xf, blockEntity.value.y.value, blockEntity.value.z.value & 0xf)
          column.setBlockEntity(pos, blockEntity)
        }
      }
    }
  }
  bot._client.on('map_chunk', (packet) => {
    const p = bot.entity?.position
    if (p && Math.max(Math.abs(packet.x - (p.x >> 4)), Math.abs(packet.z - (p.z >> 4))) > 3) {
      pendingChunks.set(packet.x + ',' + packet.z, packet)
      scheduleDrain()
      return
    }
    loadMapChunkNow(packet)
  })`],

  ['mineflayer/lib/plugins/blocks.js',
    `  bot._client.on('multi_block_change', (packet) => {`,
    `  bot._client.on('multi_block_change', (packet) => {
    if (pendingChunks.size) {
      const cx = packet.chunkCoordinates ? packet.chunkCoordinates.x : packet.chunkX
      const cz = packet.chunkCoordinates ? packet.chunkCoordinates.z : packet.chunkZ
      if (cx !== undefined && cz !== undefined) flushPendingChunk(cx, cz)
    }`],

  ['mineflayer/lib/plugins/blocks.js',
    `  bot._client.on('block_change', (packet) => {
    const pt = new Vec3(packet.location.x, packet.location.y, packet.location.z)`,
    `  bot._client.on('block_change', (packet) => {
    if (pendingChunks.size) flushPendingChunk(packet.location.x >> 4, packet.location.z >> 4)
    const pt = new Vec3(packet.location.x, packet.location.y, packet.location.z)`],

  ['mineflayer/lib/plugins/blocks.js',
    `  bot._client.on('tile_entity_data', (packet) => {
    let absolutePos
    if (packet.location !== undefined) {
      const column = bot.world.getColumn(packet.location.x >> 4, packet.location.z >> 4)`,
    `  bot._client.on('tile_entity_data', (packet) => {
    if (pendingChunks.size) {
      const lx = packet.location !== undefined ? packet.location.x : packet.nbtData?.value?.x?.value
      const lz = packet.location !== undefined ? packet.location.z : packet.nbtData?.value?.z?.value
      if (lx !== undefined && lz !== undefined) flushPendingChunk(lx >> 4, lz >> 4)
    }
    let absolutePos
    if (packet.location !== undefined) {
      const column = bot.world.getColumn(packet.location.x >> 4, packet.location.z >> 4)`],

  ['mineflayer/lib/plugins/blocks.js',
    `  async function switchWorld () {
    if (bot.world) {`,
    `  async function switchWorld () {
    pendingChunks.clear()
    if (drainTimer) { clearTimeout(drainTimer); drainTimer = null }
    if (bot.world) {`],

  ['mineflayer/lib/plugins/blocks.js',
    `    } else {
      bot.world = new World(null, storageBuilder ? storageBuilder({ version: bot.version, worldName: dimensionToFolderName(dimension) }) : null).sync
      startListenerProxy()
    }`,
    `    } else {
      bot.world = new World(null, storageBuilder ? storageBuilder({ version: bot.version, worldName: dimensionToFolderName(dimension) }) : null).sync
      const origGetLoaded = bot.world.async.getLoadedColumn.bind(bot.world.async)
      bot.world.async.getLoadedColumn = (cx, cz) => {
        if (pendingChunks.size) flushPendingChunk(cx, cz)
        return origGetLoaded(cx, cz)
      }
      startListenerProxy()
    }`],

  // 7. mineflayer settings.js: allow per-bot viewDistance via globalThis.__botViewDistances
  ['mineflayer/lib/plugins/settings.js',
    `    viewDistance: options.viewDistance || 'far',`,
    `    viewDistance: options.viewDistance || globalThis.__botViewDistances?.[options.username] || 'far',`],
];

function patchText(s, from, to) {
  const eol = s.includes('\r\n') ? '\r\n' : '\n';
  const b = to.replace(/\n/g, eol);
  if (s.includes(b)) return { text: s, status: 'already patched' };
  const a = [].concat(from).map((x) => x.replace(/\n/g, eol)).find((x) => s.includes(x));
  if (!a) return { text: s, status: 'pattern not found' };
  const out = s.replace(a, () => b);
  try { new vm.Script(`(function(){${out}\n})`); } catch (e) { return { text: s, status: `NOT patched, syntax error: ${e.message}` }; }
  return { text: out, status: 'patched' };
}

const done = [];
for (const [file, from, to] of edits) {
  const f = path.join(NM, file);
  let s;
  try { s = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
  if (file === 'mineflayer/lib/plugins/blocks.js' && [].concat(from).some((x) => x.startsWith(`const { OctahedronIterator }`)) && s.includes('const __sharedChunks = new Map() // patched: shared COW parsed chunks across in-process bots')) continue;
  if (file === 'mineflayer/lib/plugins/blocks.js' && [].concat(from).some((x) => x.startsWith(`  function delColumn (chunkX, chunkZ)`)) && s.includes('const pendingChunks = new Map()')) continue;
  const result = patchText(s, from, to);
  if (result.status === 'patched') fs.writeFileSync(f, result.text);
  else if (result.status !== 'already patched') done.push(`${file}: ${result.status}`);
}
module.exports = done;
module.exports.patchText = patchText;
if (require.main === module) console.log(done.join('\n') || 'already patched');

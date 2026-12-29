const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Chunk = require('prismarine-chunk')('1.21.5');
const Patch = require('../tools/patch_chunks');

const base = new Chunk({ minY: -64, worldHeight: 384 });
const pos = { x: 0, y: -64, z: 0 };
const fork = base.forkShared();
fork.setBlockStateId(pos, 1);
assert.strictEqual(base.getBlockStateId(pos), 0, 'a bot block change must not modify the shared template');
assert.strictEqual(fork.getBlockStateId(pos), 1, 'the changing bot must see its own block change');

const source = fs.readFileSync(path.join(__dirname, '../node_modules/mineflayer/lib/plugins/blocks.js'), 'utf8');
const helper = source.match(/function __dataEq \(a, b\) \{[\s\S]*?\n\}/)?.[0];
assert(helper, 'shared cache must compare separately supplied biome bytes');
const dataEq = new Function(`${helper}; return __dataEq;`)();
assert.strictEqual(dataEq(Buffer.from([1, 2]), Buffer.from([1, 2])), true);
assert.strictEqual(dataEq(Buffer.from([1, 2]), Buffer.from([1, 3])), false);
assert(source.includes('__dataEq(hit.biomes, args.biomes)'), 'shared chunk reuse must compare biome data');
assert(source.includes('__lightEq(hit.sl, args.skyLight)'), 'shared chunk reuse must compare sky light data');

const original = 'const value = 1;\n';
const rejected = Patch.patchText(original, 'const value = 1;', 'const = 2;');
assert.match(rejected.status, /^NOT patched, syntax error:/);
assert.strictEqual(rejected.text, original, 'a syntax error must leave the source unchanged');
const valid = Patch.patchText(original, 'const value = 1;', 'const value = 2;');
assert.strictEqual(valid.status, 'patched');
assert.strictEqual(Patch.patchText(valid.text, 'const value = 1;', 'const value = 2;').status, 'already patched');

// Light as the server sends it, 2048 bytes a section: the first reader ran past the end and every real chunk was dropped,
// so the bot stood in an empty world. Both forms must read as the nibbles say.
{
  const raw = Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 37 + 11) & 255));
  for (const form of [raw, [...raw]]) {
    const c = new Chunk({ minY: -64, worldHeight: 384 });
    c.loadParsedLight([], [form], [[0, 0]], [[0, 2]], [[0, 0]], [[0, 0]]); // section 1: the lowest one of the world, y -64 to -49
    // As the untouched reader does it: eight bytes at a time, big end first.
    const nib = (i) => { const long = i >> 4, k = i & 15; return (raw.readBigUInt64BE(long * 8) >> BigInt(k * 4)) & 15n; };
    for (const [x, y, z] of [[0, 0, 0], [15, 15, 15], [3, 7, 9], [1, 0, 0], [8, 4, 2]]) assert.strictEqual(c.getBlockLight({ x, y: y - 64, z }), Number(nib((y << 8) | (z << 4) | x)), `light at ${x},${y},${z}`);
  }
}

console.log('CHUNK PATCH TEST PASSED');

// The tab-list header is dropped before parsing and nothing else is: node tests/skip_packets_test.js
const { EventEmitter } = require('events');
const { createSerializer, createDeserializer } = require('minecraft-protocol/src/transforms/serializer');
const { skipPackets } = require('../worlds/minecraft/body');
const V = '26.1.2', text = (t) => ({ type: 'string', value: t });
const out = createSerializer({ state: 'play', isServer: true, version: V });
const client = Object.assign(new EventEmitter(), { deserializer: createDeserializer({ state: 'play', isServer: false, version: V }) });
skipPackets({ _client: client, emit() {} });
client.emit('state', 'play', 'configuration');
const got = []; client.deserializer.on('data', (p) => got.push(p.data.name));
const send = (name, params) => client.deserializer.write(out.createPacketBuffer({ name, params }));
send('keep_alive', { keepAliveId: [0, 1] });
for (let i = 0; i < 5; i++) send('playerlist_header', { header: text('hi'), footer: text('there') });
send('update_health', { health: 20, food: 20, foodSaturation: 5 });
setTimeout(() => { const ok = got.join() === 'keep_alive,update_health'; console.log(ok ? 'PASSED' : 'FAILED', got.join()); process.exit(ok ? 0 : 1); }, 200);

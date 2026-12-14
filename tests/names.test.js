// Run: node tests/names.test.js   (sanity checks for human-readable airline & aircraft model lookup)
const assert = require('assert');
const N = require('../static/names.js');

assert.strictEqual(N.airline('UAE221'), 'Emirates');
assert.strictEqual(N.airline('EK221'), 'Emirates');
assert.strictEqual(N.airline('AAL1261 '), 'American Airlines');
assert.strictEqual(N.airline('AA1261'), 'American Airlines');
assert.strictEqual(N.airline('ENY3412'), 'Envoy Air');
assert.strictEqual(N.airline('5X204'), 'UPS Airlines');
assert.strictEqual(N.airline('N703CX'), '');

assert.strictEqual(N.model('B77W'), 'Boeing 777-300ER');
assert.strictEqual(N.model('b38m'), 'Boeing 737 MAX 8');
assert.strictEqual(N.model('C172'), 'Cessna 172 Skyhawk');
assert.strictEqual(N.model('B407'), 'Bell 407');
assert.strictEqual(N.model('ZZZZ'), '');

const d = N.describe({ callsign: 'UAE221', type: 'B77W' });
assert.strictEqual(d.airline, 'Emirates');
assert.strictEqual(d.model, 'Boeing 777-300ER');
assert.strictEqual(d.line, 'Emirates · Boeing 777-300ER');

const w = N.describe({ query: 'EK221', ac_type: 'A388' });
assert.strictEqual(w.line, 'Emirates · Airbus A380-800');

console.log('ALL AIRCRAFT NAME CHECKS PASSED');

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { appendLog } = require('../agent/log_writer');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-writer-test-'));
const file = path.join(dir, 'bot.log');
try {
  assert.strictEqual(appendLog(file, 'first line'), true);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'first line\n', 'the line must be on disk before appendLog returns');
  assert.strictEqual(appendLog(file, 'second line'), true);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'first line\nsecond line\n', 'appends must retain order');
  console.log('LOG WRITER TEST PASSED');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

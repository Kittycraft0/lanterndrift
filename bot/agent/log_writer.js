const fs = require('fs');

function appendLog(file, line) {
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 2e7) fs.renameSync(file, file + '.old');
    fs.appendFileSync(file, line + '\n');
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = { appendLog };

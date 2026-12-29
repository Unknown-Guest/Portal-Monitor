// Writes the script the uninstaller runs, from the same code the Settings switch uses.
const fs = require('fs');
fs.writeFileSync('restore-taskmgr.ps1', require('../src/core/taskmgr').offScript().trim() + '\n');

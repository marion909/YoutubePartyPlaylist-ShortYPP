'use strict';
// Sicherung zurückspielen: node scripts/wiederherstellen.js <sicherung.json.gz> <neuer-ordner>
const { restore } = require('../lib/backup');

const [file, target] = process.argv.slice(2);
if (!file || !target) {
  console.error('Aufruf: node scripts/wiederherstellen.js <sicherung.json.gz> <neuer-ordner>');
  process.exit(1);
}
try {
  const n = restore(file, target);
  console.log(`${n.events} Events und ${n.users} Konten nach ${target} geschrieben.`);
} catch (e) {
  console.error('Nicht wiederhergestellt:', e.message);
  process.exit(1);
}

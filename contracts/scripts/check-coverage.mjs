// Fails when line coverage of contracts/src in an lcov report is below a threshold.
// Usage: node scripts/check-coverage.mjs [lcov.info] [minLinePercent]
// forge coverage has no built-in threshold; test mocks and libraries are excluded here by only counting src/.
import { readFileSync } from 'node:fs';

const [file = 'lcov.info', minArg = '90'] = process.argv.slice(2);
const min = Number(minArg);
const records = [];
let current = null;

for (const line of readFileSync(file, 'utf8').split('\n')) {
  if (line.startsWith('SF:')) current = { name: line.slice(3), lf: 0, lh: 0, brf: 0, brh: 0 };
  else if (current && line.startsWith('LF:')) current.lf = Number(line.slice(3));
  else if (current && line.startsWith('LH:')) current.lh = Number(line.slice(3));
  else if (current && line.startsWith('BRF:')) current.brf = Number(line.slice(4));
  else if (current && line.startsWith('BRH:')) current.brh = Number(line.slice(4));
  else if (line === 'end_of_record') {
    if (current && /(^|\/)src\//.test(current.name)) records.push(current);
    current = null;
  }
}

if (records.length === 0) {
  console.error(`no contracts/src files found in ${file}`);
  process.exit(1);
}

const pct = (hit, found) => (found === 0 ? 100 : (100 * hit) / found);
const total = records.reduce((t, r) => ({ lf: t.lf + r.lf, lh: t.lh + r.lh, brf: t.brf + r.brf, brh: t.brh + r.brh }), {
  lf: 0,
  lh: 0,
  brf: 0,
  brh: 0,
});
for (const r of records) {
  console.log(
    `${r.name}: lines ${pct(r.lh, r.lf).toFixed(2)}% (${r.lh}/${r.lf}), branches ${pct(r.brh, r.brf).toFixed(2)}%`,
  );
}
const lines = pct(total.lh, total.lf);
console.log(
  `contracts/src total: lines ${lines.toFixed(2)}%, branches ${pct(total.brh, total.brf).toFixed(2)}% (minimum lines ${min}%)`,
);
if (lines < min) {
  console.error(`line coverage ${lines.toFixed(2)}% is below ${min}%`);
  process.exit(1);
}

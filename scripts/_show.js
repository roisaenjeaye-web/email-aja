const fs = require('fs');
const lines = fs.readFileSync('public/index.html', 'utf8').split(/\r?\n/);
const needle = process.argv[2] || 'tidbFeedback';
lines.forEach((l, i) => {
  if (l.includes(needle)) {
    const from = Math.max(0, i - 4);
    const to = Math.min(lines.length - 1, i + 8);
    console.log(`--- match line ${i + 1} ---`);
    for (let k = from; k <= to; k++) console.log(JSON.stringify(lines[k]));
  }
});

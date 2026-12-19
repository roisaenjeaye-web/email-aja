const fs = require('fs');
const html = fs.readFileSync('public/index.html', 'utf8');

const ids = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
const dup = [...new Set(ids.filter((v, i) => ids.indexOf(v) !== i))];
console.log('total id:', ids.length, '| duplikat:', dup);

const pages = [...html.matchAll(/class="page[^"]*" id="(page-[^"]+)" data-page="([^"]+)"/g)].map((m) => `${m[1]}->${m[2]}`);
console.log('pages:', pages.join(', '));

const stack = [];
const re = /<(\/?)(div|section|main|aside|header|nav|table|tbody|thead|tr|td|th|ul|li|form)\b[^>]*>/g;
let m;
let bad = false;
while ((m = re.exec(html))) {
  const close = m[1] === '/';
  const tag = m[2];
  if (!close) stack.push(tag);
  else {
    const last = stack.pop();
    if (last !== tag) {
      console.log('MISMATCH close', tag, 'expected', last, 'at char', m.index);
      bad = true;
      break;
    }
  }
}
console.log('stack leftover:', bad ? '(skip)' : JSON.stringify(stack));
console.log('sec-finder count:', (html.match(/id="sec-finder"/g) || []).length);
console.log('links sampel:', [...html.matchAll(/class="sb-link[^"]*" data-page="([^"]+)"/g)].map((x) => x[1]).join(', '));

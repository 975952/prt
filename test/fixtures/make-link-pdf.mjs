/**
 * 造一份带「文内链接 + 外链 + 位图」的两页 PDF（不含任何用户资料）：
 *   node test/fixtures/make-link-pdf.mjs [out.pdf]   → 默认写到 test/artifacts/link-sample.pdf
 * 手动验收：把生成的 PDF 拖进阅读器，点第 1 页的三行字、第 2 页的图。
 * 第 1 页：一条跳到第 2 页 y=400 的 GoTo 链接、一条 https 外链、一条 javascript: 链接（必须被忽略）。
 * 第 2 页：一张 240×160 的位图（点开应当能看大图）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function writeLinkFixture(destination, figureLabel = '1') {
  const W = 120;
  const H = 80;
  const pixels = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const stripe = ((x + y) % 24) < 8;
      pixels[i] = stripe ? 245 : 52; pixels[i + 1] = stripe ? 240 : 110; pixels[i + 2] = stripe ? 230 : 190;
    }
}

const parts = [];
const offsets = [];
let pos = 0;
const push = (s) => { const b = Buffer.isBuffer(s) ? s : Buffer.from(s, 'latin1'); parts.push(b); pos += b.length; };
const obj = (n, body) => { offsets[n] = pos; push(`${n} 0 obj\n${body}\nendobj\n`); };
const stream = (n, dict, content) => obj(n, `<< ${dict} /Length ${content.length} >>\nstream\n${content}\nendstream`);

push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
obj(2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>');
obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 7 0 R >> >> '
  + '/Contents 5 0 R /Annots [8 0 R 9 0 R 10 0 R] >>');
obj(4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 7 0 R >> /XObject << /Im0 11 0 R >> >> '
  + '/Contents 6 0 R >>');
stream(5, '', [
  'BT /F1 14 Tf 40 704 Td (Go to the figure on page 2) Tj ET',
  'BT /F1 14 Tf 40 664 Td (Open the project website) Tj ET',
  'BT /F1 14 Tf 40 624 Td (This javascript link must be ignored) Tj ET',
  'BT /F1 11 Tf 40 560 Td (Plain body text that can still be selected by dragging.) Tj ET',
].join('\n'));
stream(6, '', [
  `BT /F1 14 Tf 40 420 Td (Figure ${figureLabel} target heading) Tj ET`,
  'q 240 0 0 160 180 200 cm /Im0 Do Q',
  `BT /F1 11 Tf 40 170 Td (Figure ${figureLabel}: a striped bitmap.) Tj ET`,
].join('\n'));
obj(7, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
obj(8, '<< /Type /Annot /Subtype /Link /Rect [38 698 260 720] /Border [0 0 0] /Dest [4 0 R /XYZ 0 440 null] >>');
obj(9, '<< /Type /Annot /Subtype /Link /Rect [38 658 240 680] /Border [0 0 0] /A << /S /URI /URI (https://example.com/project) >> >>');
obj(10, '<< /Type /Annot /Subtype /Link /Rect [38 618 300 640] /Border [0 0 0] /A << /S /URI /URI (javascript:alert\\(1\\)) >> >>');
offsets[11] = pos;
push(`11 0 obj\n<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${pixels.length} >>\nstream\n`);
push(pixels);
push('\nendstream\nendobj\n');

const xrefPos = pos;
const total = 12;
push(`xref\n0 ${total}\n0000000000 65535 f \n`);
for (let i = 1; i < total; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

fs.mkdirSync(path.dirname(destination), { recursive: true });
fs.writeFileSync(destination, Buffer.concat(parts));
return destination;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = writeLinkFixture(path.resolve(process.argv[2] || path.join(import.meta.dirname, '..', 'artifacts', 'link-sample.pdf')));
  console.log(`[make-link-pdf] wrote ${out} (${fs.statSync(out).size} B)`);
}

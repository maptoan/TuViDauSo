// Kiểm kê asset của bản dựng: mọi src/href nội bộ trong dist/index.html
// phải tồn tại thật trong dist/ và không rỗng. Chạy sau build và sau deploy
// (trên máy chủ trỏ DIST_DIR=/opt/tuvi/dist) để bắt lỗi thiếu CSS/JS mà
// smoke "trang chủ 200" không thấy (sự cố 29/12/2026).
import fs from 'node:fs';
import path from 'node:path';

const distDir = process.env.DIST_DIR || path.join(process.cwd(), 'dist');
const indexPath = path.join(distDir, 'index.html');
if (!fs.existsSync(indexPath)) {
  console.error(`FAIL: không thấy ${indexPath}`);
  process.exit(1);
}
const html = fs.readFileSync(indexPath, 'utf8');
const refs = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]);
let failed = 0;
for (const ref of refs) {
  const file = path.join(distDir, ref);
  const ok = fs.existsSync(file) && fs.statSync(file).size > 0;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${ref}${ok ? ` (${fs.statSync(file).size} byte)` : ' — thiếu hoặc rỗng'}`);
  if (!ok) failed += 1;
}
if (refs.length === 0) {
  console.error('FAIL: index.html không tham chiếu asset nội bộ nào');
  process.exit(1);
}
console.log(failed === 0 ? `PASS ${refs.length}/${refs.length} asset` : `FAIL ${failed}/${refs.length} asset thiếu`);
process.exit(failed === 0 ? 0 : 1);

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const SRC = path.resolve(__dirname, '../..');
const COPY = ['scripts/verify/verify.js', 'scripts/verify/verify.config.json'];

function sandbox(branch = 'feature/TASKVERIFY-120-verify-code') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: d, stdio: 'ignore' });
  g('init', '-q', '-b', 'main');
  for (const f of COPY) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.copyFileSync(path.join(SRC, f), path.join(d, f)); }
  g('add', '-A'); g('commit', '-qm', 'init'); g('switch', '-qc', branch);
  const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), s); g('add', '-A'); };
  return { d, g, put };
}
const run = (d, ...a) => spawnSync('node', [path.join(d, 'scripts/verify/verify.js'), ...a], { cwd: d, env: { ...process.env, CLAUDE_PROJECT_DIR: d, GITHUB_HEAD_REF: '', GITHUB_BASE_REF: '' }, encoding: 'utf8' });
const all = (r) => r.stdout + r.stderr;
const A = 'src/modules/auth/login.ts';

test('code sạch trong auth thì PASS', () => {
  const { d, put } = sandbox();
  put(A, 'export const ok = (a: string) => a.trim();\n');
  const r = run(d); assert.strictEqual(r.status, 0, all(r)); assert.match(r.stdout, /PASS/);
});

test('Security: secret hard-code, eval, log mật khẩu, SQL injection bị chặn', () => {
  const { d, put } = sandbox();
  put(A, 'const apiKey = "sk_live_abcdef123456";\neval(x);\nconsole.log("pw", password);\ndb.query(`SELECT a FROM u WHERE id=${id}`);\n');
  const r = run(d); assert.strictEqual(r.status, 1);
  for (const id of ['hardcoded-secret', 'eval', 'log-sensitive', 'sql-concat']) assert.match(all(r), new RegExp(`security\\.${id}`));
});

test('Security: file .env bị chặn; security.* ở mode warn vẫn chặn, verify-ignore không bỏ qua được', () => {
  const { d, put } = sandbox('wip/thu-nghiem'); // mode warn
  put('src/modules/auth/x.ts', 'eval(x); // verify-ignore security.eval\n');
  put('.env', 'A=1\n');
  const r = run(d); assert.strictEqual(r.status, 1);
  assert.match(all(r), /security\.eval/); assert.match(all(r), /security\.forbidden-file/);
});

test('Mode: cảnh báo không chặn ở enforce, chặn ở strict (nhánh đích main)', () => {
  const { d, put } = sandbox();
  put(A, 'console.log("debug");\n');
  assert.strictEqual(run(d).status, 0);
  const s = run(d, '--target-branch', 'main'); assert.strictEqual(s.status, 1); assert.match(all(s), /convention\.console-log/);
});

test('verify-ignore: bỏ qua được cảnh báo ở enforce, không được ở strict', () => {
  const { d, put } = sandbox();
  put(A, 'console.log("cần cho demo"); // verify-ignore convention.console-log\n');
  assert.doesNotMatch(all(run(d)), /console-log/);
  assert.match(all(run(d, '--target-branch', 'main')), /console-log/);
});

test('Convention: tên nhánh sai bị chặn, scope-admin và nhánh đúng thì được', () => {
  const bad = sandbox('feature/lam-gi-do'); bad.put(A, 'export const a = 1;\n');
  assert.match(all(run(bad.d)), /branch-name/); assert.strictEqual(run(bad.d).status, 1);
  const adm = sandbox('scope-admin/doi-cau-hinh'); adm.put(A, 'export const a = 1;\n');
  assert.strictEqual(run(adm.d).status, 0);
});

test('Convention: commit message theo Task ID, không chữ ký AI, không #số', () => {
  const { d } = sandbox();
  const msg = (s) => { const f = path.join(d, 'MSG'); fs.writeFileSync(f, s); return run(d, '--commit-msg-file', f); };
  assert.strictEqual(msg('fix(auth): TASKVERIFY-120 sửa validate email').status, 0);
  assert.strictEqual(msg('sửa lỗi').status, 1);
  assert.match(all(msg('fix(auth): TASK-1 x\n\nCo-Authored-By: Claude')), /ai-signature/);
  assert.match(all(msg('fix(auth): TASK-1 x #12')), /issue-ref/);
});

test('Performance: await trong vòng lặp, forEach(async), file quá lớn', () => {
  const { d, put } = sandbox();
  put(A, 'export async function f(ids: string[]) {\n  for (const id of ids) {\n    await load(id);\n  }\n  ids.forEach(async (i) => load(i));\n}\n');
  put('src/modules/auth/big.ts', `//${  'x'.repeat(1100 * 1024)  }\n`);
  const r = run(d); assert.match(all(r), /perf\.await-in-loop/); assert.match(all(r), /perf\.foreach-async/); assert.match(all(r), /perf\.large-file/);
  assert.strictEqual(r.status, 1);
});

test('Chỉ quét dòng thêm mới: code cũ có console.log không làm fail', () => {
  const { d, put, g } = sandbox();
  put(A, 'console.log("cũ");\n'); g('commit', '-qm', 'old', '--no-verify');
  fs.appendFileSync(path.join(d, A), 'export const b = 2;\n'); g('add', '-A');
  assert.doesNotMatch(all(run(d)), /console-log/);
});

test('Hook commit-msg: commit sai định dạng bị chặn, đúng thì được', () => {
  const { d, g, put } = sandbox();
  fs.mkdirSync(path.join(d, '.githooks'), { recursive: true });
  fs.copyFileSync(path.join(SRC, '.githooks/commit-msg'), path.join(d, '.githooks/commit-msg'));
  fs.chmodSync(path.join(d, '.githooks/commit-msg'), 0o755);
  g('config', 'core.hooksPath', '.githooks');
  put('src/modules/auth/a.ts', 'export const a = 1;\n');
  const commit = (m) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', m], { cwd: d, env: { ...process.env, CLAUDE_PROJECT_DIR: d }, encoding: 'utf8' });
  const bad = commit('cập nhật linh tinh');
  assert.notStrictEqual(bad.status, 0); assert.match(bad.stdout + bad.stderr, /commit-format/);
  assert.strictEqual(commit('feat(auth): TASKVERIFY-120 thêm form đăng nhập').status, 0);
});

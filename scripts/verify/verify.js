#!/usr/bin/env node
'use strict';
/**
 * Verify code trước khi commit (convention, security, performance). Không cần dependency.
 * Độc lập: task ID pattern và mode theo nhánh đích đọc từ verify.config.json.
 *
 *   node scripts/verify/verify.js                          kiểm tra file đã stage (pre-commit)
 *   node scripts/verify/verify.js --commit-msg-file <f>    kiểm tra commit message (hook commit-msg)
 *   node scripts/verify/verify.js --base <ref> [--target-branch <b>]   kiểm tra diff của PR (CI)
 *   --json <file>   ghi báo cáo JSON      --warn-only   luôn exit 0
 *
 * Mức xử lý theo mode của branch đích :
 *   strict  : lỗi và cảnh báo đều chặn, không cho verify-ignore, chạy typecheck
 *   enforce : lỗi chặn, cảnh báo chỉ hiện; cho verify-ignore (trừ security.*)
 *   warn    : chỉ báo cáo. Riêng security.* ở mức error LUÔN chặn.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const has = (n) => argv.includes(n);

const sh = (args, cwd) => {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; }
};
const root = process.env.CLAUDE_PROJECT_DIR || sh(['rev-parse', '--show-toplevel'], process.cwd()) || process.cwd();
// Config đọc theo vị trí của script (trong CI chạy từ nhánh đích thì đây là bản tin cậy), không đọc từ code của PR.
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'verify.config.json'), 'utf8'));

const base = opt('--base');
const branch = process.env.GITHUB_HEAD_REF || opt('--branch') || sh(['rev-parse', '--abbrev-ref', 'HEAD'], root);
const target = opt('--target-branch') || process.env.GITHUB_BASE_REF || branch;
// Nhánh bảo vệ -> strict; nhánh có prefix hợp lệ -> enforce; còn lại -> warn.
const scopeMode = cfg.protectedBranches.includes(target) ? 'strict'
  : cfg.branchPrefixes.some((p) => target.startsWith(`${p}/`)) ? 'enforce' : 'warn';
const prof = cfg.modes[scopeMode];
const TASK = cfg.taskIdPattern;

const git = (args) => {
  try { return execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return ''; }
};

const findings = [];
function add(rule, severity, file, line, message, text = '') {
  const o = cfg.severity[rule];
  if (o === 'off') return;
  const ignorable = prof.allowIgnore && !cfg.alwaysFail.some((p) => rule.startsWith(p));
  if (ignorable && text.includes(`verify-ignore ${rule}`)) return;
  findings.push({ rule, severity: o || severity, file, line, message });
}

/* ---------- Commit message ---------- */
const MSG_RE = new RegExp(`^(${cfg.commitTypes.join('|')})(\\([a-z0-9-]+\\))?: ${TASK} \\S`);
function checkMessage(msg, label) {
  const [subject] = msg.split('\n');
  if (/^(Merge|Revert|fixup!|squash!)/.test(subject)) return;
  if (!MSG_RE.test(subject)) add('convention.commit-format', 'error', label, 0, 'Sai định dạng. Cần: <type>(<scope>): <TASK-ID> <mô tả>, ví dụ fix(auth): TASK-123 sửa validate email');
  if (subject.length > 72) add('convention.commit-length', 'error', label, 0, `Dòng đầu ${subject.length} ký tự (tối đa 72)`);
  if (/\.$/.test(subject)) add('convention.commit-period', 'warn', label, 0, 'Dòng đầu không kết thúc bằng dấu chấm');
  if (/Co-Authored-By:.*(Claude|Anthropic|Codex|OpenAI)|Generated with/i.test(msg)) add('convention.commit-ai-signature', 'error', label, 0, 'Không để chữ ký AI trong commit message');
  if (/(^|[^\w/&])(#|GH-)\d+/.test(msg)) add('convention.commit-issue-ref', 'error', label, 0, 'Không dùng #<số>: GitHub sẽ tự link tới issue/PR khác');
}

/* ---------- Báo cáo ---------- */
function finish(fileCount) {
  const rank = { error: 0, warn: 1 };
  findings.sort((a, b) => rank[a.severity] - rank[b.severity]);
  const fatal = (f) => prof.failOn.includes(f.severity) || (f.severity === 'error' && cfg.alwaysFail.some((p) => f.rule.startsWith(p)));
  const bad = findings.filter(fatal);
  const e = findings.filter((f) => f.severity === 'error').length;
  const out = bad.length ? console.error : console.log;
  console.log(`[verify] branch=${branch || '?'} mode=${scopeMode} files=${fileCount}`);
  for (const f of findings)
    {console.log(`  ${f.severity === 'error' ? '✖ ERROR' : '⚠ WARN '} ${f.rule}  ${f.file}${f.line ? `:${  f.line}` : ''}\n      ${f.message}`);}
  if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify({ branch, mode: scopeMode, findings }, null, 2));
  if (!bad.length) { console.log(`  ✔ PASS (${e} lỗi không chặn ở mode ${scopeMode}, ${findings.length - e} cảnh báo)`); process.exit(0); }
  out(`  BỊ CHẶN: ${bad.length} mục vi phạm. Sửa rồi commit lại, hoặc ghi // verify-ignore <rule> nếu mode cho phép và có lý do.`);
  process.exit(has('--warn-only') ? 0 : 1);
}

if (opt('--commit-msg-file')) {
  checkMessage(fs.readFileSync(opt('--commit-msg-file'), 'utf8').replace(/^#.*$/gm, '').trim(), 'COMMIT_MSG');
  finish(0);
}

/* ---------- Thu thập diff ---------- */
const range = base ? [`${base}...HEAD`] : ['--cached'];
const ignored = (f) => cfg.ignorePatterns.some((p) => new RegExp(p).test(f));
const files = git(['diff', ...range, '--name-only', '--no-renames', '--diff-filter=ACMR', '-z']).split('\0').filter(Boolean).filter((f) => !ignored(f));
const added = {};
{
  let cur = null, ln = 0;
  for (const l of git(['diff', ...range, '-U0', '--no-color', '--no-renames', '--diff-filter=ACMR']).split('\n')) {
    if (l.startsWith('+++ b/')) { cur = l.slice(6); added[cur] = []; }
    else if (l.startsWith('@@')) ln = Number(/\+(\d+)/.exec(l)[1]);
    else if (cur && l.startsWith('+') && !l.startsWith('+++')) added[cur].push({ line: ln++, text: l.slice(1) });
  }
}
const content = (f) => { const s = base ? '' : git(['show', `:${f}`]); if (s) return s; try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } };
const isCode = (f) => /\.(m?[jt]sx?|cjs|vue)$/.test(f);
const isTest = (f) => /^tests?\//.test(f) || /(\.|\/)(test|spec|e2e)(\.|\/)|__tests__|_test\./.test(f);

/* ---------- Convention: nhánh + commit trong PR ---------- */
const prot = cfg.protectedBranches;
if (branch && branch !== 'HEAD' && !prot.includes(branch) && !/^scope-admin\/[\w-]+$/.test(branch)) {
  if (!new RegExp(`^(${cfg.branchPrefixes.join('|')})/${TASK}-[a-z0-9-]+$`).test(branch))
    {add('convention.branch-name', 'error', `branch:${branch}`, 0, 'Tên nhánh phải dạng <prefix>/<TASK-ID>-<slug>, ví dụ feature/TASK-123-huy-don-hang');}
}
if (base) for (const h of git(['log', '--no-merges', '--format=%H', `${base}..HEAD`]).split('\n').filter(Boolean)) checkMessage(git(['log', '-1', '--format=%B', h]).trim(), `commit:${h.slice(0, 8)}`);

/* ---------- Luật theo dòng thêm mới ---------- */
const R = (id, sev, re, msg, applies = isCode) => ({ id, sev, re, msg, applies });
const RULES = [
  R('convention.console-log', 'warn', /\bconsole\.(log|debug)\(/, 'Bỏ console.log trước khi commit', (f) => isCode(f) && !isTest(f)),
  R('convention.debugger', 'error', /\bdebugger\b/, 'Còn lệnh debugger'),
  R('convention.test-only', 'error', /\b(it|describe|test)\.only\(/, 'Còn .only trong test (các test khác bị bỏ qua)'),
  R('convention.todo-no-task', 'warn', new RegExp(`\\b(TODO|FIXME)\\b(?!.*${TASK})`), 'TODO/FIXME cần gắn Task ID'),
  R('convention.ts-ignore', 'warn', /@ts-(ignore|nocheck)/, 'Tránh @ts-ignore; dùng @ts-expect-error kèm lý do'),
  R('convention.any-type', 'warn', /:\s*any\b|\bas any\b/, 'Tránh kiểu any', (f) => /\.tsx?$/.test(f) && !isTest(f)),

  R('security.aws-key', 'error', /\bAKIA[0-9A-Z]{16}\b/, 'Có vẻ là AWS access key', () => true),
  R('security.private-key', 'error', /-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, 'Private key trong code', () => true),
  R('security.github-token', 'error', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'Có vẻ là GitHub token', () => true),
  R('security.jwt', 'error', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'Có vẻ là JWT thật', () => true),
  R('security.hardcoded-secret', 'error', /(api[_-]?key|secret|passw(or)?d|token|client[_-]?secret)["']?\s*[:=]\s*["'][^"'\s$<{]{8,}["']/i, 'Có vẻ là secret hard-code, dùng biến môi trường', (f) => !isTest(f)),
  R('security.log-sensitive', 'error', /console\.\w+\(.*(passw(or)?d|token|secret|otp|cvv)/i, 'Không log dữ liệu nhạy cảm (mật khẩu, token, OTP...)'),
  R('security.eval', 'error', /\beval\(|new Function\(/, 'Không dùng eval/new Function'),
  R('security.exec-template', 'error', /\b(exec|execSync)\(\s*`[^`]*\$\{/, 'Nguy cơ command injection: dùng execFile + mảng tham số'),
  R('security.sql-concat', 'error', /\.(query|raw|execute)\(\s*(`[^`]*\$\{|["'][^"']*["']\s*\+)/, 'Nguy cơ SQL injection: dùng tham số hóa'),
  R('security.tls-off', 'error', /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0/, 'Không tắt kiểm tra TLS'),
  R('security.weak-hash', 'warn', /createHash\(\s*["'](md5|sha1)["']\)/i, 'md5/sha1 yếu: mật khẩu dùng bcrypt/argon2, dữ liệu dùng sha256'),
  R('security.inner-html', 'warn', /\.innerHTML\s*=|dangerouslySetInnerHTML|v-html/, 'Nguy cơ XSS: sanitize trước khi gán HTML'),
  R('security.http-url', 'warn', /["'`]http:\/\/(?!localhost|127\.0\.0\.1|0\.0\.0\.0)/, 'Dùng https thay vì http'),
  R('security.weak-random', 'warn', /Math\.random\(\).*(token|secret|passw|key)|(token|secret|passw|key).*Math\.random\(\)/i, 'Math.random không an toàn cho token/secret: dùng crypto'),
  R('security.cors-star', 'warn', /origin\s*:\s*["']\*["']|Access-Control-Allow-Origin["']?\s*[:,]\s*["']\*/, 'CORS mở cho mọi origin'),

  R('perf.foreach-async', 'warn', /\.forEach\(\s*async\b/, 'forEach không đợi async: dùng for...of hoặc Promise.all'),
  R('perf.sync-io', 'warn', /\b(readFileSync|writeFileSync|readdirSync|execSync|spawnSync)\(/, 'I/O đồng bộ chặn event loop', (f) => isCode(f) && !isTest(f) && !/^(scripts|bin|tools)\//.test(f)),
  R('perf.select-star', 'warn', /SELECT\s+\*\s+FROM/i, 'Chỉ SELECT cột cần dùng', () => true),
  R('perf.deep-clone-json', 'warn', /JSON\.parse\(\s*JSON\.stringify\(/, 'Deep clone bằng JSON chậm: dùng structuredClone'),
  R('perf.full-lodash', 'warn', /from\s+["']lodash["']|require\(["']lodash["']\)/, 'Import cả lodash làm phình bundle: import lodash/<hàm>'),
  R('perf.moment', 'warn', /from\s+["']moment["']|require\(["']moment["']\)/, 'moment nặng: dùng date-fns/dayjs'),
  R('perf.regex-dos', 'warn', /\((?:[^()\\]|\\.)*[+*]\)[+*]/, 'Regex lồng quantifier có thể gây ReDoS'),
];
for (const [f, lines] of Object.entries(added))
  {for (const { line, text } of lines)
    {for (const r of RULES) if (r.applies(f) && r.re.test(text)) add(r.id, r.sev, f, line, r.msg, text);}}

for (const f of files.filter(isCode)) { // await trong vòng lặp (đoán theo ngữ cảnh 6 dòng trước)
  const src = content(f).split('\n');
  for (const { line, text } of added[f] || []) {
    if (!/\bawait\b/.test(text) || /for await|Promise\.all/.test(text)) continue;
    const ctx = src.slice(Math.max(0, line - 7), line - 1).join('\n');
    if (/\b(for|while)\s*\(/.test(ctx) && !/Promise\.all/.test(ctx)) add('perf.await-in-loop', 'warn', f, line, 'await trong vòng lặp chạy tuần tự: cân nhắc Promise.all / gom batch', text);
  }
}

/* ---------- Theo file ---------- */
for (const f of files) {
  if (/(^|\/)\.env(\.|$)(?!example|sample)|\.(pem|key|p12|pfx|keystore)$|(^|\/)id_(rsa|ed25519)$/.test(f)) add('security.forbidden-file', 'error', f, 0, 'File bí mật/chứng chỉ không được commit');
  const body = content(f), size = Buffer.byteLength(body);
  const abs = path.join(root, f); const disk = fs.existsSync(abs) ? fs.statSync(abs).size : size;
  if (disk > cfg.limits.maxFileBytes) add('perf.large-file', 'error', f, 0, `File ${(disk / 1024).toFixed(0)}KB vượt giới hạn ${cfg.limits.maxFileBytes / 1024}KB`);
  else if (/\.(png|jpe?g|gif|webp)$/i.test(f) && disk > cfg.limits.maxImageBytes) add('perf.large-image', 'warn', f, 0, `Ảnh ${(disk / 1024).toFixed(0)}KB, nên nén/chuyển webp`);
  if (isCode(f) && !isTest(f)) {
    const n = body.split('\n').length;
    if (n > cfg.limits.maxFileLines) add('convention.file-too-long', 'warn', f, 0, `File dài ${n} dòng (khuyến nghị ≤ ${cfg.limits.maxFileLines}), cân nhắc tách module`);
  }
}

/* ---------- Công cụ ngoài (có thì chạy, thiếu thì báo bỏ qua) ---------- */
function run(rule, cmd, list) {
  if (!cmd) return;
  if (cmd.includes('{files}') && !list.length) return;
  const args = cmd.slice(1).flatMap((a) => (a === '{files}' ? list : [a]));
  const r = spawnSync(cmd[0], args, { cwd: root, encoding: 'utf8' });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
  if (r.status === 0) return;
  if (r.error || r.status === 127 || /could not determine executable|command not found|canceled due to missing packages|ENOLOCK|EAI_AGAIN|ENOTFOUND/i.test(out)) {
    add(rule, 'warn', '-', 0, `Bỏ qua ${cmd[0]} ${cmd[2] || ''}: chưa cài hoặc không chạy được (CI sẽ chạy lại).`);
    return;
}
  add(rule, 'error', '-', 0, `Lệnh thất bại: ${cmd.join(' ').slice(0, 80)}\n      ${out.split('\n').slice(0, 12).join('\n      ')}`);
}
run('convention.eslint', cfg.commands.eslint, files.filter(isCode));
run('convention.prettier', cfg.commands.prettier, files.filter((f) => /\.(m?[jt]sx?|json|css|scss|md|vue)$/.test(f)));
if (prof.typecheck === true || (prof.typecheck === 'ci' && base)) run('convention.typecheck', cfg.commands.typecheck, []);
if (files.some((f) => /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(f))) run('security.dependency-audit', cfg.commands.audit, []);

finish(files.length);

#!/usr/bin/env node
/**
 * flowctl — 工作流固化与版本管理 CLI（零依赖，Node >= 16）
 *
 * 核心原则：
 *  1. 版本不可变：versions/vN/ 一旦写入永不修改、永不删除（写入前校验，已存在即拒绝）。
 *  2. 修改必新版本：任何流程修改经 snapshot 固化为新版本，parent 记录来源版本，全程可追溯。
 *  3. registry.json 是唯一权威总表；INDEX.md 为人读镜像，由 sync-index 生成。
 *  4. 每个流程一个独立工作空间，flow.md + capture.json（固化定位信息）+ versions/ + backups/。
 *
 * 命令：
 *  init <流程名> [--url U] [--login L] [--notes N]   新建流程工作空间并登记为草稿
 *  import <旧档案.md>                                迁移旧的扁平档案为新结构
 *  snapshot <ID> -m "<修改说明>" [--solidify]        工作副本保存为新版本（修改必走此步）
 *  restore <ID> <版本> [--dry-run]                   恢复指定版本为工作副本（必要时自动保底快照）
 *  backup <ID> [--label L]                           全量快照备份工作空间并登记
 *  list [--all|--solidified|--draft]                 分区列出流程（固化/未固化分开）
 *  show <ID>                                         流程详情（版本链 + 备份）
 *  set <ID> [--enable|--disable] [--status S] [--notes N]
 *  sync-index                                        由 registry 重新生成 INDEX.md 表格区
 *  doctor                                            总表与工作空间一致性校验
 *
 * 环境变量 FLOWCTL_ROOT 可覆盖工作区根目录（用于测试）。
 */
'use strict';

const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------- 基础工具

const ROOT = process.env.FLOWCTL_ROOT
  ? path.resolve(process.env.FLOWCTL_ROOT)
  : path.resolve(__dirname, '..');
const WF_DIR = path.join(ROOT, 'workflows');
const REGISTRY_FILE = path.join(WF_DIR, 'registry.json');
const TEMPLATE_FILE = path.join(WF_DIR, '_template.md');
const INDEX_FILE = path.join(WF_DIR, 'INDEX.md');
const VERSION_FILE = path.join(ROOT, 'VERSION');

function versionText() {
  try { return `v${readText(VERSION_FILE).trim()}`; } catch (_) { return '（版本未知）'; }
}

function pad(n) { return String(n).padStart(2, '0'); }
function localTs(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
         `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function fileTs(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
function readText(f) { return fs.readFileSync(f, 'utf8'); }
function writeText(f, s) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s, 'utf8'); }
function readJson(f) { return JSON.parse(readText(f)); }
function atomicWriteJson(f, obj) {
  // renameSync 在 Windows 上可直接覆盖目标文件：单步原子替换，避免 unlink+rename 窗口丢总表
  const tmp = f + '.tmp';
  writeText(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, f);
}
function exists(p) { try { fs.statSync(p); return true; } catch (_) { return false; } }
function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } }

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const s = path.join(src, name), d = path.join(dest, name);
    if (isDir(s)) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}
function dirSize(p) {
  let total = 0;
  for (const name of fs.readdirSync(p)) {
    const f = path.join(p, name);
    if (isDir(f)) total += dirSize(f);
    else total += fs.statSync(f).size;
  }
  return total;
}
function humanSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
/** 目录名安全化（Windows 非法字符） */
function safeName(name) {
  return String(name).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'unnamed';
}
/** 中文按宽度 2 计算的字符串宽度 */
function strWidth(s) {
  let w = 0;
  for (const ch of String(s)) w += /[\u2E80-\u9FFF\uF900-\uFAFF\uFF01-\uFF60\u3000-\u303F]/.test(ch) ? 2 : 1;
  return w;
}
function padEnd(s, n) { s = String(s); const w = strWidth(s); return w >= n ? s : s + ' '.repeat(n - w); }
function padStart(s, n) { s = String(s); const w = strWidth(s); return w >= n ? s : ' '.repeat(n - w) + s; }

// ---------------------------------------------------------------- 总表（registry）

function loadRegistry() {
  if (!exists(REGISTRY_FILE)) {
    return { version: 1, next_id: 1, flows: {} };
  }
  const reg = readJson(REGISTRY_FILE);
  if (!reg || typeof reg !== 'object' || !reg.flows) throw new Error(`总表损坏或格式非法：${REGISTRY_FILE}`);
  return reg;
}
function saveRegistry(reg) { atomicWriteJson(REGISTRY_FILE, reg); }
function getFlow(reg, id) {
  const flow = reg.flows[id];
  if (!flow) {
    const ids = Object.keys(reg.flows).join(', ') || '（空）';
    throw new Error(`总表中不存在流程 ${id}。现有：${ids}`);
  }
  return flow;
}
function allocId(reg) {
  const id = `WF-${String(reg.next_id).padStart(3, '0')}`;
  reg.next_id += 1;
  return id;
}
function workspacePath(flow) { return path.join(ROOT, flow.workspace); }

// ---------------------------------------------------------------- 工作空间 / 版本链

function readMeta(ws) {
  const f = path.join(ws, 'meta.json');
  if (!exists(f)) throw new Error(`缺少 meta.json：${ws}`);
  return readJson(f);
}
function writeMeta(ws, meta) { atomicWriteJson(path.join(ws, 'meta.json'), meta); }

function latestVersionNo(meta) {
  let max = 0;
  for (const v of meta.versions) {
    const m = /^v(\d+)$/.exec(v.version);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}
function versionDir(ws, v) { return path.join(ws, 'versions', v); }

/** 将工作副本固化为新版本（append-only：目标版本已存在即拒绝） */
function doSnapshot(ws, meta, reg, flow, message, { solidify = false } = {}) {
  const flowFile = path.join(ws, 'flow.md');
  if (!exists(flowFile)) throw new Error(`工作副本缺失 flow.md，拒绝固化：${flowFile}`);

  const nextNo = latestVersionNo(meta) + 1;
  const v = `v${nextNo}`;
  const vd = versionDir(ws, v);
  if (exists(vd)) throw new Error(`版本目录已存在，拒绝覆盖（版本不可变）：${vd}`);

  // 1. 拷贝工作副本 → versions/vN/
  fs.mkdirSync(vd, { recursive: true });
  fs.copyFileSync(flowFile, path.join(vd, 'flow.md'));
  const capFile = path.join(ws, 'capture.json');
  if (exists(capFile)) {
    const cap = readJson(capFile);
    cap.flow_id = flow.id;
    cap.version = v;                    // 版本内快照标注所属版本
    cap.snapshotted_at = localTs();
    atomicWriteJson(path.join(vd, 'capture.json'), cap);
  }
  const analyzeFile = path.join(ws, 'analyze.py');
  if (exists(analyzeFile)) fs.copyFileSync(analyzeFile, path.join(vd, 'analyze.py'));
  const rulesDir = path.join(ws, 'rules');
  if (isDir(rulesDir)) copyDir(rulesDir, path.join(vd, 'rules'));

  // 2. 版本说明（不可变记录）
  atomicWriteJson(path.join(vd, 'version.json'), {
    version: v,
    parent: meta.working_baseline || null,
    flow_id: flow.id,
    created_at: localTs(),
    message: message || '（未说明）',
    confirmed: solidify,
  });

  // 3. 更新版本链
  meta.versions.push({
    version: v,
    parent: meta.working_baseline || null,
    created_at: localTs(),
    message: message || '（未说明）',
    confirmed: !!solidify,
  });
  meta.working_baseline = v;
  writeMeta(ws, meta);

  // 4. 更新总表
  flow.version = v;
  flow.updated_at = localTs();
  if (solidify) {
    flow.status = 'solidified';
    if (!flow.confirmed_at) flow.confirmed_at = localTs();
  }
  saveRegistry(reg);
  return v;
}

/** 读取 JSON 并剥离快照标记字段（version/snapshotted_at 由 snapshot 自动改写，不参与差异比较） */
function jsonWithoutSnapshotMarks(file) {
  try {
    const obj = readJson(file);
    delete obj.version;
    delete obj.snapshotted_at;
    return JSON.stringify(obj);
  } catch (_) {
    return readText(file);
  }
}

/** 比较工作副本与指定版本快照是否一致 */
function workingDiffersFrom(ws, meta, v) {
  const vd = versionDir(ws, v);
  if (!exists(vd)) return true;
  const flowA = path.join(ws, 'flow.md'), flowB = path.join(vd, 'flow.md');
  if (exists(flowA) !== exists(flowB)) return true;
  if (exists(flowA) && readText(flowA) !== readText(flowB)) return true;
  const capA = path.join(ws, 'capture.json'), capB = path.join(vd, 'capture.json');
  if (exists(capA) !== exists(capB)) return true;
  if (exists(capA) && jsonWithoutSnapshotMarks(capA) !== jsonWithoutSnapshotMarks(capB)) return true;
  return false;
}

// ---------------------------------------------------------------- 执行台账 runs.md

function runsSkeleton(id, name) {
  return `# 执行台账 · ${name}（${id}）

> 每次执行后由 \`node tools/flowctl.js runlog ${id} --ok|--warn|--fail [--files 产出] [--note 备注]\` 追加；产出文件归档于本工作空间 \`output/<日期>/\`。

| 时间 | 版本 | 结果 | 产出 | 备注 |
|---|---|---|---|---|
`;
}

/** 写台账（run 命令与 runlog 命令共用） */
function writeRunlog(reg, flow, result, files, note) {
  const line = `| ${localTs()} | ${flow.version || '—'} | ${result} | ${files || '—'} | ${note || ''} |\n`;
  const runsFile = path.join(workspacePath(flow), 'runs.md');
  if (!exists(runsFile)) writeText(runsFile, runsSkeleton(flow.id, flow.name));
  fs.appendFileSync(runsFile, line, 'utf8');
}

function cmdRunlog(opts) {
  const [id] = opts._;
  const reg = loadRegistry();
  const flow = getFlow(reg, id);
  const result = opts.ok ? '✅ 成功' : opts.warn ? '⚠️ 完成但有警告' : opts.fail ? '❌ 失败' : null;
  if (!result) throw new Error('用法：runlog <ID> --ok|--warn|--fail [--files F] [--note N]');
  writeRunlog(reg, flow, result, opts.files, opts.note);
  console.log(`✓ 已记录执行台账：${id} ${result}（版本 ${flow.version || '—'}）`);
}

function countRuns(flow) {
  const f = path.join(workspacePath(flow), 'runs.md');
  if (!exists(f)) return 0;
  const lines = readText(f).split(/\r?\n/).filter(l => /^\|/.test(l));
  return Math.max(0, lines.length - 2); // 扣除表头与分隔行
}

// ---------------------------------------------------------------- 前置知识：capture.json 骨架

function captureSkeleton(id, name) {  return {
    flow_id: id,
    name,
    version: null,
    captured_at: null,
    policy: {
      priority: ['role+name', 'text', 'data-testid', 'css', 'xpath'],
      description: '执行时按 priority 顺序依次尝试定位；优先使用语义化/文本等兼容性好的选择器；' +
        '结构复杂或文本易变的目标必须补存 xpath 兜底；全部失败 = 步骤失败，停止并报告卡在哪一步，绝不猜着继续。',
    },
    steps: [],
  };
}

// ---------------------------------------------------------------- 命令实现

function cmdInit(opts) {
  const name = opts._[0];
  if (!name) throw new Error('用法：init <流程名>');
  const reg = loadRegistry();
  const id = allocId(reg);
  const dirName = `${id}-${safeName(name)}`;
  const ws = path.join(WF_DIR, dirName);
  if (exists(ws)) throw new Error(`工作空间已存在：${ws}`);
  fs.mkdirSync(path.join(ws, 'versions'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'backups'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'output'), { recursive: true });

  // flow.md：以模板为骨架
  let flowMd = exists(TEMPLATE_FILE)
    ? readText(TEMPLATE_FILE)
    : `---\nid: ${id}\nname: ${name}\n---\n\n# 执行步骤\n`;
  flowMd = flowMd
    .replace(/^(id:).*$/m, `$1 ${id}`)
    .replace(/^(name:).*$/m, `$1 ${name}`)
    .replace(/^(created:).*$/m, `$1 ${localTs().slice(0, 10)}`)
    .replace(/^(updated:).*$/m, `$1 ${localTs().slice(0, 10)}`);
  writeText(path.join(ws, 'flow.md'), flowMd);
  atomicWriteJson(path.join(ws, 'capture.json'), captureSkeleton(id, name));
  writeText(path.join(ws, 'runs.md'), runsSkeleton(id, name));
  writeMeta(ws, { flow_id: id, working_baseline: null, versions: [] });

  const now = localTs();
  reg.flows[id] = {
    id, name,
    status: 'draft',
    enabled: true,
    version: null,
    workspace: path.join('workflows', dirName).replace(/\\/g, '/'),
    created_at: now,
    updated_at: now,
    confirmed_at: null,
    notes: opts.notes || (opts.url ? `system_url: ${opts.url}` : ''),
    backups: [],
  };
  saveRegistry(reg);
  console.log(`✓ 已创建流程 ${id}「${name}」（草稿）`);
  console.log(`  工作空间：${reg.flows[id].workspace}`);
  console.log(`  下一步：按模板填写 flow.md；陪跑时把每步定位写入 capture.json；完成后 snapshot ${id} -m "首版固化" --solidify`);
}

function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const meta = {};
  if (!m) return meta;
  for (const line of m[1].split(/\r?\n/)) {
    const km = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (km) meta[km[1].toLowerCase()] = km[2].trim();
  }
  return meta;
}

function cmdImport(opts) {
  const src = path.resolve(ROOT, opts._[0]);
  if (!exists(src)) throw new Error(`源档案不存在：${src}`);
  const raw = readText(src);
  const fm = parseFrontmatter(raw);
  const reg = loadRegistry();

  let id = fm.id && /^WF-\d{3}$/.test(fm.id) ? fm.id : null;
  if (id && reg.flows[id]) throw new Error(`ID ${id} 已被「${reg.flows[id].name}」占用，无法导入`);
  if (!id) id = allocId(reg);
  else {
    // 导入沿用了已有编号时，推进 next_id 防止后续 init 分配出重复 ID
    const num = Number(id.slice(3));
    if (num >= reg.next_id) reg.next_id = num + 1;
  }

  const name = fm.name || path.basename(src, '.md');
  const dirName = `${id}-${safeName(name)}`;
  const ws = path.join(WF_DIR, dirName);
  if (exists(ws)) throw new Error(`工作空间已存在：${ws}`);

  fs.mkdirSync(path.join(ws, 'versions'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'backups'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'output'), { recursive: true });
  writeText(path.join(ws, 'flow.md'), raw);           // 原样保留档案内容
  atomicWriteJson(path.join(ws, 'capture.json'), captureSkeleton(id, name));
  if (!exists(path.join(ws, 'runs.md'))) writeText(path.join(ws, 'runs.md'), runsSkeleton(id, name));
  writeMeta(ws, { flow_id: id, working_baseline: null, versions: [] });

  const confirmedDate = fm.confirmed ? (/^\d{4}-\d{2}-\d{2}/.exec(fm.confirmed) || [null])[0] : null;
  const solidified = !!confirmedDate;

  const meta = readMeta(ws);
  const v = doSnapshot(ws, meta, reg, reg.flows[id] = {
    id, name,
    status: solidified ? 'solidified' : 'draft',
    enabled: fm.enabled !== false,
    version: null,
    workspace: path.join('workflows', dirName).replace(/\\/g, '/'),
    created_at: `${fm.created || localTs().slice(0, 10)} 00:00:00`,
    updated_at: `${fm.updated || fm.created || localTs().slice(0, 10)} 00:00:00`,
    confirmed_at: solidified ? `${confirmedDate} 00:00:00` : null,
    notes: fm.notes || '',
    backups: [],
  }, '结构迁移：由扁平档案导入（内容原样保留）');

  // 原档案删除：其完整内容已存入 v1 版本快照（flow.md），无双份副本
  fs.unlinkSync(src);

  console.log(`✓ 已导入 ${id}「${name}」→ ${reg.flows[id].workspace}（${v}${solidified ? '，已固化' : '，草稿'}）`);
  console.log(`  原档案内容已存入 ${v}/flow.md 版本快照，原文件已移除`);
  console.log(`  提示：capture.json 目前是骨架，请补全每步固化定位后执行 snapshot ${id} -m "补充固化定位信息"`);
}

function cmdSnapshot(opts) {
  const [id] = opts._;
  const reg = loadRegistry();
  const flow = getFlow(reg, id);
  const ws = workspacePath(flow);
  const meta = readMeta(ws);
  const parent = meta.working_baseline;  // 显示"在哪个版本基础上修改"应取当前生效基线
  const v = doSnapshot(ws, meta, reg, flow, opts.m, { solidify: !!opts.solidify });
  console.log(`✓ ${flow.name}（${id}）已保存为${cnVersion(v)}`);
  console.log(`  修改说明：${opts.m || '（未说明）'}`);
  console.log(`  ${parent ? `（在 ${cnVersion(parent)} 基础上修改，历史版本原样保留）` : '（首次创建版本）'}`);
  if (opts.solidify) console.log('  状态：已固化，可被日常执行');
}

function cmdRestore(opts) {
  const [id, target] = opts._;
  if (!id || !target) throw new Error('用法：restore <ID> <版本> [--dry-run] [--discard]');
  if (!/^v\d+$/.test(target)) {
    // 安全：版本参数只接受 vN 格式，防止路径遍历（target 直接参与目录拼接）
    throw new Error(`版本格式非法：${target}（应为 v1、v2 这样的版本号）`);
  }
  const reg = loadRegistry();
  const flow = getFlow(reg, id);
  const ws = workspacePath(flow);
  const meta = readMeta(ws);
  const vd = versionDir(ws, target);
  if (!exists(vd) || !exists(path.join(vd, 'flow.md'))) {
    const avail = meta.versions.map(v => v.version).join(', ') || '（空）';
    throw new Error(`版本 ${target} 不存在。可用版本：${avail}`);
  }
  const needGuard = meta.working_baseline && workingDiffersFrom(ws, meta, meta.working_baseline);
  const discard = !!opts.discard;   // 丢弃待确认的修改（用户否决候选修改时使用，不进版本链）
  if (opts['dry-run']) {
    console.log(`[dry-run] ${flow.name}（${id}）将恢复到 ${cnVersion(target)}：`);
    console.log(`  - 覆盖工作副本 flow.md / capture.json / analyze.py / rules/（历史版本 ${target} 本身不受影响）`);
    console.log(`  - ${needGuard ? (discard ? '工作副本有待确认的修改 → 按要求【丢弃】，不进版本链' : `工作副本有待确认的修改 → 先自动保底快照为 v${latestVersionNo(meta) + 1}（若确定不要这次修改，可改用 --discard 直接丢弃）`) : '工作副本与当前版本一致 → 直接恢复，无需保底快照'}`);
    return;
  }
  let guardV = null;
  if (needGuard && !discard) {
    guardV = doSnapshot(ws, meta, reg, flow,
      `自动保底：恢复 ${cnVersion(target)} 前保存有待确认的工作副本修改`);
    console.log(`✓ 已自动保底快照 ${cnVersion(guardV)}（保证任何修改都可追溯）`);
  } else if (needGuard && discard) {
    console.log('ℹ 已按要求丢弃待确认的修改（不进版本链）');
  }
  fs.copyFileSync(path.join(vd, 'flow.md'), path.join(ws, 'flow.md'));
  const capSrc = path.join(vd, 'capture.json');
  if (exists(capSrc)) fs.copyFileSync(capSrc, path.join(ws, 'capture.json'));
  else { try { fs.unlinkSync(path.join(ws, 'capture.json')); } catch (_) {} }
  const analyzeSrc = path.join(vd, 'analyze.py');
  if (exists(analyzeSrc)) fs.copyFileSync(analyzeSrc, path.join(ws, 'analyze.py'));
  else { try { fs.unlinkSync(path.join(ws, 'analyze.py')); } catch (_) {} }
  const rulesSrc = path.join(vd, 'rules');
  if (isDir(rulesSrc)) copyDir(rulesSrc, path.join(ws, 'rules'));
  else { try { fs.rmSync(path.join(ws, 'rules'), { recursive: true }); } catch (_) {} }

  meta.working_baseline = target;
  writeMeta(ws, meta);
  flow.version = target;
  flow.updated_at = localTs();
  saveRegistry(reg);
  console.log(`✓ ${flow.name}（${id}）已恢复到 ${cnVersion(target)} 的样子并生效`);
  console.log(`  历史版本都还在，随时可用 restore ${id} v${latestVersionNo(meta)} 回到原来的最新版`);
}

/** 环境自检：Node/Python/Playwright/Chromium/可选依赖/终端编码 → 能力等级报告 */
function cmdCheckEnv() {
  const { spawnSync } = require('child_process');
  const rows = [];
  const cap = { meta: false, exec: false, browserBind: false, browserBin: false };

  // 1. Node.js
  const nm = /^v(\d+)\.(\d+)/.exec(process.version);
  const nodeOk = nm && Number(nm[1]) >= 16;
  rows.push([nodeOk ? '✅' : '❌', 'Node.js',
    `${process.version}（要求 ≥16；≥14.14 可跑，fs.rmSync 为下限 API）`]);
  if (nodeOk) cap.meta = true;

  // 2. Python
  const py = findPython();
  let pyVer = null;
  if (py) {
    const r = spawnSync(py, ['--version'], { encoding: 'utf8', timeout: 15000 });
    pyVer = (r.stdout || r.stderr || '').trim();
  }
  rows.push([py ? '✅' : '❌', 'Python',
    py ? `${pyVer || ''}（${py}；要求 ≥3.8；无 Python 时仅元数据管理可用）`
       : '未找到（已尝试 FLOW_PYTHON / python / python3 / py）']);
  if (py) cap.exec = true;

  // 3. Playwright 绑定（仅浏览器类流程需要；playwright 包无 __version__ 属性，用 importlib.metadata）
  let pwVer = null;
  if (py) {
    const r = spawnSync(py, ['-c',
      'from importlib.metadata import version; print(version("playwright"))'],
      { encoding: 'utf8', timeout: 60000 });
    pwVer = r.status === 0 ? r.stdout.trim() : null;
  }
  rows.push([pwVer ? '✅' : 'ℹ️', 'Playwright 绑定',
    pwVer ? `v${pwVer.replace(/^v/, '')}` : '未安装（仅浏览器类流程需要：pip install playwright）']);
  if (pwVer) cap.browserBind = true;

  // 4. Chromium 内核（绑定就绪才检测；确认可执行文件真实存在）
  let chromium = null;
  if (py && pwVer) {
    const r = spawnSync(py, ['-c',
      'from playwright.sync_api import sync_playwright; p=sync_playwright().start(); print(p.chromium.executable_path); p.stop()'],
      { encoding: 'utf8', timeout: 120000 });
    const p = r.status === 0 ? (r.stdout || '').trim().split(/\r?\n/).pop() : '';
    chromium = p && exists(p) ? p : null;
  }
  rows.push([chromium ? '✅' : 'ℹ️', 'Chromium 内核',
    chromium ? '已安装（浏览器类流程可用）'
             : '未安装（绑定居于此项时执行 playwright install chromium；内网用离线浏览器包）']);
  if (chromium) cap.browserBin = true;

  // 5. 可选依赖（缺失自动降级，只影响个别能力）
  for (const [mod, pkg, what] of [
    ['docx', 'python-docx', 'Word 报告增强（缺失时自动降级最小 OOXML，仍可打开）'],
    ['pypdf', 'pypdf', 'PDF 输入解析'],
  ]) {
    const r = py ? spawnSync(py, ['-c', `import ${mod}`], { encoding: 'utf8', timeout: 30000 }) : { status: 1 };
    rows.push([r.status === 0 ? '✅' : 'ℹ️', `可选依赖 ${pkg}`,
      r.status === 0 ? '已安装' : `未安装（${what}；需要时 pip install ${pkg}）`]);
  }

  // 6. Windows 控制台编码（GBK 下中文乱码）
  if (process.platform === 'win32') {
    const r = spawnSync('chcp', { encoding: 'utf8' });
    const m = /(\d+)\s*$/.exec((r.stdout || '').trim());
    const cp = m ? Number(m[1]) : null;
    rows.push([cp === 65001 ? '✅' : '⚠️', '控制台代码页',
      cp ? `${cp}（${cp === 65001 ? 'UTF-8，正常' : 'GBK，中文可能乱码：先执行 chcp 65001 或使用 Windows Terminal'}）`
         : '未检测到']);
  }

  console.log(`\n环境自检（skill ${versionText()}）：`);
  printTable(['状态', '项目', '说明'], rows);
  const level = !cap.meta ? '不满足最低要求（请安装 Node.js ≥16）'
    : !cap.exec ? '阶梯0：纯元数据环境（流程版本管理可用；执行类流程需 Python ≥3.8）'
    : !(cap.browserBind && cap.browserBin) ? '阶梯1：无浏览器环境（可跑纯分析/接口/内容抓取流程）'
    : '阶梯2：完整环境（全部能力可用）';
  console.log(`\n能力等级：${level}`);
  // 渐进式安装引导：按当前等级提示最小增量步骤
  if (!cap.meta) console.log('下一步：安装 Node.js ≥16 后重新运行 check-env');
  else if (!cap.exec) console.log('下一步（可选）：需要执行类流程时，安装 Python ≥3.8 并重跑 check-env（分析/http 步骤即用）');
  else if (!(cap.browserBind && cap.browserBin)) console.log('下一步（可选）：需要网页取数/下载流程时，pip install playwright 并 playwright install chromium（内网用离线浏览器包）');
  else {
    const missing = [];
    if (py) {
      if (spawnSync(py, ['-c', 'import docx'], { encoding: 'utf8', timeout: 30000 }).status !== 0) missing.push('python-docx（Word 报告增强）');
      if (spawnSync(py, ['-c', 'import pypdf'], { encoding: 'utf8', timeout: 30000 }).status !== 0) missing.push('pypdf（PDF 解析）');
    }
    console.log(missing.length ? '可选增强（按需安装，不装不影响现有流程）：' + missing.join('；') : '环境完备，无缺失可选依赖');
  }
  console.log('建议：随后执行 node tools/flowctl.js doctor 校验流程库完整性；分发时按 SKILL.md「迁移部署」节操作。');
}
function findPython() {
  // 探测可用的 Python 解释器（FLOW_PYTHON 环境变量优先）
  const { spawnSync } = require('child_process');
  const candidates = [];
  if (process.env.FLOW_PYTHON) candidates.push(process.env.FLOW_PYTHON);
  candidates.push('python', 'python3', 'py');
  for (const c of candidates) {
    const r = spawnSync(c, ['-c', 'print(1)'], { encoding: 'utf8', timeout: 15000 });
    if (r.status === 0) return c;
  }
  return null;
}

function cmdRun(opts) {
  const [id] = opts._;
  if (!id) throw new Error('用法：run <ID> [--headless true|false] [--timeout-min 30]');
  const reg = loadRegistry();
  const flow = getFlow(reg, id);
  if (flow.status !== 'solidified') throw new Error(`${flow.name}（${id}）尚未固化（当前：${flow.status === 'draft' ? '草稿' : '已归档'}），只有已固化流程可以一键执行`);
  if (!flow.enabled) throw new Error(`${flow.name}（${id}）已停用，先用 set ${id} --enable 开启`);
  const ws = workspacePath(flow);
  if (!exists(path.join(ws, 'capture.json'))) throw new Error(`工作副本缺 capture.json，无法执行`);

  const py = findPython();
  if (!py) throw new Error('未找到可用的 Python 解释器（已尝试 FLOW_PYTHON / python / python3 / py）');

  // 1. 调用执行器（run_capture.py），stdin 继承以便人工介入（manual_on）时用户按回车
  const { spawnSync } = require('child_process');
  const args = [path.join(__dirname, 'run_capture.py'), id, '--headless', opts.headless || 'true'];
  const timeoutMin = Number(opts['timeout-min']) || 30;
  const r = spawnSync(py, args, {
    encoding: 'utf8',
    timeout: timeoutMin * 60 * 1000,
    stdio: ['inherit', 'pipe', 'pipe'],
    maxBuffer: 10 * 1024 * 1024,
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);

  // 2. 解析执行结果（runs/latest.json）
  const latestFile = path.join(ws, 'runs', 'latest.json');
  let results = [];
  try { results = readJson(latestFile); } catch (_) {}
  const total = results.length;
  const failedSteps = results.filter(x => !x.ok);
  const ok = r.status === 0 && total > 0 && failedSteps.length === 0;

  // 3. 更新 registry.last_run + 自动写台账
  const now = localTs();
  flow.last_run = { at: now, ok, steps_total: total, steps_failed: failedSteps.length, version: flow.version };
  flow.updated_at = now;
  const downloads = [];
  let analysisFiles = [];
  for (const x of results) {
    if (x.download) downloads.push(x.download.file);
    if (x.analysis_file) analysisFiles.push(x.analysis_file);
  }
  const outDir = path.join(ws, 'output', localTs().slice(0, 10));
  const outFiles = exists(outDir) ? fs.readdirSync(outDir).map(n => path.join('output', localTs().slice(0, 10), n)) : [];
  if (ok) writeRunlog(reg, flow, '✅ 成功', outFiles.join('、'), `flowctl run 自动记录`);
  else {
    const f = failedSteps[0];
    writeRunlog(reg, flow, '❌ 失败', '', f ? `卡在步骤${f.no}「${f.title}」` : (r.error === 'ETIMEDOUT' ? `执行超时（>${timeoutMin} 分钟）` : '执行异常退出'));
  }
  saveRegistry(reg);

  // 4. 简报摘要（口语化）
  console.log(`\n──── 执行摘要 ────`);
  console.log(`流程：${flow.name}（编号 ${id}）｜ 版本：${cnVersion(flow.version)}`);
  console.log(`状态：${ok ? '✅ 全部成功' : `❌ 未完成（${failedSteps.length ? `卡在步骤${failedSteps[0].no}「${failedSteps[0].title}」` : '异常退出'}）`}`);
  console.log(`步骤：${total - failedSteps.length}/${total} 完成`);
  if (downloads.length) console.log(`下载：${downloads.length} 个文件`);
  if (outFiles.length) console.log(`归档：${outFiles.length} 个产出 → ${path.relative(ROOT, outDir)}`);
  const lastAnalysis = [...results].reverse().find(x => x.analyze);
  if (lastAnalysis) console.log(`分析：${lastAnalysis.analyze}`);
  console.log(`台账：已自动记录到 runs.md`);
  if (!ok) process.exitCode = 1;
}

function cmdBackup(opts) {
  const [id] = opts._;
  const reg = loadRegistry();
  const flow = getFlow(reg, id);
  const ws = workspacePath(flow);
  if (!exists(ws)) throw new Error(`工作空间不存在：${ws}`);
  const label = opts.label ? `-${safeName(opts.label)}` : '';
  const dest = path.join(ws, 'backups', `${fileTs()}-${flow.version || 'nov'}${label}`);
  if (exists(dest)) throw new Error(`备份目录已存在（备份 append-only）：${dest}`);
  // 只拷贝工作空间内容（排除 backups/ 自身，避免自包含递归）
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(ws)) {
    if (name === 'backups') continue;
    const srcItem = path.join(ws, name);
    if (isDir(srcItem)) copyDir(srcItem, path.join(dest, name));
    else fs.copyFileSync(srcItem, path.join(dest, name));
  }
  const size = dirSize(dest);
  const relPath = path.relative(ROOT, dest).replace(/\\/g, '/');
  flow.backups.push({ path: relPath, version: flow.version || null, created_at: localTs(), size });
  flow.updated_at = localTs();
  // 保留策略：--keep N（保留最近 N 份，清理更旧的）
  if (opts.keep) {
    const keep = Math.max(1, Number(opts.keep) || 10);
    const sorted = [...flow.backups].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
    const drop = sorted.slice(keep);
    let cleaned = 0;
    for (const b of drop) {
      const abs = path.join(ROOT, b.path);
      try {
        fs.rmSync(abs, { recursive: true, force: true });
        flow.backups = flow.backups.filter(x => x !== b);
        cleaned++;
      } catch (e) {
        console.log(`  ⚠ 旧备份清理失败（保留不动）：${b.path}（${String(e.message).slice(0, 80)}）`);
      }
    }
    if (cleaned) console.log(`✓ 保留策略：已清理 ${cleaned} 份旧备份（保留最近 ${keep} 份）`);
  }
  saveRegistry(reg);
  console.log(`✓ ${id}「${flow.name}」已备份：${relPath}（${humanSize(size)}，共 ${flow.backups.length} 份备份）`);
}

function fmtRow(cols, widths) {
  return cols.map((c, i) => (i === 0 ? padStart(c, widths[0]) : padEnd(c, widths[i]))).join('  ').trimEnd();
}
function printTable(header, rows) {
  const widths = header.map((h, i) => Math.max(strWidth(h), ...rows.map(r => strWidth(r[i] ?? ''))));
  console.log(fmtRow(header, widths));
  console.log(widths.map(w => '-'.repeat(w)).join('  '));
  for (const r of rows) console.log(fmtRow(r, widths));
}

function flowRow(f, withSolidified) {
  const backupCount = (f.backups || []).length;
  const lastRun = f.last_run ? `${f.last_run.ok ? '✅' : '❌'}${(f.last_run.at || '').slice(5, 10)}` : '—';
  const row = [
    f.id,
    f.name,
    f.version || '—',
    f.enabled ? '已开启' : '已停用',
    lastRun,
    f.workspace,
    (f.updated_at || '').slice(0, 10),
  ];
  if (withSolidified) {
    row.splice(5, 0, (f.confirmed_at || '').slice(0, 10) || '—');
    row.push(String(backupCount));
  } else {
    row.push(String(backupCount));
  }
  return row;
}

function cmdList(opts) {
  const reg = loadRegistry();
  const flows = Object.values(reg.flows);
  const solid = flows.filter(f => f.status === 'solidified');
  const drafts = flows.filter(f => f.status === 'draft');
  const archived = flows.filter(f => f.status === 'archived');

  const wantSolid = opts.all || opts.solidified || (!opts.draft && !opts.archived);
  const wantDraft = opts.all || opts.draft || (!opts.solidified && !opts.archived);
  const wantArchived = opts.all || opts.archived;

  if (wantSolid) {
    console.log(`\n■ 已固化流程（可以每天自动执行）：${solid.length} 个`);
    if (solid.length) printTable(
      ['编号', '流程名称', '当前版本', '开关', '上次执行', '确认日期', '所在位置', '最近更新', '备份数'],
      solid.map(f => flowRow(f, true)));
    else console.log('（暂无）');
  }
  if (wantDraft) {
    console.log(`\n■ 未固化流程（草稿，需确认产出后才能固化）：${drafts.length} 个`);
    if (drafts.length) printTable(
      ['编号', '流程名称', '当前版本', '开关', '上次执行', '所在位置', '最近更新', '备份数'],
      drafts.map(f => flowRow(f, false)));
    else console.log('（暂无）');
  }
  if (wantArchived) {
    console.log(`\n■ 已归档流程（不再执行）：${archived.length} 个`);
    if (archived.length) printTable(
      ['编号', '流程名称', '当前版本', '所在位置', '最近更新'],
      archived.map(f => [f.id, f.name, f.version || '—', f.workspace, (f.updated_at || '').slice(0, 10)]));
    else console.log('（暂无）');
  }
  console.log(`\n合计：已固化 ${solid.length} ｜ 草稿 ${drafts.length}${archived.length ? ` ｜ 已归档 ${archived.length}` : ''}。提示：对 AI 说"看看某个流程"即可查看该流程细节，无需记编号。`);
}

/** 提取 analyze.py 中指定函数的 docstring（展示给用户的分析说明） */
function extractDocstring(ws, funcName) {
  const f = path.join(ws, 'analyze.py');
  if (!exists(f)) return null;
  const text = readText(f);
  const re = new RegExp(`def\\s+${funcName}\\s*\\([^)]*\\)\\s*:\\s*(?:\\r?\\n\\s*)?\"\"\"([\\s\\S]*?)\"\"\"`);
  const m = re.exec(text);
  if (!m) return null;
  return m[1].trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean).join('；');
}

/** 动作类型的中文说明（面向用户的口语化表达） */
const ACTION_CN = {
  goto: '打开网页',
  click: '点击操作',
  extract: '抓取页面内容',
  analyze: '数据分析',
  save: '保存归档',
};

function cnVersion(v) {
  if (!v) return '（还没有版本）';
  const m = /^v(\d+)$/.exec(v);
  return m ? `第${m[1]}版` : v;
}

function cmdShow(opts) {
  const [id] = opts._;
  const reg = loadRegistry();
  const flow = getFlow(reg, id);
  const ws = workspacePath(flow);
  const meta = exists(path.join(ws, 'meta.json')) ? readMeta(ws) : { versions: [], working_baseline: null };
  console.log(`\n📌 ${flow.name}（编号 ${flow.id}）`);
  console.log(`  状态：${flow.status === 'solidified' ? '✅ 已固化，可以每天自动执行' : flow.status === 'draft' ? '📝 草稿（需确认产出后才能固化）' : '📦 已归档（不再执行）'}${flow.enabled ? '' : ' ｜ ⏸ 已停用'}`);
  console.log(`  当前版本：${cnVersion(flow.version)}`);
  // 候选修改状态提示（工作副本与生效版本存在差异 = 修改尚未确认固化）
  if (meta.working_baseline && workingDiffersFrom(ws, meta, meta.working_baseline)) {
    console.log(`  ⏳ 此流程有待确认的修改（试运行通过、用户确认后再保存为正式版本；不满意可 restore 丢弃）`);
  }
  console.log(`  所有文件都在这个文件夹里：${flow.workspace}`);
  console.log(`  建档：${flow.created_at} ｜ 最近更新：${flow.updated_at} ｜ 确认固化：${flow.confirmed_at || '未确认'}`);
  if (flow.notes) console.log(`  备注：${flow.notes}`);
  console.log(`\n  【版本历史】（共 ${meta.versions.length} 版，历史版本只增不改）：`);
  // 新→旧展示，当前生效的排最前标注
  const ordered = [...meta.versions].reverse();
  for (const v of ordered) {
    const mark = v.version === meta.working_baseline ? '  ← 当前生效' : '';
    const base = v.parent ? `（在 ${cnVersion(v.parent)} 基础上修改）` : '（首次创建）';
    console.log(`    ${cnVersion(v.version)}  ${v.created_at}${mark}`);
    console.log(`      ${v.message} ${base}`);
  }
  console.log(`\n  【历史备份】（共 ${(flow.backups || []).length} 份）：`);
  for (const b of flow.backups || []) {
    console.log(`    ${b.created_at}  ${b.path}（${humanSize(b.size || 0)}）`);
  }
  if (!(flow.backups || []).length) console.log('    暂无备份');
  // 步骤编排（含分析步骤的人类语言说明）
  const capFile = path.join(ws, 'capture.json');
  if (exists(capFile)) {
    const cap = readJson(capFile);
    const steps = cap.steps || [];
    console.log(`\n  【它是这样跑的】（共 ${steps.length} 步）：`);
    for (const s of steps) {
      const kind = ACTION_CN[s.action] || s.action;
      console.log(`    第${s.no}步  ${kind} ── ${s.title}`);
      if (s.action === 'analyze' && s.script) {
        const fn = s.script.split(':')[1] || '';
        const doc = extractDocstring(ws, fn);
        console.log(`        分析脚本: ${s.script}`);
        if (doc) console.log(`        做什么: ${doc}`);
        else console.log(`        做什么: （这个分析还没有写说明，建议补充）`);
      }
    }
  }
  const lastRunText = flow.last_run
    ? `上次执行：${flow.last_run.ok ? '✅ 成功' : '❌ 失败'} 于 ${(flow.last_run.at || '').slice(0, 16)}（第 ${cnVersion(flow.last_run.version)}，${flow.last_run.steps_total} 步）`
    : '上次执行：从未执行过';
  console.log(`\n  ${lastRunText}；累计 ${countRuns(flow)} 次（明细见 runs.md）；每次的成果文件在 output/ 文件夹`);
}

function cmdSet(opts) {
  const [id] = opts._;
  const reg = loadRegistry();
  const flow = getFlow(reg, id);
  const changed = [];
  if (opts.enable) { flow.enabled = true; changed.push('启用'); }
  if (opts.disable) { flow.enabled = false; changed.push('停用'); }
  if (opts.status) {
    if (!['draft', 'solidified', 'archived'].includes(opts.status)) {
      throw new Error('status 只能是 draft / solidified / archived');
    }
    if (opts.status === 'solidified' && !flow.confirmed_at) flow.confirmed_at = localTs();
    flow.status = opts.status;
    changed.push(`状态=${opts.status}`);
  }
  if (opts.notes !== undefined) { flow.notes = opts.notes; changed.push('备注'); }
  if (!changed.length) throw new Error('用法：set <ID> [--enable|--disable] [--status S] [--notes N]');
  flow.updated_at = localTs();
  saveRegistry(reg);
  console.log(`✓ ${id} 已更新：${changed.join('，')}`);
}

// ---------------------------------------------------------------- sync-index / doctor

function indexTable(rows, header) {
  const lines = [];
  lines.push('| ' + header.join(' | ') + ' |');
  lines.push('|' + header.map(() => '---').join('|') + '|');
  for (const r of rows) lines.push('| ' + r.join(' | ') + ' |');
  return lines.join('\n');
}

function cmdSyncIndex() {
  const reg = loadRegistry();
  const flows = Object.values(reg.flows);
  const solid = flows.filter(f => f.status === 'solidified');
  const drafts = flows.filter(f => f.status === 'draft');

  let text = exists(INDEX_FILE) ? readText(INDEX_FILE) :
    '# 流程总表（INDEX）\n\n> 本文件表格区由 `node tools/flowctl.js sync-index` 自动生成，勿手工改表格。\n\n';

  const solidBlock = solid.length
    ? indexTable(solid.map(f => [f.id, f.name, f.version || '—', f.enabled ? '已开启' : '已停用',
        (f.confirmed_at || '').slice(0, 10), f.workspace + '/', (f.backups || []).length + ' 份']),
      ['编号', '流程名称', '版本', '开关', '确认日期', '所在位置', '备份'])
    : '（暂无）';
  const draftBlock = drafts.length
    ? indexTable(drafts.map(f => [f.id, f.name, f.version || '—', f.enabled ? '已开启' : '已停用',
        (f.created_at || '').slice(0, 10), f.workspace + '/', '确认产出后固化']),
      ['编号', '流程名称', '版本', '开关', '创建日期', '所在位置', '待办'])
    : '（暂无）';
  const statBlock = [
    `- 已固化：${solid.length} ｜ 草稿：${drafts.length}`,
    `- 下一个可用 ID：**WF-${String(reg.next_id).padStart(3, '0')}**`,
    `- 最近更新：${localTs()}`,
  ].join('\n');

  const blocks = {
    solidified: solidBlock,
    draft: draftBlock,
    stats: statBlock,
  };
  for (const [key, content] of Object.entries(blocks)) {
    const re = new RegExp(`(<!--[\\s]*index:auto:${key}[\\s]*-->)[\\s\\S]*?(<!--[\\s]*index:auto:${key}:end[\\s]*-->)`);
    const blockText = `<!-- index:auto:${key} -->\n${content}\n<!-- index:auto:${key}:end -->`;
    if (re.test(text)) text = text.replace(re, blockText);
    else {
      text = text.trimEnd() + `\n\n${blockText}\n`;
    }
  }
  writeText(INDEX_FILE, text);
  console.log(`✓ INDEX.md 已与总表同步（固化 ${solid.length}，草稿 ${drafts.length}）`);
}

function cmdDoctor() {
  const problems = [], warnings = [];
  const reg = loadRegistry();
  const flows = Object.values(reg.flows);

  for (const f of flows) {
    const ws = workspacePath(f);
    if (!isDir(ws)) { problems.push(`${f.id}: 工作空间缺失 ${f.workspace}`); continue; }
    // 版本链
    let meta;
    try { meta = readMeta(ws); } catch (e) { problems.push(`${f.id}: ${e.message}`); continue; }
    const seen = new Set();
    for (const v of meta.versions) {
      if (seen.has(v.version)) problems.push(`${f.id}: 版本号重复 ${v.version}`);
      seen.add(v.version);
      const vd = versionDir(ws, v.version);
      if (!isDir(vd)) problems.push(`${f.id}: 版本目录缺失 ${v.version}`);
      else {
        if (!exists(path.join(vd, 'flow.md'))) problems.push(`${f.id}: ${v.version} 缺 flow.md`);
        if (!exists(path.join(vd, 'version.json'))) problems.push(`${f.id}: ${v.version} 缺 version.json`);
      }
    }
    if (f.version && !seen.has(f.version)) problems.push(`${f.id}: 总表版本 ${f.version} 不在版本链中`);
    if (meta.working_baseline && !seen.has(meta.working_baseline)) {
      problems.push(`${f.id}: working_baseline ${meta.working_baseline} 不在版本链中`);
    }
    if (!exists(path.join(ws, 'flow.md'))) problems.push(`${f.id}: 工作副本 flow.md 缺失`);
    const capFile = path.join(ws, 'capture.json');
    if (exists(capFile)) {
      try {
        const cap = readJson(capFile);
        if (!Array.isArray(cap.steps)) warnings.push(`${f.id}: capture.json 缺 steps 数组`);
      } catch (e) { problems.push(`${f.id}: capture.json 解析失败（${e.message.slice(0, 60)}）`); }
    }
    // analyze.py 语法校验（存在 Python 时 py_compile；语法错误在试运行前就暴露）
    const analyzeFile = path.join(ws, 'analyze.py');
    if (exists(analyzeFile)) {
      const py = findPython();
      if (py) {
        const { spawnSync } = require('child_process');
        const r = spawnSync(py, ['-m', 'py_compile', analyzeFile], { encoding: 'utf8', timeout: 30000 });
        if (r.status !== 0) {
          problems.push(`${f.id}: analyze.py 语法错误 → ${(r.stderr || '').split(/\r?\n/).filter(Boolean).slice(-1)[0] || '（详见 py_compile 输出）'}`);
        }
      } else {
        warnings.push(`${f.id}: 未检测到 Python，跳过 analyze.py 语法校验`);
      }
    }
    if (meta.working_baseline && workingDiffersFrom(ws, meta, meta.working_baseline)) {
      warnings.push(`${f.id}: 存在待确认的候选修改（试运行确认后应 snapshot 固化；若否决请 restore --discard 丢弃）`);
    }
    for (const b of f.backups || []) {
      if (!exists(path.join(ROOT, b.path))) problems.push(`${f.id}: 备份缺失 ${b.path}`);
    }
  }
  // 目录里存在但未登记的工作空间
  if (isDir(WF_DIR)) {
    for (const name of fs.readdirSync(WF_DIR)) {
      if (/^WF-\d{3}-/.test(name)) {
        const id = name.slice(0, 6);
        if (!reg.flows[id]) problems.push(`目录 ${name} 存在但总表未登记 ${id}`);
      }
    }
  }
  if (!exists(INDEX_FILE)) warnings.push('INDEX.md 不存在（运行 sync-index 生成）');

  console.log(`检查流程数：${flows.length}`);
  if (problems.length) {
    console.log(`\n✗ 发现 ${problems.length} 个问题：`);
    for (const p of problems) console.log(`  - ${p}`);
  }
  if (warnings.length) {
    console.log(`\n⚠ ${warnings.length} 个提醒：`);
    for (const w of warnings) console.log(`  - ${w}`);
  }
  if (!problems.length && !warnings.length) console.log('✓ 全部通过：总表、版本链、固化文件、备份一致');
  process.exitCode = problems.length ? 1 : 0;
}

// ---------------------------------------------------------------- 入口

const HELP = `flowctl — 工作流固化与版本管理（${versionText()}）

用法：node tools/flowctl.js <命令> [参数]

  check-env                                  环境自检（Node/Python/Playwright/Chromium/可选依赖 → 能力等级）
  init <流程名> [--url U] [--notes N]        新建流程（草稿）
  import <旧档案.md>                         迁移扁平旧档案到新结构
  snapshot <ID> -m "说明" [--solidify]       修改固化为新版本（历史版本永不被覆盖）
  switch <ID> <版本> [--dry-run]             切换到任意历史版本使用（版本之间自由切换，随时切回）
  restore <ID> <版本> [--dry-run] [--discard] 恢复指定版本为工作副本（必要时自动保底快照）
  run <ID> [--headless true|false] [--timeout-min 30]  一键执行：按当前版本跑流程+自动记台账
  backup <ID> [--label L] [--keep N]         全量备份（--keep N 保留最近 N 份，自动清理更旧的）
  list [--all|--solidified|--draft]          分区列出固化/未固化流程
  show <ID>                                  流程详情（版本链、备份）
  set <ID> [--enable|--disable] [--status S] [--notes N]
  runlog <ID> --ok|--warn|--fail [--files F] [--note N]   记录一次执行到流程工作空间 runs.md
  sync-index                                 由总表刷新 INDEX.md 表格区
  doctor                                     一致性校验
  check-env                                  环境自检（分发部署第一步）
  help                                       显示本帮助`;

function parseArgs(argv) {
  const cmd = argv[0] || 'help';
  const rest = argv.slice(1);
  const opts = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = rest[i + 1];
      if (next === undefined || next.startsWith('--')) opts[key] = true;
      else { opts[key] = next; i++; }
    } else if (/^-[a-zA-Z]$/.test(a)) {
      const key = a.slice(1);
      const next = rest[i + 1];
      if (next === undefined || next.startsWith('-')) opts[key] = true;
      else { opts[key] = next; i++; }
    } else opts._.push(a);
  }
  return { cmd, opts };
}

function main() {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  switch (cmd) {
    case 'init': return cmdInit(opts);
    case 'import': return cmdImport(opts);
    case 'snapshot': return cmdSnapshot(opts);
    case 'restore': return cmdRestore(opts);
    case 'switch': return cmdRestore(opts);   // 用户视角的"版本切换"，与 restore 等价
    case 'backup': return cmdBackup(opts);
    case 'list': return cmdList(opts);
    case 'show': return cmdShow(opts);
    case 'set': return cmdSet(opts);
    case 'run': return cmdRun(opts);
    case 'runlog': return cmdRunlog(opts);
    case 'sync-index': return cmdSyncIndex();
    case 'check-env': return cmdCheckEnv();
    case 'doctor': return cmdDoctor();
    case 'help': case '--help': case '-h': console.log(HELP); return;
    default:
      console.log(HELP);
      throw new Error(`未知命令：${cmd}`);
  }
}

try {
  main();
} catch (e) {
  console.error(`✗ 错误：${e.message}`);
  process.exit(1);
}

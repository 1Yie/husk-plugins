import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const PLUGINS_DIR = 'plugins';
export const PAGES_BASE_URL =
	process.env.PAGES_BASE_URL?.replace(/\/+$/, '') ||
	'https://1yie.github.io/husk-plugins';
export const MAX_PLUGINS = 100;
export const MAX_FILES = 32;
export const MAX_SETTINGS = 16;
export const MAX_SETTING_VALUE_BYTES = 1024;
export const MAX_MANIFEST_BYTES = 65536;
export const MAX_EXPANDED_BYTES = 65536;
export const MAX_CATALOG_BYTES = 1024 * 1024;
export const MAX_WASM_BYTES = 8 * 1024 * 1024;
const MAX_MCP_SERVERS = 8;
const MAX_WASM_HOOKS = 16;
const MAX_ARGS = 32;
const MAX_REQUIRED_ENV = 16;

const VALID_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const VALID_PLUGIN_ID_RE = /^[a-z0-9_-]{1,64}$/;
const VALID_WASM_FILE_RE = /^[A-Za-z0-9_-]+\.wasm$/;
const VALID_VERSION_SEG_RE = /^[A-Za-z0-9._-]+$/;
const VALID_SHA256_RE = /^[0-9a-f]{64}$/;
const HOOK_EVENTS = new Set([
	'on_user_input',
	'before_tool_execute',
	'after_tool_execute',
	'on_state_transition',
	'on_response',
]);
const VALID_SKILL_RE = /^skills\/([A-Za-z0-9_-]{1,64})\/SKILL\.md$/;
const VALID_AGENT_RE = /^agents\/([A-Za-z0-9_-]{1,64})\.md$/;
const HTTPS_FIELDS = [
	'homepage',
	'website',
	'icon',
	'avatar',
	'logo',
	'image',
	'preview',
	'banner',
];
const STRING_FIELDS = ['category', 'overview', 'summary', 'author', 'description'];

const encoder = new TextEncoder();
const byteLen = (text) => encoder.encode(text).length;

function isPlainObject(v) {
	return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function assertHttpsUrl(value, field, label) {
	if (value === undefined) return;
	if (typeof value !== 'string' || !value.trim()) {
		throw new Error(`${label}: ${field} 必须是非空 HTTPS URL`);
	}
	let parsed;
	try {
		parsed = new URL(value.trim());
	} catch {
		throw new Error(`${label}: ${field} 不是合法 URL (${value})`);
	}
	if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
		throw new Error(`${label}: ${field} 必须是不含凭据的 HTTPS URL`);
	}
}

function splitFrontmatterBody(raw) {
	const match = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/);
	return match ? match[1] : raw;
}

function renderTemplate(body, settings, label, state) {
	let text = '';
	let tail = body;
	while (true) {
		const open = tail.indexOf('{{settings.');
		if (open < 0) break;
		const head = tail.slice(0, open);
		const afterOpen = tail.slice(open + '{{settings.'.length);
		const close = afterOpen.indexOf('}}');
		if (close < 0) {
			throw new Error(`${label}: 存在未闭合的 {{settings. 引用`);
		}
		const key = afterOpen.slice(0, close);
		if (!Object.prototype.hasOwnProperty.call(settings, key)) {
			throw new Error(`${label}: 配置引用 {{settings.${key}}} 不存在`);
		}
		text += head + settings[key];
		if (byteLen(text) > state.remaining) {
			throw new Error(`${label}: 模板展开后内容超过 64 KiB`);
		}
		tail = afterOpen.slice(close + 2);
	}
	text += tail;
	const used = byteLen(text);
	if (used > state.remaining) {
		throw new Error(`${label}: 模板展开后内容超过 64 KiB`);
	}
	state.remaining -= used;
	return text;
}

function walkPluginFiles(rootDir, currentDir = rootDir, out = []) {
	for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
		if (entry.name === '.DS_Store') continue;
		const full = path.join(currentDir, entry.name);
		const rel = path.relative(rootDir, full).split(path.sep).join('/');
		const stat = fs.lstatSync(full);
		if (stat.isSymbolicLink()) {
			throw new Error(`插件目录不允许符号链接: ${rel}`);
		}
		if (stat.isDirectory()) {
			walkPluginFiles(rootDir, full, out);
		} else if (stat.isFile()) {
			out.push({ rel, full });
		}
	}
	return out;
}

export function validatePluginDir(dirName, dirPath, artifactsOut = []) {
	const label = `plugins/${dirName}`;
	if (!VALID_PLUGIN_ID_RE.test(dirName)) {
		throw new Error(`${label}: 目录名必须为 1-64 位小写字母、数字、_ 或 -`);
	}
	const dirStat = fs.lstatSync(dirPath);
	if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
		throw new Error(`${label}: 必须是普通目录`);
	}

	const entries = walkPluginFiles(dirPath).sort((a, b) =>
		a.rel.localeCompare(b.rel)
	);
	const manifestEntry = entries.find((e) => e.rel === 'manifest.json');
	if (!manifestEntry) {
		throw new Error(`${label}: 缺少 manifest.json`);
	}

	let manifest;
	try {
		manifest = JSON.parse(fs.readFileSync(manifestEntry.full, 'utf8'));
	} catch (err) {
		throw new Error(`${label}: manifest.json 不是合法 JSON (${err.message})`);
	}

	if (!isPlainObject(manifest)) {
		throw new Error(`${label}: manifest.json 必须是 JSON 对象`);
	}
	if (manifest.id !== dirName) {
		throw new Error(`${label}: manifest.id (${manifest.id}) 必须与目录名一致`);
	}
	if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
		throw new Error(`${label}: name 必须是非空字符串`);
	}
	if (manifest.version !== undefined && (typeof manifest.version !== 'string' || !manifest.version.trim())) {
		throw new Error(`${label}: version 必须是非空字符串`);
	}
	if (manifest.kind === 'mcp' || (manifest.entry != null && manifest.kind !== 'wasm')) {
		throw new Error(`${label}: 插件目录不接受 MCP 服务或非 wasm 入口`);
	}
	if (
		manifest.schemaVersion !== undefined &&
		![1, 2, 3].includes(manifest.schemaVersion)
	) {
		throw new Error(`${label}: 不支持的 schemaVersion (${manifest.schemaVersion})`);
	}
	if (manifest.files !== undefined) {
		throw new Error(`${label}: 源文件 manifest.json 不得预嵌 files，请放入 skills/ 或 agents/`);
	}

	for (const field of STRING_FIELDS) {
		if (manifest[field] !== undefined && typeof manifest[field] !== 'string') {
			throw new Error(`${label}: ${field} 必须是字符串`);
		}
	}
	for (const field of HTTPS_FIELDS) {
		assertHttpsUrl(manifest[field], field, label);
	}

	const settings = {};
	if (manifest.settings !== undefined) {
		if (!isPlainObject(manifest.settings)) {
			throw new Error(`${label}: settings 必须是纯文本键值对象`);
		}
		const pairs = Object.entries(manifest.settings);
		if (pairs.length > MAX_SETTINGS) {
			throw new Error(`${label}: settings 最多 ${MAX_SETTINGS} 项`);
		}
		for (const [k, v] of pairs) {
			if (!VALID_NAME_RE.test(k)) {
				throw new Error(`${label}: settings 键名无效 (${k})`);
			}
			if (typeof v !== 'string') {
				throw new Error(`${label}: settings.${k} 必须是文本`);
			}
			if (byteLen(v) > MAX_SETTING_VALUE_BYTES) {
				throw new Error(`${label}: settings.${k} 超过 1024 字节`);
			}
			settings[k] = v;
		}
	}

	const files = {};
	const markdownPaths = [];
	const wasmPaths = [];
	for (const { rel, full } of entries) {
		if (rel === 'manifest.json' || rel === 'README.md') continue;
		if (VALID_SKILL_RE.test(rel) || VALID_AGENT_RE.test(rel)) {
			markdownPaths.push({ rel, full });
		} else if (VALID_WASM_FILE_RE.test(rel)) {
			wasmPaths.push({ rel, full });
		} else {
			throw new Error(
				`${label}: 不支持的文件路径 ${rel}（仅允许 manifest.json、README.md、skills/<id>/SKILL.md、agents/<id>.md 或根目录单个 *.wasm）`
			);
		}
	}

	if (wasmPaths.length > 1) {
		throw new Error(`${label}: 插件目录最多包含 1 个根目录 .wasm 文件`);
	}
	if (markdownPaths.length > MAX_FILES) {
		throw new Error(`${label}: Markdown 文件最多 ${MAX_FILES} 个`);
	}

	const schemaVersion = manifest.schemaVersion ?? 2;
	if (markdownPaths.length > 0 && ![2, 3].includes(schemaVersion)) {
		throw new Error(`${label}: 包含 skills/agents 文件时 schemaVersion 必须为 2 或 3`);
	}
	let bundledWasm;
	if (wasmPaths.length === 1) {
		if (schemaVersion !== 3 || manifest.kind !== 'wasm') {
			throw new Error(`${label}: 包含 .wasm 文件时须设置 schemaVersion: 3 且 kind: "wasm"`);
		}
		if (manifest.artifacts?.wasm !== undefined) {
			throw new Error(`${label}: 已提交 .wasm 文件，请勿在 manifest.json 手写 artifacts.wasm`);
		}
		if (!manifest.version || !VALID_VERSION_SEG_RE.test(manifest.version)) {
			throw new Error(`${label}: 包含 .wasm 文件时必须填写合法 version（字母、数字、._-）`);
		}
		const target = wasmPaths[0];
		const bytes = fs.readFileSync(target.full);
		if (bytes.byteLength <= 0 || bytes.byteLength > MAX_WASM_BYTES) {
			throw new Error(`${label}: ${target.rel} 大小须在 1 字节至 8 MiB 之间`);
		}
		const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
		const relOut = `artifacts/${dirName}/${manifest.version}/${target.rel}`;
		bundledWasm = {
			path: target.rel,
			url: `${PAGES_BASE_URL}/${relOut}`,
			sha256,
			size: bytes.byteLength,
		};
		artifactsOut.push({ src: target.full, relOut });
	}

	if (schemaVersion === 3) {
		validateSchemaV3Fields(manifest, label, wasmPaths.length > 0);
	}

	const state = { remaining: MAX_EXPANDED_BYTES };
	const commandNames = new Set();

	const caps = manifest.capabilities;
	if (caps !== undefined) {
		if (!isPlainObject(caps)) {
			throw new Error(`${label}: capabilities 必须是对象`);
		}
		if (caps.commands !== undefined) {
			if (!Array.isArray(caps.commands)) {
				throw new Error(`${label}: capabilities.commands 必须是数组`);
			}
			for (const cmd of caps.commands) {
				if (
					!isPlainObject(cmd) ||
					typeof cmd.name !== 'string' ||
					!VALID_NAME_RE.test(cmd.name) ||
					typeof cmd.action !== 'string'
				) {
					throw new Error(`${label}: 无效的命令声明`);
				}
				if (commandNames.has(cmd.name)) {
					throw new Error(`${label}: 命令名称重复 (${cmd.name})`);
				}
				commandNames.add(cmd.name);
				if ([2, 3].includes(schemaVersion) && cmd.action.startsWith('prompt:')) {
					renderTemplate(
						cmd.action.slice('prompt:'.length),
						settings,
						`${label} command:${cmd.name}`,
						state
					);
				}
			}
		}
	}

	for (const { rel, full } of markdownPaths) {
		const raw = fs.readFileSync(full, 'utf8');
		const body = splitFrontmatterBody(raw);
		const rendered = renderTemplate(body, settings, `${label}/${rel}`, state);
		if (!rendered.trim()) {
			throw new Error(`${label}/${rel}: 内容为空`);
		}
		const skillMatch = rel.match(VALID_SKILL_RE);
		if (skillMatch) {
			const cmdName = skillMatch[1];
			if (commandNames.has(cmdName)) {
				throw new Error(`${label}: 技能 ${cmdName} 与已有命令重名`);
			}
			commandNames.add(cmdName);
		}
		const agentMatch = rel.match(VALID_AGENT_RE);
		if (agentMatch) {
			const cmdName = `agent-${agentMatch[1]}`;
			if (commandNames.has(cmdName)) {
				throw new Error(`${label}: 子代理 ${cmdName} 与已有命令重名`);
			}
			commandNames.add(cmdName);
		}
		files[rel] = raw;
	}

	const packed = {
		...manifest,
		...(markdownPaths.length > 0 ? { schemaVersion, files } : {}),
		...(bundledWasm
			? {
					schemaVersion: 3,
					artifacts: { ...(manifest.artifacts ?? {}), wasm: bundledWasm },
				}
			: {}),
	};

	const packedBytes = byteLen(JSON.stringify(packed));
	if (packedBytes > MAX_MANIFEST_BYTES) {
		throw new Error(`${label}: 打包后 JSON 为 ${packedBytes} 字节，超过 64 KiB 上限`);
	}

	return packed;
}

function isStrictHttps(raw, allowQuery = false) {
	if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) return false;
	try {
		const u = new URL(raw.trim());
		if (u.protocol !== 'https:' || u.username || u.password || !u.hostname) return false;
		if (!allowQuery && (u.search || u.hash)) return false;
		return true;
	} catch {
		return false;
	}
}

function validateSchemaV3Fields(manifest, label, hasBundledWasm = false) {
	let hasWasmArtifact = hasBundledWasm;
	if (manifest.artifacts !== undefined) {
		if (!isPlainObject(manifest.artifacts)) {
			throw new Error(`${label}: artifacts 必须是对象`);
		}
		for (const key of Object.keys(manifest.artifacts)) {
			if (key !== 'wasm') throw new Error(`${label}: 不支持的制品类型 ${key}`);
		}
		if (manifest.artifacts.wasm !== undefined) {
			const w = manifest.artifacts.wasm;
			if (
				!isPlainObject(w) ||
				typeof w.path !== 'string' ||
				!VALID_WASM_FILE_RE.test(w.path) ||
				!isStrictHttps(w.url, false) ||
				typeof w.sha256 !== 'string' ||
				!VALID_SHA256_RE.test(w.sha256) ||
				!Number.isInteger(w.size) ||
				w.size <= 0 ||
				w.size > MAX_WASM_BYTES
			) {
				throw new Error(`${label}: 无效的 artifacts.wasm 声明`);
			}
			if (manifest.kind !== 'wasm') {
				throw new Error(`${label}: 包含 WASM 制品时 kind 必须为 wasm`);
			}
			hasWasmArtifact = true;
		}
	}
	if (manifest.wasmHooks !== undefined) {
		if (!Array.isArray(manifest.wasmHooks) || manifest.wasmHooks.length > MAX_WASM_HOOKS) {
			throw new Error(`${label}: wasmHooks 必须是数组且不超过 ${MAX_WASM_HOOKS} 项`);
		}
		if (manifest.wasmHooks.length > 0 && (manifest.kind !== 'wasm' || (!hasWasmArtifact && !manifest.entry))) {
			throw new Error(`${label}: wasmHooks 需要 kind=wasm 并提供模块`);
		}
		for (const h of manifest.wasmHooks) {
			if (!isPlainObject(h) || typeof h.event !== 'string' || !HOOK_EVENTS.has(h.event)) {
				throw new Error(`${label}: 无效的 wasmHooks 事件`);
			}
			if (h.timeoutMs !== undefined && (!Number.isInteger(h.timeoutMs) || h.timeoutMs < 50 || h.timeoutMs > 5000)) {
				throw new Error(`${label}: wasmHooks.timeoutMs 须在 50 至 5000 之间`);
			}
		}
	}
	if (manifest.mcpServers !== undefined) {
		if (!Array.isArray(manifest.mcpServers) || manifest.mcpServers.length > MAX_MCP_SERVERS) {
			throw new Error(`${label}: mcpServers 必须是数组且不超过 ${MAX_MCP_SERVERS} 项`);
		}
		const seen = new Set();
		for (const s of manifest.mcpServers) {
			if (!isPlainObject(s)) throw new Error(`${label}: 无效的 mcpServers 项`);
			if ('headers' in s || 'env' in s || 'oauth' in s) {
				throw new Error(`${label}: mcpServers 不能内嵌凭据、请求头或环境变量值`);
			}
			if (typeof s.id !== 'string' || !VALID_PLUGIN_ID_RE.test(s.id) || s.id.includes('__') || s.id.endsWith('_')) {
				throw new Error(`${label}: 无效的 mcpServers id (${s.id})`);
			}
			if (seen.has(s.id)) throw new Error(`${label}: mcpServers id 重复 (${s.id})`);
			seen.add(s.id);
			if (typeof s.name !== 'string' || !s.name.trim()) {
				throw new Error(`${label}: mcpServers.${s.id} 缺少名称`);
			}
			if (s.transport === 'http') {
				if ('command' in s || 'args' in s || 'requiredEnv' in s || !isStrictHttps(s.url, false)) {
					throw new Error(`${label}: mcpServers.${s.id} 远程 HTTP 配置无效`);
				}
			} else if (s.transport === 'stdio') {
				if ('url' in s || typeof s.command !== 'string' || !s.command.trim()) {
					throw new Error(`${label}: mcpServers.${s.id} 本地 stdio 配置无效`);
				}
				if (s.args !== undefined && (!Array.isArray(s.args) || s.args.length > MAX_ARGS || s.args.some((a) => typeof a !== 'string'))) {
					throw new Error(`${label}: mcpServers.${s.id} args 无效`);
				}
				if (s.requiredEnv !== undefined && (!Array.isArray(s.requiredEnv) || s.requiredEnv.length > MAX_REQUIRED_ENV || s.requiredEnv.some((e) => typeof e !== 'string' || !VALID_NAME_RE.test(e)))) {
					throw new Error(`${label}: mcpServers.${s.id} requiredEnv 无效`);
				}
			} else {
				throw new Error(`${label}: mcpServers.${s.id} transport 仅支持 http 或 stdio`);
			}
		}
	}
}

function compareSemver(a, b) {
	const parse = (v) => {
		const m = String(v).trim().match(/^(\d+)\.(\d+)\.(\d+)/);
		return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
	};
	const pa = parse(a);
	const pb = parse(b);
	if (!pa || !pb) return null;
	for (let i = 0; i < 3; i++) {
		if (pa[i] !== pb[i]) return pa[i] - pb[i];
	}
	return 0;
}

function checkVersionAgainstBase(rootDir, baseRef, plugins) {
	let changedRaw = '';
	try {
		changedRaw = execFileSync(
			'git',
			['diff', '--name-only', `${baseRef}...HEAD`, '--', `${PLUGINS_DIR}/`],
			{ cwd: rootDir, encoding: 'utf8' }
		);
	} catch {
		return;
	}
	const changedIds = new Set(
		changedRaw
			.split('\n')
			.map((line) => line.trim())
			.filter(Boolean)
			.map((line) => line.split('/')[1])
			.filter(Boolean)
	);
	const byId = new Map(plugins.map((p) => [p.id, p]));
	for (const id of changedIds) {
		const current = byId.get(id);
		if (!current) continue;
		let baseManifestText;
		try {
			baseManifestText = execFileSync(
				'git',
				['show', `${baseRef}:${PLUGINS_DIR}/${id}/manifest.json`],
				{ cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
			);
		} catch {
			// New plugin in this PR.
			continue;
		}
		const baseManifest = JSON.parse(baseManifestText);
		const oldVer = baseManifest.version ?? '0.0.0';
		const newVer = current.version ?? '0.0.0';
		const cmp = compareSemver(newVer, oldVer);
		if (cmp === null) {
			if (newVer === oldVer) {
				throw new Error(`plugins/${id}: 已修改内容，请提升 version（当前仍为 ${newVer}）`);
			}
		} else if (cmp <= 0) {
			throw new Error(`plugins/${id}: 已修改内容，version 必须高于 ${oldVer}（当前为 ${newVer}）`);
		}
	}
}

export function loadAndValidateCatalog(rootDir, options = {}) {
	const pluginsRoot = path.join(rootDir, PLUGINS_DIR);
	if (!fs.existsSync(pluginsRoot)) {
		throw new Error(`缺少 ${PLUGINS_DIR}/ 目录`);
	}
	const dirEntries = fs
		.readdirSync(pluginsRoot, { withFileTypes: true })
		.filter((e) => e.name !== '.DS_Store')
		.sort((a, b) => a.name.localeCompare(b.name));

	const seen = new Set();
	const plugins = [];
	const artifactCopies = [];
	for (const entry of dirEntries) {
		const packed = validatePluginDir(
			entry.name,
			path.join(pluginsRoot, entry.name),
			artifactCopies
		);
		if (seen.has(packed.id)) {
			throw new Error(`目录中存在重复插件 ID: ${packed.id}`);
		}
		seen.add(packed.id);
		plugins.push(packed);
	}

	if (plugins.length > MAX_PLUGINS) {
		throw new Error(`插件总数 ${plugins.length} 超过上限 ${MAX_PLUGINS}`);
	}

	if (options.baseRef) {
		checkVersionAgainstBase(rootDir, options.baseRef, plugins);
	}

	const catalog = {
		schemaVersion: 1,
		generatedAt: options.generatedAt ?? new Date().toISOString(),
		plugins,
	};
	const json = JSON.stringify(catalog, null, 2) + '\n';
	const totalBytes = byteLen(json);
	if (totalBytes > MAX_CATALOG_BYTES) {
		throw new Error(`生成的 plugins.json 为 ${totalBytes} 字节，超过 1 MiB 上限`);
	}
	return { catalog, json, totalBytes, artifactCopies };
}

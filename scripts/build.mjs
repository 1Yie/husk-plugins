import fs from 'node:fs';
import path from 'node:path';
import { loadAndValidateCatalog } from './lib.mjs';

const rootDir = process.cwd();
const outDir = path.join(rootDir, 'dist');
const { catalog, json, totalBytes, artifactCopies } =
	loadAndValidateCatalog(rootDir);

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
for (const { src, relOut } of artifactCopies) {
	const dest = path.join(outDir, relOut);
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.copyFileSync(src, dest);
}
fs.writeFileSync(path.join(outDir, 'plugins.json'), json, 'utf8');
fs.writeFileSync(path.join(outDir, '.nojekyll'), '', 'utf8');

const rows = catalog.plugins
	.map(
		(p) =>
			`<li><strong>${escapeHtml(p.name)}</strong> <code>${escapeHtml(p.id)}</code> v${escapeHtml(p.version ?? '1.0.0')}${p.description ? `<p>${escapeHtml(p.description)}</p>` : ''}</li>`
	)
	.join('\n');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Husk 插件目录</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 720px; margin: 48px auto; padding: 0 20px; line-height: 1.6; color: #18181b; }
    code { background: #f4f4f5; padding: 2px 6px; border-radius: 6px; font-size: 0.9em; }
    ul { padding-left: 20px; }
    li { margin-bottom: 14px; }
    li p { margin: 4px 0 0; color: #52525b; }
    a { color: #18181b; }
  </style>
</head>
<body>
  <h1>Husk 插件目录</h1>
  <p>静态目录 JSON：<a href="./plugins.json"><code>./plugins.json</code></a>（共 ${catalog.plugins.length} 个插件，${totalBytes} 字节）</p>
  <p>投稿与审核：<a href="https://github.com/1Yie/husk-plugins">1Yie/husk-plugins</a></p>
  <h2>已收录插件</h2>
  <ul>
    ${rows}
  </ul>
</body>
</html>
`;

fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf8');
console.log(
	`构建完成：dist/plugins.json（${catalog.plugins.length} 个插件，${totalBytes} 字节）`
);

function escapeHtml(text) {
	return String(text)
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}

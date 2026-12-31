import { loadAndValidateCatalog } from './lib.mjs';

const args = process.argv.slice(2);
const baseIdx = args.indexOf('--base');
const baseRef =
	baseIdx >= 0 && args[baseIdx + 1]
		? args[baseIdx + 1]
		: process.env.BASE_REF || undefined;

const { catalog, totalBytes } = loadAndValidateCatalog(process.cwd(), {
	baseRef,
});

console.log(
	`校验通过：${catalog.plugins.length} 个插件，目录大小 ${totalBytes} 字节`
);

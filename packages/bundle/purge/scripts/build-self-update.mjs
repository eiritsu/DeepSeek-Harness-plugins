/**
 * Bundle `@deepseek-ai/dsh-util-community-update` into a browser-safe CJS fragment
 * between `DSH_PURGE_SELF_UPDATE` markers inside `client.js`.
 *
 * Usage: node scripts/build-self-update.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Rolldown } from "tsdown";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const clientPath = join(root, "client.js");
const entryPath = resolve(root, "..", "..", "util", "community-update", "src", "index.ts");

const BEGIN = "/* __DSH_PURGE_SELF_UPDATE_BEGIN__ */";
const END = "/* __DSH_PURGE_SELF_UPDATE_END__ */";

const bundle = await Rolldown.rolldown({
  input: entryPath,
  external: ["react", "@deepseek-ai/dsh-client-ui-primitives"],
  platform: "browser",
  transform: {
    jsx: {
      runtime: "classic",
      pragma: "React.createElement",
      pragmaFrag: "React.Fragment",
    },
  },
});

let compiledCode = "";
try {
  const { output } = await bundle.generate({ format: "cjs", exports: "named" });
  compiledCode = output[0]?.code ?? "";
} finally {
  await bundle.close();
}

if (!compiledCode) {
  throw new Error("failed to compile community-update bundle for dsh-purge");
}

const indented = compiledCode
  .trimEnd()
  .split("\n")
  .map((line) => (line.length > 0 ? `\t\t\t${line}` : ""))
  .join("\n");

const fragment = `${BEGIN}
		// 内嵌 Release 自更新模块（源码在 packages/util/community-update）
		const __dshPurgeSelfUpdate = (() => {
			var React = require("react");
			var module = { exports: {} };
			var exports = module.exports;
${indented}
			return module.exports;
		})();
${END}`;

let client = readFileSync(clientPath, "utf8");
if (!client.includes(BEGIN) || !client.includes(END)) {
  throw new Error("client.js missing self-update markers");
}
const beginAt = client.indexOf(BEGIN);
const endAt = client.indexOf(END);
if (beginAt < 0 || endAt < 0 || endAt < beginAt) {
  throw new Error("self-update markers out of order");
}
client = client.slice(0, beginAt) + fragment + client.slice(endAt + END.length);
writeFileSync(clientPath, client);
console.log(`embedded self-update into client.js (${Buffer.byteLength(fragment)} bytes)`);

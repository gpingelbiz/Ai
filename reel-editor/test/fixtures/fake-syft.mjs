// Stand-in for `syft scan dir:<stage> ... -o syft-json=<a> -o spdx-json=<b>` so release tests never need the real
// tool (it lives only on the build Mac). Lists every installed node_modules package root with its declared licence,
// the same shape the real Syft 1.57 javascript-package-cataloger writes.
import fs from "node:fs";
import path from "node:path";

export function packageRoots(stage) {
  const found = [];
  const visit = (dir, rel) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const names = entry.name.startsWith("@") ? fs.readdirSync(path.join(dir, entry.name)).map((n) => `${entry.name}/${n}`) : [entry.name];
      for (const name of names) {
        const root = path.join(dir, name), file = path.join(root, "package.json");
        if (fs.existsSync(file)) found.push({ rel: `${rel}/${name}/package.json`, data: JSON.parse(fs.readFileSync(file, "utf8")) });
        visit(path.join(root, "node_modules"), `${rel}/${name}/node_modules`);
      }
    }
  };
  visit(path.join(stage, "node_modules"), "node_modules");
  return found.filter((p) => p.data.name && p.data.version);
}

export function fakeSyft(args, { hide = [] } = {}) {
  const stage = args.find((a) => a.startsWith("dir:")).slice(4);
  const out = (kind) => args.find((a) => a.startsWith(`${kind}=`)).slice(kind.length + 1);
  const artifacts = packageRoots(stage).filter((p) => !hide.includes(p.data.name)).map((p) => ({
    type: "npm", name: p.data.name, version: p.data.version, foundBy: "javascript-package-cataloger",
    licenses: p.data.license ? [{ value: p.data.license, spdxExpression: p.data.license, type: "declared" }] : [],
    locations: [{ path: `/${p.rel}` }],
  }));
  fs.writeFileSync(out("syft-json"), JSON.stringify({ descriptor: { name: "syft", version: "test" }, artifacts }));
  fs.writeFileSync(out("spdx-json"), JSON.stringify({ spdxVersion: "SPDX-2.3", packages: artifacts.map((a) => ({ name: a.name, versionInfo: a.version, licenseDeclared: a.licenses[0]?.value || "NOASSERTION" })) }));
  return "";
}

// v1.167.1 — Pete's Hub-check screen read "45% sure · movement…". An escape typed into
// JSX TEXT is printed literally: only JavaScript strings decode \uXXXX, and Babel keeps JSX text
// as written. The sweep found 37 more, most on Betty's own screen (CaredForView showed
// "🔒" where a lock should be). Write the character itself, or {'·'}.
const fs = require("fs");
const path = require("path");
const parser = require("@babel/parser");

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? filesUnder(p) : p.endsWith(".js") ? [p] : [];
  });
}

function offenders(src, file) {
  const ast = parser.parse(src, { sourceType: "script", plugins: ["jsx"], errorRecovery: true });
  const found = [];
  (function walk(n) {
    if (!n || typeof n.type !== "string") return;
    if (n.type === "JSXText" && /\\u[0-9a-fA-F{]/.test(n.value)) found.push(`${file}:${n.loc.start.line}`);
    for (const k of Object.keys(n)) {
      if (k === "loc" || k.endsWith("Comments")) continue;
      const v = n[k];
      if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") walk(v);
    }
  })(ast.program);
  return found;
}

test("the checker catches the shape that shipped, and passes the fix", () => {
  expect(offenders("x = <div>45% sure \\u00b7 movement</div>;", "x")).toEqual(["x:1"]);
  expect(offenders("x = <div>45% sure {'\\u00b7'} it's fine</div>;", "x")).toEqual([]);
});

test("no \\uXXXX escape sits in JSX text anywhere in the client", () => {
  const root = path.join(__dirname, "..", "public", "js");
  const found = filesUnder(root).flatMap((f) => offenders(fs.readFileSync(f, "utf8"), path.relative(root, f)));
  expect(found).toEqual([]);
});

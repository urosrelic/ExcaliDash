import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "..");

// In 0.18.0 the old excalidraw-assets / excalidraw-assets-dev directories were
// replaced by dist/prod and dist/dev.  Only the fonts sub-directory needs to be
// copied to the public / dist output so that Excalidraw can load them at runtime
// via window.EXCALIDRAW_ASSET_PATH (which is set to "/" in index.html).
const EXCALIDRAW_DIST_DIR = path.join(
  frontendRoot,
  "node_modules",
  "@excalidraw",
  "excalidraw",
  "dist",
);

// src relative to EXCALIDRAW_DIST_DIR  →  dest name inside the target root
const ASSET_COPIES = [{ src: path.join("prod", "fonts"), dest: "fonts" }];

const copyDir = async (src, dest) => {
  await fs.rm(dest, { recursive: true, force: true });
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.cp(src, dest, { recursive: true });
};

const getTargets = () => {
  const args = new Set(process.argv.slice(2));
  const targets = [];
  if (args.has("--public")) targets.push("public");
  if (args.has("--dist")) targets.push("dist");
  return targets.length > 0 ? targets : ["dist"];
};

const patchDistFreedrawPressure = async (distRoot) => {
  const assetsDir = path.join(distRoot, "assets");
  let entries;
  try {
    entries = await fs.readdir(assetsDir);
  } catch {
    return;
  }

  const r1 =
    /let ([A-Za-z0-9_$]+)=([A-Za-z0-9_$]+)\.simulatePressure\?\2\.points:\2\.points\.length\?\2\.points\.map\(\(\[([A-Za-z0-9_$]+),([A-Za-z0-9_$]+)\],([A-Za-z0-9_$]+)\)=>\[(\3,\4),\2\.pressures\[\5\]\]\):\[\[0,0,\.5\]\],([A-Za-z0-9_$]+)=\{simulatePressure:\2\.simulatePressure,size:\2\.strokeWidth\*4\.25,thinning:\.6/g;
  const r2 =
    /simulatePressure:([A-Za-z0-9_$]+),locked:!1,frameId:([^,]+),points:\[([^\]]+)\],pressures:\1\?\[\]:\[([A-Za-z0-9_$.]+)\.pressure\]/g;
  const r3 =
    /([A-Za-z0-9_$]+)\.simulatePressure\?\1\.pressures:\[\.\.\.\1\.pressures,([A-Za-z0-9_$.]+)\.pressure\]/g;
  const r4 =
    /([A-Za-z0-9_$]+)\.simulatePressure\?\[\]:\[\.\.\.\1\.pressures,([A-Za-z0-9_$.]+)\.pressure\]/g;

  let patchedFiles = 0;

  for (const name of entries) {
    if (!name.endsWith(".js")) continue;
    const filePath = path.join(assetsDir, name);
    const code = await fs.readFile(filePath, "utf8");
    if (!code.includes("strokeWidth*4.25")) continue;

    const m1 = (code.match(r1) || []).length;
    const m2 = (code.match(r2) || []).length;
    const m3 = (code.match(r3) || []).length;
    const m4 = (code.match(r4) || []).length;
    if (m1 !== 1 || m2 !== 1 || m3 !== 1 || m4 !== 1) {
      throw new Error(
        `[patch-freedraw] Unexpected match counts in ${name}: m1=${m1}, m2=${m2}, m3=${m3}, m4=${m4}`,
      );
    }

    const next = code
      .replace(
        r1,
        (_, ptsVar, elVar, aVar, bVar, idxVar, pairVars, optsVar) =>
          // Match modern excalidraw.com freedraw strokeWidth (Thin=0.5 instead of 1.0)
          // without double-halving drawings imported from excalidraw.com (which already store 0.5).
          `let __sw=${elVar}.strokeWidth<=.5?${elVar}.strokeWidth:${elVar}.strokeWidth*.5,` +
          `__noPres=!${elVar}.simulatePressure&&(!${elVar}.pressures||!${elVar}.pressures.length||${elVar}.pressures.length<${elVar}.points.length||${elVar}.pressures[0]===.02),` +
          `${ptsVar}=(${elVar}.simulatePressure||__noPres)?(${elVar}.points.length?${elVar}.points:[[0,0,.5]]):(${elVar}.points.length?${elVar}.points.map(([${aVar},${bVar}],${idxVar})=>[${pairVars},${elVar}.pressures[${idxVar}]??.5]):[[0,0,.5]]),` +
          `${optsVar}={simulatePressure:${elVar}.simulatePressure,size:__sw*(__noPres?3:4.25),thinning:__noPres?0:.6`,
      )
      .replace(
        r2,
        (_, gVar, frameExpr, ptsExpr, evExpr) =>
          `simulatePressure:(globalThis.__EXCALIDASH_PRESSURE_OFF__?!1:${gVar}),locked:!1,frameId:${frameExpr},points:[${ptsExpr}],pressures:(globalThis.__EXCALIDASH_PRESSURE_OFF__||${gVar})?[]:[${evExpr}.pressure]`,
      )
      .replace(
        r3,
        (_, oVar, evExpr) =>
          `(${oVar}.simulatePressure||!${oVar}.pressures.length)?${oVar}.pressures:[...${oVar}.pressures,${evExpr}.pressure]`,
      )
      .replace(
        r4,
        (_, aVar, evExpr) =>
          `(${aVar}.simulatePressure||!${aVar}.pressures.length)?[]:[...${aVar}.pressures,${evExpr}.pressure]`,
      );

    const newHash = crypto
      .createHash("sha256")
      .update(next)
      .digest("hex")
      .slice(0, 8);
    const newName = name.replace(/-[A-Za-z0-9_-]+\.js$/, `-${newHash}.js`);
    const newPath = path.join(assetsDir, newName);

    await fs.writeFile(newPath, next, "utf8");
    if (newName !== name) {
      await fs.unlink(filePath);
      // Rewrite references to the renamed chunk in dist/index.html and dist/assets/*.js
      const allAssets = await fs.readdir(assetsDir);
      for (const other of allAssets) {
        if (!other.endsWith(".js")) continue;
        const otherPath = path.join(assetsDir, other);
        const otherCode = await fs.readFile(otherPath, "utf8");
        if (otherCode.includes(name)) {
          await fs.writeFile(
            otherPath,
            otherCode.split(name).join(newName),
            "utf8",
          );
        }
      }
      const indexPath = path.join(distRoot, "index.html");
      try {
        const html = await fs.readFile(indexPath, "utf8");
        if (html.includes(name)) {
          await fs.writeFile(indexPath, html.split(name).join(newName), "utf8");
        }
      } catch {
        // ignore if no index.html
      }
    }

    patchedFiles++;
    console.log(
      `[copy-excalidraw-assets] Patched freedraw constant-ink & pressure engine -> ${newName}`,
    );
  }

  if (patchedFiles === 0) {
    throw new Error(
      "[patch-freedraw] Could not locate Excalidraw freedraw bundle to patch",
    );
  }
};

const main = async () => {
  const targets = getTargets();

  for (const targetName of targets) {
    const targetRoot = path.join(frontendRoot, targetName);
    await fs.mkdir(targetRoot, { recursive: true });

    for (const { src: srcRel, dest: destName } of ASSET_COPIES) {
      const src = path.join(EXCALIDRAW_DIST_DIR, srcRel);
      const dest = path.join(targetRoot, destName);

      try {
        await fs.access(src);
      } catch (err) {
        console.error(`[copy-excalidraw-assets] Missing source dir: ${src}`);
        throw err;
      }

      await copyDir(src, dest);

      console.log(
        `[copy-excalidraw-assets] Copied ${srcRel} -> ${targetName}/${destName}`,
      );
    }

    if (targetName === "dist") {
      await patchDistFreedrawPressure(targetRoot);
    }
  }
};

await main();

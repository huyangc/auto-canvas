// Replacement for upstream source-loader.mjs: resolve @icm/* and package
// src/*.ts files to this checkout's built dist output (Node 26 cannot
// transform TS parameter properties).
import { registerHooks } from "node:module";
import { cpSync, copyFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

export function stageOracle(adapter, temp) {
  const driver = join(temp, "adapter");
  cpSync(adapter, driver, { recursive: true });
  copyFileSync(
    fileURLToPath(import.meta.url),
    join(driver, "source-loader.mjs"),
  );
  return driver;
}

/** @public Called by the upstream adapter's native.mjs in the staged copy. */
export function registerProjectSources(projectRoot) {
  const root = resolve(projectRoot);
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@icm/")) {
        const [name, ...parts] = specifier.slice(5).split("/");
        const file = parts.length ? parts.join("/") + ".js" : "index.js";
        return {
          url: pathToFileURL(join(root, "packages", name, "dist", file)).href,
          shortCircuit: true,
        };
      }
      if (specifier.startsWith("file:")) {
        const path = fileURLToPath(specifier);
        const m = path.match(/^(.*\/packages\/[^/]+)\/src\/(.*)\.ts$/);
        if (m && existsSync(`${m[1]}/dist/${m[2]}.js`))
          return {
            url: pathToFileURL(`${m[1]}/dist/${m[2]}.js`).href,
            shortCircuit: true,
          };
      }
      if (
        !specifier.startsWith(".") &&
        !specifier.startsWith("node:") &&
        !specifier.startsWith("file:") &&
        !specifier.startsWith("/")
      )
        return nextResolve(specifier, {
          ...context,
          parentURL: pathToFileURL(join(root, "packages/model/package.json"))
            .href,
        });
      return nextResolve(specifier, context);
    },
  });
}

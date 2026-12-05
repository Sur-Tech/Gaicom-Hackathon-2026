// Bundle the API for Vercel: our TypeScript (extensionless ESM imports, which Vercel's own
// TS build can't run) becomes two plain ESM files; npm packages stay external and Vercel
// traces them from node_modules.
//   api/index.js  – the function (server/vercel.ts)
//   api/_seed.js  – the demo seed, loaded on a cold start (underscore: not a route)
import { build } from "esbuild";

const common = { bundle: true, platform: "node", format: "esm", target: "node22", packages: "external", logLevel: "info", legalComments: "none" };
await build({ ...common, entryPoints: ["server/vercel.ts"], outfile: "api/index.js", external: ["./_seed.js"] });
await build({ ...common, entryPoints: ["server/seedDemo.ts"], outfile: "api/_seed.js" });

// One command to run everything: installs dependencies if needed, then starts the API
// and the web app together. `node scripts/start.mjs` (production build), `--dev`, or
// `--skip-build` when the web app was already built (as on a host's build step).
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dev = process.argv.includes("--dev");
const skipBuild = process.argv.includes("--skip-build");

// Locally the key comes from .env; on a host it is set as an environment variable.
if (!existsSync(join(root, ".env")) && !process.env.GEMINI_API_KEY) {
  console.error("Missing .env. Copy .env.example to .env and set GEMINI_API_KEY.");
  process.exit(1);
}

const run = (cwd, args) => {
  const r = spawnSync("npm", args, { cwd: join(root, cwd), stdio: "inherit", shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

for (const dir of ["server", "web"]) {
  if (!existsSync(join(root, dir, "node_modules"))) run(dir, ["ci"]);
}
if (!dev && !skipBuild) run("web", ["run", "build"]);

// The web app takes PORT (what hosts assign); the API stays internal on 4000, where the
// web app's /api proxy points (set at build time from API_URL in web/next.config.ts).
const webPort = process.env.PORT ?? "3000";
const apiPort = "4000";
const start = (dir, port) =>
  spawn("npm", ["run", dev ? "dev" : "start"], {
    cwd: join(root, dir),
    stdio: "inherit",
    shell: true,
    env: { ...process.env, PORT: port },
  });
const procs = [start("server", apiPort), start("web", webPort)];
console.log(`\nStarting… open http://localhost:${webPort}\n`);

const stop = () => procs.forEach((p) => p.kill());
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
procs.forEach((p) => p.on("exit", (code) => code && (stop(), process.exit(code))));

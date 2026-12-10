// One command to run everything: installs dependencies if needed, then starts the API
// and the web app together. `node scripts/start.mjs` (production build) or `--dev`.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dev = process.argv.includes("--dev");

if (!existsSync(join(root, ".env"))) {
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
if (!dev) run("web", ["run", "build"]);

const procs = [
  spawn("npm", ["run", dev ? "dev" : "start"], { cwd: join(root, "server"), stdio: "inherit", shell: true }),
  spawn("npm", ["run", dev ? "dev" : "start"], { cwd: join(root, "web"), stdio: "inherit", shell: true }),
];
console.log("\nStarting… open http://localhost:3000\n");

const stop = () => procs.forEach((p) => p.kill());
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
procs.forEach((p) => p.on("exit", (code) => code && (stop(), process.exit(code))));

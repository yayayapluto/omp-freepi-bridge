var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});

// src/index.ts
import { spawn } from "node:child_process";
import fs2 from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path2 from "node:path";

// src/log.ts
import fs from "node:fs";
import path from "node:path";
var SENSITIVE_KEY = /token|secret|password|authorization|cookie|api[-_]?key|credential|stack|payload|prompt|profile|messages?|output|response|body|headers|text|content|completion|reasoning/i;
var MAX_STRING = 200;
var MAX_DEPTH = 4;
var URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi;
var QUERY_OR_FRAGMENT = /[?#][^\s]*/g;
var INLINE_CREDENTIAL = /\b(token|secret|password|authorization|cookie|api[-_]?key|credential)\s*[:=]\s*(?:Bearer\s+)?[^\s,;"']+/gi;
function sanitizeLogString(value) {
  const firstLine = value.split(/\r?\n/, 1)[0] ?? "";
  return firstLine.replace(URL_USERINFO, "$1").replace(QUERY_OR_FRAGMENT, "").replace(INLINE_CREDENTIAL, "$1=[redacted]").slice(0, MAX_STRING);
}
function safeErrorMessage(error) {
  return sanitizeLogString(error instanceof Error ? error.message : String(error));
}
function safeValue(value, depth) {
  if (typeof value === "string") return sanitizeLogString(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : void 0;
  if (typeof value === "boolean" || value === null) return value;
  if (value instanceof Error) return safeErrorMessage(value);
  if (depth >= MAX_DEPTH) return void 0;
  if (Array.isArray(value)) return value.map((item) => safeValue(item, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) continue;
      const safe = safeValue(child, depth + 1);
      if (safe !== void 0) out[key] = safe;
    }
    return out;
  }
  return void 0;
}
function redactLogMeta(meta) {
  const out = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_KEY.test(key)) continue;
    const safe = safeValue(value, 0);
    if (safe !== void 0) out[key] = safe;
  }
  return out;
}
function createLogger(options) {
  const file = path.join(options.dir, "plugin.log");
  return (level, event, meta = {}) => {
    if (process.env.OMP_PLUGIN_LOG === "0") return;
    try {
      const entry = {
        ...redactLogMeta(meta),
        ts: (/* @__PURE__ */ new Date()).toISOString(),
        level,
        event,
        plugin: options.plugin,
        version: options.version
      };
      fs.mkdirSync(options.dir, { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(entry)}
`);
    } catch {
    }
  };
}

// src/index.ts
var EXTENSION_NAME = "freepi";
var EXTENSION_VERSION = "0.3.0";
var HOST = "127.0.0.1";
var DEFAULT_PORT = 8787;
var REPO = "ihsan-ramadhan/freepi-bridge";
var MIN_BRIDGE_VERSION = "v0.2.7";
var STATE_DIR = path2.join(os.homedir(), ".freepi-bridge");
var STATE_FILE = path2.join(STATE_DIR, "state.json");
var CONFIG_ENV = path2.join(STATE_DIR, "config.env");
var MODELS_CACHE_FILE = path2.join(STATE_DIR, "pi-models.json");
var FREE_IDS_CACHE_FILE = path2.join(STATE_DIR, "free-models.json");
var log = createLogger({ dir: STATE_DIR, plugin: EXTENSION_NAME, version: EXTENSION_VERSION });
var FREEPI_BASE_URL = (process.env.FREEPI_BASE_URL || "https://api.freepi.ai").replace(/\/+$/, "");
var FREE_ONLY = process.env.FREEPI_FREE_ONLY !== "0";
var BIN_DIR = path2.join(os.homedir(), ".omp-freepi-bridge", "bin");
var MODELS_YML = path2.join(os.homedir(), ".omp", "agent", "models.yml");
function syncModelsYml(baseUrl) {
  if (!FREE_ONLY) return false;
  let text;
  try {
    text = fs2.readFileSync(MODELS_YML, "utf8");
  } catch {
    return false;
  }
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s{2}freepi:\s*$/.test(l));
  if (start === -1) return false;
  let end = start + 1;
  while (end < lines.length && /^\s{4}\S/.test(lines[end])) end++;
  const at = lines.findIndex((l, i) => i > start && i < end && /^\s+baseUrl:/.test(l));
  if (at === -1) return false;
  if (lines[at].trim() === `baseUrl: ${baseUrl}`) return false;
  lines[at] = `    baseUrl: ${baseUrl}`;
  try {
    fs2.writeFileSync(MODELS_YML, lines.join("\n"));
    return true;
  } catch {
    return false;
  }
}
var CREDENTIALS_FILE = path2.join(os.homedir(), ".free-pi", "agent", "credentials.json");
var MODEL_BASE = {
  api: "openai-completions",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 2e5,
  maxTokens: 16384,
  compat: { supportsDeveloperRole: false, supportsReasoningEffort: true }
};
function isWindows() {
  return process.platform === "win32";
}
function exeName() {
  return isWindows() ? "freepi-bridge.exe" : "freepi-bridge";
}
function maskToken(tok) {
  if (!tok) return null;
  if (tok.length <= 12) return "****";
  return tok.slice(0, 6) + "\u2026" + tok.slice(-6);
}
function signInGuide() {
  return `FreePi token not found. Sign in once:
  npx free-pi-cli@latest   # GitHub login, then quit. Token saved to ~/.free-pi/agent/credentials.json
or set:  FREEPI_TOKEN=eyJ...  freepi-bridge start --bg
On headless hosts, copy ~/.free-pi/agent/credentials.json from a machine where you signed in.`;
}
function readToken() {
  const env = process.env.FREEPI_TOKEN;
  if (env && env.trim()) {
    return { token: env.trim(), source: "env FREEPI_TOKEN", masked: maskToken(env.trim()) };
  }
  try {
    if (fs2.existsSync(CREDENTIALS_FILE)) {
      const data = JSON.parse(fs2.readFileSync(CREDENTIALS_FILE, "utf8"));
      const tok = data?.token || data?.access_token || null;
      if (tok) return { token: tok, source: "~/.free-pi/agent/credentials.json", masked: maskToken(tok) };
    }
  } catch {
  }
  try {
    if (fs2.existsSync(CONFIG_ENV)) {
      const text = fs2.readFileSync(CONFIG_ENV, "utf8");
      const m = text.match(/^\s*FREEPI_TOKEN\s*=\s*(.+?)\s*$/m);
      if (m?.[1]) return { token: m[1], source: "~/.freepi-bridge/config.env", masked: maskToken(m[1]) };
    }
  } catch {
  }
  return { token: null, source: "none", masked: null };
}
function tokenSource() {
  const { token, source, masked } = readToken();
  return { has: Boolean(token), source, masked };
}
function tokenSourceKind(source) {
  if (source.startsWith("env ")) return "env";
  if (source.includes("credentials")) return "credentials";
  if (source.includes("config.env")) return "config";
  return "none";
}
function which(name) {
  const pathEnv = process.env.PATH || "";
  const dirs = pathEnv.split(path2.delimiter).filter(Boolean);
  const exts = isWindows() ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const cand = path2.join(dir, name + ext);
      try {
        if (fs2.existsSync(cand) && fs2.statSync(cand).isFile()) return cand;
      } catch {
      }
    }
  }
  return null;
}
function knownInstallLocations() {
  const name = exeName();
  const cands = [];
  if (isWindows()) {
    const localAppData = process.env.LOCALAPPDATA || "";
    cands.push(path2.join(localAppData, "Programs", "freepi-bridge", name));
  } else {
    cands.push(path2.join(os.homedir(), ".local", "bin", name));
  }
  cands.push(path2.join(BIN_DIR, name));
  return cands;
}
function resolveBinaryPath() {
  if (process.env.FREEPI_BRIDGE_BIN) return process.env.FREEPI_BRIDGE_BIN;
  const fromPath = which(exeName());
  if (fromPath) return fromPath;
  for (const c of knownInstallLocations()) {
    try {
      if (fs2.existsSync(c) && fs2.statSync(c).isFile()) return c;
    } catch {
    }
  }
  return null;
}
function assetName() {
  if (isWindows()) return "freepi-bridge-windows-x86_64.zip";
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  return `freepi-bridge-${process.platform}-${arch}.tar.gz`;
}
function sha256OfFile(file) {
  return new Promise((resolve, reject) => {
    const crypto = __require("node:crypto");
    const hash = crypto.createHash("sha256");
    const stream = fs2.createReadStream(file);
    stream.on("data", (d) => hash.update(d));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}
function fetchBytes(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === "https:" ? __require("node:https") : __require("node:http");
    const req = mod.get(
      u,
      { headers: { "User-Agent": `freepi-bridge-ext/${EXTENSION_VERSION}` } },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          fetchBytes(res.headers.location).then(resolve, reject);
          return;
        }
        if (!res.ok && res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} for ${url}`));
          return;
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve(Buffer.concat(chunks)));
        res.on("error", reject);
      }
    );
    req.on("error", reject);
    req.setTimeout(6e4, () => req.destroy(new Error("timeout")));
  });
}
async function installBinary(tag) {
  const asset = assetName();
  const url = `https://github.com/${REPO}/releases/download/${tag}/${asset}`;
  log("info", "binary_install_start", { tag, asset });
  let sha = null;
  try {
    const shaText = await fetchBytes(url + ".sha256").catch(() => "");
    const first = shaText.split(/\s+/)[0];
    if (/^[0-9a-f]{64}$/.test(first)) sha = first;
  } catch {
  }
  const data = await fetchBytes(url);
  fs2.mkdirSync(BIN_DIR, { recursive: true });
  if (isWindows()) {
    const zipPath = path2.join(BIN_DIR, asset);
    fs2.writeFileSync(zipPath, data);
    const { execSync } = __require("node:child_process");
    execSync(`powershell -NoProfile -Command "Expand-Archive -Path '${zipPath}' -DestinationPath '${BIN_DIR}' -Force"`, {
      stdio: "ignore"
    });
    const exe = path2.join(BIN_DIR, exeName());
    fs2.chmodSync(exe, 493);
    if (sha) {
      const actual = await sha256OfFile(exe);
      if (actual !== sha) throw new Error(`freepi-bridge checksum mismatch: expected ${sha}, got ${actual}`);
    }
    return exe;
  } else {
    const tarPath = path2.join(BIN_DIR, asset);
    fs2.writeFileSync(tarPath, data);
    const { execSync } = __require("node:child_process");
    execSync(`tar -xzf '${tarPath}' -C '${BIN_DIR}'`, { stdio: "ignore" });
    const bin = path2.join(BIN_DIR, exeName());
    fs2.chmodSync(bin, 493);
    if (sha) {
      const actual = await sha256OfFile(bin);
      if (actual !== sha) throw new Error(`freepi-bridge checksum mismatch: expected ${sha}, got ${actual}`);
    }
    return bin;
  }
}
function parseVersion(tag) {
  return tag.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
}
function cmpVersion(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}
var latestTagCache = null;
var LATEST_TAG_TTL_MS = 6 * 60 * 60 * 1e3;
async function latestReleaseTag() {
  if (latestTagCache && Date.now() - latestTagCache.at < LATEST_TAG_TTL_MS) return latestTagCache.tag;
  let tag = MIN_BRIDGE_VERSION;
  try {
    const raw = await fetchBytes(`https://api.github.com/repos/${REPO}/releases/latest`);
    const found = JSON.parse(raw.toString())?.tag_name;
    if (typeof found === "string" && /^v\d+\.\d+\.\d+$/.test(found) && cmpVersion(found, MIN_BRIDGE_VERSION) >= 0) {
      tag = found;
    }
  } catch {
  }
  latestTagCache = { tag, at: Date.now() };
  return tag;
}
async function ensureBinaryInstalled() {
  const existing = resolveBinaryPath();
  if (existing) return existing;
  return installBinary(await latestReleaseTag());
}
async function ensureBinaryCurrent(bin) {
  if (!bin) return ensureBinaryInstalled().catch(() => null);
  const current = await binaryVersion(bin);
  const found = /(\d+\.\d+\.\d+)/.exec(current)?.[1];
  if (found && cmpVersion(`v${found}`, MIN_BRIDGE_VERSION) >= 0) return bin;
  const tag = await latestReleaseTag();
  log("warn", "binary_outdated", { running: found ? `v${found}` : "unknown", min: MIN_BRIDGE_VERSION, target: tag });
  try {
    return await installBinary(tag);
  } catch (err) {
    log("error", "binary_upgrade_failure", { error: safeErrorMessage(err) });
    return bin;
  }
}
function readState() {
  try {
    const raw = fs2.readFileSync(STATE_FILE, "utf8");
    const d = JSON.parse(raw);
    return typeof d === "object" && d !== null ? d : null;
  } catch {
    return null;
  }
}
async function discoverHealthyBridge() {
  const state = readState();
  const envPort = Number(process.env.FREEPI_BRIDGE_PORT);
  const ports = [];
  const add = (p) => {
    if (p && Number.isInteger(p) && p > 0 && !ports.includes(p)) ports.push(p);
  };
  add(Number.isInteger(envPort) && envPort > 0 ? envPort : void 0);
  add(state?.port);
  add(DEFAULT_PORT);
  for (let i = 1; i <= 6; i++) add(DEFAULT_PORT + i);
  const checks = await Promise.all(
    ports.map(async (port) => ({ port, ...await healthInfo({ host: HOST, port }) }))
  );
  const hit = checks.find((c) => c.ok);
  return hit ? { host: HOST, port: hit.port, engineVersion: hit.version } : null;
}
function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function healthInfo(endpoint) {
  const { promise, resolve } = Promise.withResolvers();
  const done = (info) => resolve(info);
  const req = http.get(`http://${endpoint.host}:${endpoint.port}/health`, { timeout: 1500 }, (res) => {
    if (res.statusCode !== 200) {
      res.resume();
      done({ ok: false });
      return;
    }
    const chunks = [];
    res.on("data", (c) => chunks.push(c));
    res.on("end", () => {
      const version = JSON.parse(Buffer.concat(chunks).toString() || "{}")?.version;
      done({ ok: true, version: typeof version === "string" ? version.replace(/^v/, "") : void 0 });
    });
    res.on("error", () => done({ ok: false }));
  });
  req.on("error", () => done({ ok: false }));
  req.on("timeout", () => {
    req.destroy();
    done({ ok: false });
  });
  return promise;
}
function findFreePort(start) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const server = net.createServer();
  server.unref();
  server.on("error", reject);
  server.listen(start, HOST, () => {
    const addr = server.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : start;
    server.close(() => resolve(port));
  });
  return promise;
}
async function freeSpawnPort() {
  const state = readState();
  const envPort = Number(process.env.FREEPI_BRIDGE_PORT);
  const ports = [];
  const add = (p) => {
    if (p && Number.isInteger(p) && p > 0 && !ports.includes(p)) ports.push(p);
  };
  add(Number.isInteger(envPort) && envPort > 0 ? envPort : void 0);
  add(state?.port);
  add(DEFAULT_PORT);
  for (let i = 1; i <= 6; i++) add(DEFAULT_PORT + i);
  for (const port of ports) {
    try {
      return await findFreePort(port);
    } catch {
    }
  }
  throw new Error("freepi-bridge: tidak ada port bebas untuk daemon");
}
function spawnDaemon(binary, port) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const child = spawn(binary, ["start", "--bg", "--port", String(port), "--bind", HOST], {
    detached: true,
    stdio: ["ignore", "ignore", "pipe"]
  });
  child.unref();
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-4096);
  });
  let done = false;
  const finish = (fn) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    fn();
  };
  const timer = setTimeout(() => {
    finish(() => reject(new Error(`freepi-bridge tidak menjawab /health di port ${port}${stderr ? `: ${stderr.trim()}` : ""}`)));
  }, 15e3);
  const check = async () => {
    if (done) return;
    try {
      await new Promise((r) => setTimeout(r, 300));
      if ((await healthInfo({ host: HOST, port })).ok) {
        const st = readState();
        const pid = st?.port === port && pidAlive(st.pid) ? st.pid : void 0;
        finish(() => resolve({ port, pid }));
        return;
      }
    } catch {
    }
    check();
  };
  check();
  child.once("error", (err) => finish(() => reject(err)));
  child.once(
    "exit",
    (code) => finish(
      () => reject(new Error(`freepi-bridge keluar dengan kode ${code ?? "unknown"}${stderr ? `: ${stderr.trim()}` : ""}`))
    )
  );
  return promise;
}
async function ensureDaemonRunning(binary) {
  const healthy = await discoverHealthyBridge();
  if (healthy) {
    const { engineVersion, ...endpoint } = healthy;
    if (!engineVersion || cmpVersion(engineVersion, MIN_BRIDGE_VERSION) >= 0) {
      return { ...endpoint, startedByUs: false };
    }
    log("warn", "daemon_outdated", { running: engineVersion, min: MIN_BRIDGE_VERSION });
    await stopDaemon();
  }
  const port = await freeSpawnPort();
  const { port: boundPort, pid } = await spawnDaemon(binary, port);
  return { host: HOST, port: boundPort, pid, startedByUs: true };
}
async function stopDaemon() {
  const state = readState();
  if (state?.pid && pidAlive(state.pid)) {
    try {
      process.kill(state.pid);
    } catch {
    }
    return;
  }
  const bin = resolveBinaryPath();
  if (bin && await discoverHealthyBridge()) await runCli(bin, ["stop"]);
}
function modelsEndpoint(endpoint) {
  return `http://${endpoint.host}:${endpoint.port}/v1/models`;
}
function fetchModelsJson(endpoint) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const req = http.get(
    modelsEndpoint(endpoint),
    { signal: AbortSignal.timeout(5e3), headers: { Accept: "application/json" } },
    (res) => {
      if (res.statusCode !== 200) {
        resolve(null);
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString()));
        } catch {
          resolve(null);
        }
      });
      res.on("error", () => resolve(null));
    }
  );
  req.on("error", () => resolve(null));
  req.on("timeout", () => {
    req.destroy();
    resolve(null);
  });
  return promise;
}
function toProviderModel(m) {
  const id = String(m.id || "unknown");
  return { ...MODEL_BASE, id, name: id };
}
function saveFreeIds(ids) {
  try {
    fs2.mkdirSync(path2.dirname(FREE_IDS_CACHE_FILE), { recursive: true });
    fs2.writeFileSync(FREE_IDS_CACHE_FILE, JSON.stringify({ savedAt: Date.now(), ids }));
  } catch {
  }
}
function loadFreeIds() {
  try {
    const d = JSON.parse(fs2.readFileSync(FREE_IDS_CACHE_FILE, "utf8"));
    if (Array.isArray(d?.ids)) return d.ids.filter((id) => typeof id === "string");
  } catch {
  }
  return [];
}
function fetchFreeModelIds(token) {
  if (!token) return Promise.resolve(null);
  const { promise, resolve } = Promise.withResolvers();
  const u = new URL(`${FREEPI_BASE_URL}/client-version`);
  const mod = u.protocol === "https:" ? __require("node:https") : __require("node:http");
  const req = mod.get(
    u,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "User-Agent": `omp-freepi-bridge/${EXTENSION_VERSION}`
      },
      timeout: 5e3
    },
    (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        resolve(null);
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString());
          const entries = Array.isArray(payload?.models) ? payload.models : [];
          const ids = [];
          for (const entry of entries) {
            if (entry && entry.free === true && typeof entry.id === "string" && entry.id) ids.push(entry.id);
          }
          if (ids.length > 0) {
            saveFreeIds(ids);
            resolve(ids);
          } else {
            resolve(null);
          }
        } catch {
          resolve(null);
        }
      });
      res.on("error", () => resolve(null));
    }
  );
  req.on("error", () => resolve(null));
  req.on("timeout", () => {
    req.destroy();
    resolve(null);
  });
  return promise;
}
function freeModelIds() {
  return freeModelList();
}
async function fetchBridgeModels(endpoint) {
  const first = await fetchModelsJson(endpoint);
  if (first && typeof first === "object" && "data" in first && Array.isArray(first.data)) {
    const items = first.data;
    if (items.length > 0) {
      const models = [];
      for (const m of items) {
        if (m && typeof m === "object" && "id" in m && typeof m.id === "string") {
          models.push(toProviderModel(m));
        }
      }
      if (models.length > 0) {
        return models;
      }
    }
  }
  const cached = loadModelsCache();
  if (cached.length > 0) return cached;
  return [];
}
async function fetchModels(endpoint) {
  const all = await fetchBridgeModels(endpoint);
  if (!FREE_ONLY) {
    saveModelsCache(all);
    log("info", "model_catalog_refresh", { bridge_models: all.length, registered: all.length, free_only: false });
    return all;
  }
  await fetchFreeModelIds(readToken().token);
  const byId = new Map(all.map((m) => [m.id, m]));
  const result = freeModelList().map((id) => byId.get(id) ?? { ...MODEL_BASE, id, name: id });
  saveModelsCache(result);
  log("info", "model_catalog_refresh", { bridge_models: all.length, registered: result.length, free_only: true });
  return result;
}
function saveModelsCache(models) {
  try {
    fs2.mkdirSync(path2.dirname(MODELS_CACHE_FILE), { recursive: true });
    fs2.writeFileSync(MODELS_CACHE_FILE, JSON.stringify({ savedAt: Date.now(), models }));
  } catch {
  }
}
function loadModelsCache() {
  try {
    const d = JSON.parse(fs2.readFileSync(MODELS_CACHE_FILE, "utf8"));
    if (Array.isArray(d?.models)) return d.models.filter((m) => typeof m?.id === "string");
  } catch {
  }
  return [];
}
var DEFAULT_FREE_MODELS = ["particle", "deepseek-v4.1-flash", "glm-5.3-flash", "deepseek-v4-flash"];
var RETRY_STATUS = /* @__PURE__ */ new Set([403, 408, 409, 425, 429, 500, 502, 503, 504]);
function freeModelList() {
  const detected = loadFreeIds();
  const primary = DEFAULT_FREE_MODELS.filter((id) => detected.length === 0 || detected.includes(id));
  const extra = detected.filter((id) => !DEFAULT_FREE_MODELS.includes(id));
  const merged = [...primary, ...extra];
  return merged.length > 0 ? merged : [...DEFAULT_FREE_MODELS];
}
function startFilterProxy(bridge, onBridgeFailure, preferredPort = 0) {
  const { promise, resolve, reject } = Promise.withResolvers();
  let target = bridge;
  const freeSet = () => FREE_ONLY ? new Set(freeModelList()) : null;
  const server = http.createServer((req, res) => {
    const allowed = freeSet();
    const pathname = (req.url || "/").split("?")[0];
    if (req.method === "GET" && (pathname === "/v1/models" || pathname === "/models")) {
      const byId = new Map(loadModelsCache().map((m) => [m.id, m]));
      const ids = allowed ? [...allowed] : loadModelsCache().map((m) => m.id);
      const data = ids.map((id) => byId.get(id) ?? { ...MODEL_BASE, id, name: id });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data, fetchedAt: Date.now() }));
      return;
    }
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      let requested = null;
      let parsedBody = null;
      if (raw.length > 0) {
        try {
          const parsed = JSON.parse(raw.toString());
          parsedBody = parsed && typeof parsed === "object" ? parsed : null;
          requested = typeof parsed?.model === "string" ? parsed.model : null;
        } catch {
        }
      }
      const order = freeModelList();
      const chain = requested && order.includes(requested) ? [requested, ...order.filter((id) => id !== requested)] : order;
      const bodyFor = (model) => {
        if (!requested || model === requested || !parsedBody) return raw;
        return Buffer.from(JSON.stringify({ ...parsedBody, model }));
      };
      let healed = false;
      const attempt = (index, sameTries) => {
        if (index >= chain.length) {
          log("warn", "chat_fallback_exhausted", { chain_length: chain.length });
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "all free freepi models failed", type: "api_error" } }));
          return;
        }
        const model = chain[index];
        const payload = bodyFor(model);
        const headers = { ...req.headers, host: `${target.host}:${target.port}` };
        if (payload.length > 0) headers["content-length"] = String(payload.length);
        else delete headers["content-length"];
        let reacted = false;
        const failed = () => {
          if (reacted) return;
          reacted = true;
          if (healed) {
            attempt(index + 1, 0);
            return;
          }
          healed = true;
          onBridgeFailure().then(
            (next) => {
              if (next) target = next;
              attempt(index, sameTries);
            },
            () => attempt(index + 1, 0)
          );
        };
        const upstream = http.request(
          {
            host: target.host,
            port: target.port,
            method: req.method,
            path: req.url,
            headers,
            timeout: 18e4
          },
          (up) => {
            const status = up.statusCode || 502;
            if (status >= 200 && status < 300) {
              log("info", "chat_request_complete", { model, status, attempt: index + 1, same_retries: sameTries });
              res.writeHead(status, { ...up.headers, "x-freepi-model": model });
              up.pipe(res);
              up.on("error", () => res.destroy());
              return;
            }
            const parts = [];
            up.on("data", (c) => parts.push(c));
            up.on("end", () => {
              const text = Buffer.concat(parts).toString();
              const accountBusy = status === 429 || /concurrent|one request at a time/i.test(text);
              if (accountBusy && sameTries < 3) {
                log("warn", "chat_retry_same_model", { status, attempt: index + 1, same_retries: sameTries + 1 });
                setTimeout(() => attempt(index, sameTries + 1), 1200 * (sameTries + 1));
                return;
              }
              if (RETRY_STATUS.has(status) && index + 1 < chain.length) {
                log("warn", "chat_fallback", { status, next_attempt: index + 2, chain_length: chain.length });
                attempt(index + 1, 0);
                return;
              }
              res.writeHead(status, { "content-type": "application/json", "x-freepi-model": model });
              res.end(text);
            });
            up.on("error", failed);
          }
        );
        upstream.on("timeout", () => upstream.destroy());
        upstream.on("error", failed);
        upstream.end(payload);
      };
      attempt(0, 0);
    });
  });
  const onListening = () => {
    const addr = server.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    resolve({ url: `http://${HOST}:${port}/v1`, close: () => server.close(), setEndpoint: (next) => {
      target = next;
    } });
  };
  server.once("error", (err) => {
    if (err.code === "EADDRINUSE" && preferredPort !== 0) {
      server.listen(0, HOST, onListening);
      return;
    }
    reject(err);
  });
  server.listen(preferredPort, HOST, onListening);
  return promise;
}
var COMMAND_ACTIONS = [
  "status",
  "token",
  "doctor",
  "models",
  "refresh-models",
  "start",
  "stop",
  "restart",
  "ads",
  "logs",
  "install",
  "help"
];
async function index_default(pi) {
  const state = readState();
  let currentEndpoint = { host: HOST, port: state?.port ?? DEFAULT_PORT };
  let currentModels = [];
  let proxy = null;
  const binary = resolveBinaryPath();
  const token = tokenSource();
  pi.on("session_start", (_event, ctx) => {
    log("info", "session_start", {
      auth_source: tokenSourceKind(tokenSource().source),
      models: currentModels.length
    });
    if (!token.has) ctx.ui.notify(`freepi: ${signInGuide().split("\n")[0]}`, "warning");
  });
  const cached = loadModelsCache();
  const initialModels = cached.length > 0 ? cached : freeModelList().map((id) => ({ ...MODEL_BASE, id, name: id }));
  currentModels = initialModels;
  const preferredProxyPort = (endpoint) => Number(process.env.FREEPI_PROXY_PORT) || endpoint.port + 1;
  let proxyUrl = `http://${HOST}:${preferredProxyPort(currentEndpoint)}/v1`;
  const register = (models, baseUrl) => {
    pi.registerProvider(EXTENSION_NAME, {
      baseUrl,
      apiKey: "freepi",
      api: "openai-completions",
      models,
      refreshModels: async () => fetchModels(currentEndpoint)
    });
    pi.setStatus?.(EXTENSION_NAME, `${models.length} free models via ${baseUrl}`);
  };
  let bringUpPromise = null;
  const bringUp = (bin) => {
    if (bringUpPromise) return bringUpPromise;
    bringUpPromise = ensureDaemonRunning(bin).finally(() => {
      bringUpPromise = null;
    });
    return bringUpPromise;
  };
  let healPromise = null;
  let healBlockedUntil = 0;
  const healBridge = () => {
    if (healPromise) return healPromise;
    if (Date.now() < healBlockedUntil || !binary) return Promise.resolve(null);
    log("info", "daemon_heal_start", {});
    healPromise = bringUp(binary).then((info) => {
      currentEndpoint = info;
      proxy?.setEndpoint(info);
      log("info", "daemon_heal_success", { port: info.port });
      pi.setStatus?.(EXTENSION_NAME, `${currentModels.length} free models via ${proxyUrl}`);
      return { host: info.host, port: info.port };
    }).catch((err) => {
      healBlockedUntil = Date.now() + 5e3;
      log("error", "daemon_heal_failure", { reason: "bring_up_failed" });
      pi.setStatus?.(EXTENSION_NAME, `freepi: bridge offline \u2014 ${String(err)}`);
      return null;
    }).finally(() => {
      healPromise = null;
    });
    return healPromise;
  };
  register(initialModels, proxyUrl);
  const startProxy = (endpoint) => {
    startFilterProxy(endpoint, healBridge, preferredProxyPort(endpoint)).then((started) => {
      proxy?.close();
      proxy = started;
      proxyUrl = started.url;
      register(currentModels, proxyUrl);
      syncModelsYml(proxyUrl);
      log("info", "filter_proxy_start", { models: currentModels.length });
    }).catch((err) => {
      pi.setStatus?.(EXTENSION_NAME, `freepi: filter proxy gagal - ${String(err)}`);
      log("error", "filter_proxy_failure", { error: safeErrorMessage(err) });
    });
  };
  startProxy(currentEndpoint);
  const refresh = async () => {
    const bin = await ensureBinaryCurrent(binary || resolveBinaryPath());
    if (!bin) throw new Error("freepi-bridge binary not available. Run `/freepi install` or install freepi-bridge manually.");
    const info = await bringUp(bin);
    currentEndpoint = info;
    proxy?.setEndpoint(info);
    let models = [];
    try {
      models = await fetchModels(currentEndpoint);
    } catch {
      models = [];
    }
    if (models.length === 0) models = loadModelsCache();
    currentModels = models;
    register(models, proxyUrl);
  };
  void refresh().catch((err) => {
    pi.setStatus?.(EXTENSION_NAME, `freepi: bridge offline \u2014 ${String(err)}`);
  });
  pi.registerCommand(EXTENSION_NAME, {
    description: "freepi-bridge daemon & provider: status | token | doctor | models | refresh-models | start | stop | restart | ads | logs | install | help",
    getArgumentCompletions: (prefix) => COMMAND_ACTIONS.filter((s) => s.startsWith(prefix)).map((s) => ({ value: s, label: s })),
    handler: async (args, ctx) => {
      const parts = String(args || "").trim().split(/\s+/);
      const sub = parts[0] || "status";
      log("info", "command_invoked", { action: COMMAND_ACTIONS.includes(sub) ? sub : "unknown" });
      switch (sub) {
        case "status": {
          const alive = (await healthInfo(currentEndpoint)).ok;
          const models = loadModelsCache().length;
          const tok = tokenSource();
          let binInfo = "unknown";
          try {
            const bin = await ensureBinaryCurrent(resolveBinaryPath());
            if (!bin) binInfo = "missing";
            else {
              const ver = await binaryVersion(bin);
              binInfo = ver || "installed";
            }
          } catch {
            binInfo = "installed";
          }
          ctx.ui.notify(
            `freepi ${EXTENSION_VERSION}: daemon ${alive ? `online ${currentEndpoint.host}:${currentEndpoint.port}` : "offline"} \xB7 models=${models} \xB7 token=${tok.has ? "yes (" + tok.source + ")" : "missing: /freepi token"} \xB7 binary=${binInfo}`,
            alive ? "info" : "warning"
          );
          break;
        }
        case "token": {
          const tok = tokenSource();
          ctx.ui.notify(
            tok.has ? `FreePi token: ${tok.masked} (${tok.source})` : signInGuide(),
            tok.has ? "info" : "warning"
          );
          break;
        }
        case "doctor": {
          const bin = await ensureBinaryCurrent(resolveBinaryPath());
          if (!bin) {
            ctx.ui.notify("freepi-bridge binary not installed. Run `/freepi install`.", "error");
            break;
          }
          const out = await runCli(bin, ["doctor", "--json"]);
          ctx.ui.notify(`freepi-bridge doctor: ${out || "(no output)"}`, "info");
          break;
        }
        case "models": {
          const models = currentModels.length ? currentModels : loadModelsCache();
          if (models.length === 0) {
            ctx.ui.notify("No models yet \u2014 start the daemon (`/freepi start`) or run `/freepi refresh-models`.", "warning");
          } else {
            ctx.ui.notify(`freepi models: ${models.map((m) => m.id).join(", ")}`, "info");
          }
          break;
        }
        case "refresh-models": {
          const bin = await ensureBinaryCurrent(resolveBinaryPath());
          if (!bin) {
            ctx.ui.notify("freepi-bridge binary not installed. Run `/freepi install`.", "error");
            break;
          }
          try {
            await refresh();
            ctx.ui.notify(`freepi: re-registered ${currentModels.length} models from ${currentEndpoint.host}:${currentEndpoint.port}`, "info");
          } catch (err) {
            ctx.ui.notify(`freepi: refresh-models failed \u2014 ${String(err)}`, "error");
          }
          break;
        }
        case "start": {
          const bin = await ensureBinaryCurrent(resolveBinaryPath());
          if (!bin) {
            ctx.ui.notify("freepi-bridge binary not installed. Run `/freepi install`.", "error");
            break;
          }
          try {
            const info = await bringUp(bin);
            currentEndpoint = info;
            await refresh();
            ctx.ui.notify(`freepi daemon started on ${currentEndpoint.host}:${currentEndpoint.port} (pid ${info.pid})`, "info");
          } catch (err) {
            ctx.ui.notify(`freepi: start failed \u2014 ${String(err)}`, "error");
          }
          break;
        }
        case "stop": {
          await stopDaemon();
          log("info", "daemon_stop", { result: "ok" });
          pi.setStatus(EXTENSION_NAME, void 0);
          ctx.ui.notify("freepi daemon stopped.", "info");
          break;
        }
        case "restart": {
          await stopDaemon();
          const bin = await ensureBinaryCurrent(resolveBinaryPath());
          if (!bin) {
            ctx.ui.notify("freepi-bridge binary not installed. Run `/freepi install`.", "error");
            log("error", "daemon_restart_failure", { reason: "binary_missing" });
            break;
          }
          try {
            const info = await bringUp(bin);
            currentEndpoint = info;
            await refresh();
            log("info", "daemon_restart", { port: currentEndpoint.port });
            ctx.ui.notify(`freepi daemon restarted on ${currentEndpoint.host}:${currentEndpoint.port}`, "info");
          } catch (err) {
            ctx.ui.notify(`freepi: restart failed \u2014 ${String(err)}`, "error");
            log("error", "daemon_restart_failure", { reason: "bring_up_failed" });
          }
          break;
        }
        case "ads": {
          const bin = await ensureBinaryCurrent(resolveBinaryPath());
          if (!bin) {
            ctx.ui.notify("freepi-bridge binary not installed. Run `/freepi install`.", "error");
            break;
          }
          const out = await runCli(bin, ["ads"]);
          ctx.ui.notify(`freepi ads: ${out || "(no output)"}`, "info");
          break;
        }
        case "logs": {
          const logPath = path2.join(STATE_DIR, "bridge.log");
          try {
            const lines = fs2.readFileSync(logPath, "utf8").trim().split("\n").slice(-8).join("\n");
            ctx.ui.notify(`freepi-bridge logs:
${lines}`, "info");
          } catch {
            ctx.ui.notify("No bridge.log yet.", "info");
          }
          break;
        }
        case "install": {
          try {
            const bin = await ensureBinaryInstalled();
            const ver = await binaryVersion(bin);
            ctx.ui.notify(`freepi-bridge installed: ${bin} (${ver})`, "info");
          } catch (err) {
            ctx.ui.notify(`freepi: install failed \u2014 ${String(err)}`, "error");
          }
          break;
        }
        default:
          ctx.ui.notify(
            `freepi ${EXTENSION_VERSION}: status | token | doctor | models | refresh-models | start | stop | restart | ads | logs | install | help`,
            "info"
          );
      }
    }
  });
}
async function binaryVersion(bin) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const { execFileSync } = __require("node:child_process");
  try {
    const out = execFileSync(bin, ["version"], { encoding: "utf8", timeout: 5e3 });
    resolve(out.trim().split("\n")[0] || "unknown");
  } catch {
    resolve("unknown");
  }
  return promise;
}
function runCli(bin, argv) {
  const { promise, resolve } = Promise.withResolvers();
  const { execFileSync } = __require("node:child_process");
  try {
    resolve(execFileSync(bin, argv, { encoding: "utf8", timeout: 15e3 }).trim());
  } catch {
    resolve("");
  }
  return promise;
}
export {
  index_default as default,
  ensureBinaryInstalled,
  ensureDaemonRunning,
  fetchModels,
  freeModelIds,
  freeModelList,
  loadModelsCache,
  readToken,
  resolveBinaryPath,
  startFilterProxy,
  stopDaemon,
  tokenSource
};

import { spawnSync } from "node:child_process";
import { readFile, writeFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const workerName = "krun";
const subdomain = "sena-salvatore97";
const publicUrl = "https://" + workerName + "." + subdomain + ".workers.dev/";
const expectedDatabase = "krun-dicembre-2026";
const apiBase = "https://api.cloudflare.com/client/v4";

function cli(args, capture = false) {
  const result = spawnSync("wrangler", args, {
    encoding: "utf8", stdio: capture ? ["ignore", "pipe", "ignore"] : "inherit"
  });
  if (result.status !== 0) throw new Error("Cloudflare non ha completato il comando " + args[0] + ".");
  return capture ? JSON.parse(result.stdout) : null;
}

function readLogin() {
  // The documented JSON command returns a credential on stdout. Keep it in memory only.
  const login = cli(["auth", "token", "--json"], true);
  if (!login.token) throw new Error("Serve l’accesso tramite browser al tuo account Cloudflare.");
  return login.token;
}

async function setup() {
  let token;
  try { token = readLogin(); } catch {
    cli(["login"]);
    token = readLogin();
  }
  async function get(path) {
    const response = await fetch(apiBase + path, {redirect:"error", signal:AbortSignal.timeout(20000),
      headers: {Authorization:"Bearer " + token}});
    const data = await response.json();
    if (!response.ok || !data.success) {
      const problem = new Error("Cloudflare non ha completato la lettura delle impostazioni (HTTP " + response.status + ").");
      problem.status = response.status;
      throw problem;
    }
    return data;
  }

  let accountId;
  let page = 1;
  do {
    const accounts = await get("/accounts?per_page=50&page=" + page);
    for (const account of accounts.result) {
      try {
        const scope = await get("/accounts/" + account.id + "/workers/subdomain");
        if (scope.result.subdomain === subdomain) { accountId = account.id; break; }
      } catch (error) {
        if (![403,404].includes(error.status)) throw error;
      }
    }
    if (accountId || page >= (accounts.result_info?.total_pages || 1)) break;
    page++;
  } while (true);
  if (!accountId) throw new Error("L’account autorizzato non contiene " + subdomain + ".workers.dev. Riapri con l’account del club.");

  const accountPath = "/accounts/" + accountId;
  const settings = (await get(accountPath + "/workers/scripts/" + workerName + "/settings")).result;
  const config = JSON.parse(await readFile("wrangler.json", "utf8"));
  config.account_id = accountId;
  const bindings = settings.bindings || [];
  const existing = bindings.find(b => b.type === "d1" && b.name === "DB");
  let db = null;
  if (existing) {
    if (!existing.id) throw new Error("Cloudflare non ha restituito l’identificativo del database già collegato.");
    db = (await get(accountPath + "/d1/database/" + existing.id)).result;
  } else {
    const databases = await get(accountPath + "/d1/database?name=" + encodeURIComponent(expectedDatabase));
    db = databases.result.find(d => d.name === expectedDatabase);
  }
  if (db) {
    config.d1_databases[0] = {binding:"DB", database_name:db.name, database_id:db.uuid};
    console.log("Riutilizzo il database " + db.name + ".");
  } else {
    console.log("Cloudflare predisporrà il database " + expectedDatabase + ".");
  }
  for (const binding of bindings) {
    if (binding.type === "d1" && binding.name !== "DB" && binding.id) {
      const other = (await get(accountPath + "/d1/database/" + binding.id)).result;
      config.d1_databases.push({binding:binding.name,database_name:other.name,database_id:other.uuid});
    }
  }
  return config;
}

async function verify() {
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const requestOptions = {cache:"no-store", signal:AbortSignal.timeout(8000)};
      const api = await fetch(new URL("api/state",publicUrl), requestOptions);
      if (api.ok && api.headers.get("X-KRun-API") === "2026-12-runner") {
        const state = await api.json();
        if (state.me === null && Array.isArray(state.runners) && Array.isArray(state.events)) {
          const home = await fetch(publicUrl, {cache:"no-store", signal:AbortSignal.timeout(8000)});
          if (home.ok) {
            const html = await home.text();
            if (html.includes('id="runner-dialog"') && html.includes('id="nickname"') && html.includes('id="calendario"') && html.includes('krun-lockup.png') &&
                html.includes('https://www.instagram.com/k_runsquad/')) return;
          }
        }
      }
    } catch { /* Allow time for the deployment to propagate. */ }
    if (attempt < 11) await delay(4000);
  }
  throw new Error("Il deploy è stato inviato, ma pagina e database non sono ancora verificati. Controlla " + publicUrl + "api/state");
}

async function publish() {
  const config = await setup();
  process.env.CLOUDFLARE_ACCOUNT_ID = config.account_id;
  const tempFile = ".krun-deploy-" + randomUUID() + ".json";
  try {
    await writeFile(tempFile, JSON.stringify(config, null, 2), {mode:0o600, flag:"wx"});
    cli(["deploy", "--config", tempFile, "--keep-vars"]);
  } finally { await rm(tempFile, {force:true}); }
  console.log("Verifico la pagina pubblica e la risposta della classifica…");
  await verify();
  console.log("\nPagina e database verificati. Il link per il club è " + publicUrl);
}
publish().catch(error => { console.error(error.message); process.exitCode = 1; });

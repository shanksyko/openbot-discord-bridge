const state = { data: null, dirty: false, busy: false, sync: null, syncError: null, events: null, eventsError: null, metrics: null };
const VIEWS = ["inicio", "bots", "canais", "atividade", "tutoriais"];
const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

function say(text, kind = "") {
  const live = $("live");
  live.className = `banner ${kind}`;
  live.textContent = text;
}

async function api(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error("O painel local não respondeu. Abra-o de novo pelo atalho.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || `Falha (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

// ---------- rotas ----------
function route(moveFocus = true) {
  const [name, topic] = location.hash.slice(1).split("/");
  if (name === "conteudo") return;
  const view = VIEWS.includes(name) ? name : "inicio";
  for (const id of VIEWS) $(`view-${id}`).hidden = id !== view;
  for (const link of document.querySelectorAll(".nav a")) {
    if (link.dataset.view === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const tutorial = topic && $(`t-${topic}`);
  if (tutorial) {
    tutorial.open = true;
    tutorial.scrollIntoView();
    if (moveFocus) tutorial.querySelector("summary").focus({ preventScroll: true });
  } else if (moveFocus) {
    scrollTo(0, 0);
    $(`h-${view}`).focus({ preventScroll: true });
  }
  if (view === "atividade" || view === "canais") loadSync();
  if (view === "atividade") loadEvents();
}

// ---------- desenho ----------
function botStatus(bot) {
  const gateway = state.data.gateway;
  if (!gateway || !(bot.discordName in gateway)) return ["off", "Sem dados de conexão"];
  return gateway[bot.discordName] ? ["ok", "Online"] : ["bad", "Offline"];
}

function pill(kind, text) {
  return el("span", { className: `pill ${kind}`, textContent: text });
}

function button(text, onclick, label, className = "") {
  const node = el("button", { type: "button", textContent: text, onclick, className });
  if (label) node.setAttribute("aria-label", label);
  return node;
}

function renderBots() {
  const query = $("botSearch").value.trim().toLowerCase();
  const cards = state.data.bots
    .map((bot, index) => ({ bot, index }))
    .filter(({ bot }) => `${bot.discordName} ${bot.agentName} ${(bot.keywords || []).join(" ")}`.toLowerCase().includes(query))
    .map(({ bot, index }) =>
      el("li", { className: "card" },
        el("h2", { textContent: bot.discordName || "(sem nome)" }),
        el("div", { className: "row" },
          pill(...botStatus(bot)),
          bot.tokenPresent === undefined
            ? pill("off", "Token: confira após salvar")
            : bot.tokenPresent ? pill("ok", "Token encontrado") : pill("warn", "Token não encontrado"),
          bot.discordName === state.data.defaultHandler && pill("off", "Bot padrão"),
          bot.discordName === state.data.fallbackHandler && pill("off", "Bot reserva")),
        el("p", { className: "meta", textContent: `Agente: ${bot.agentName || "não informado"}` }),
        bot.keywords?.length ? el("p", { className: "meta", textContent: `Assuntos: ${bot.keywords.join(", ")}` }) : null,
        bot.aliases?.length ? el("p", { className: "meta", textContent: `Apelidos: ${bot.aliases.join(", ")}` }) : null,
        el("div", { className: "row" },
          button("Diagnosticar", () => diagnose(bot), `Diagnosticar bot ${bot.discordName}`),
          button("Editar", () => editBot(index), `Editar bot ${bot.discordName}`),
          button("Remover", () => removeBot(index), `Remover bot ${bot.discordName}`, "danger-ghost"))));
  if (!cards.length) {
    cards.push(el("li", { className: "card empty", textContent: query ? "Nenhum bot com esse nome." : "Nenhum bot cadastrado. Use “Adicionar bot”." }));
  }
  $("botList").replaceChildren(...cards);
}

async function diagnose(bot) {
  await loadEvents();
  const [, connection] = botStatus(bot);
  const failure = (state.events || []).filter((item) => item.agent === bot.discordName && (item.event === "failed" || item.status === "needs_attention"))
    .sort((a, b) => b.at - a.at)[0];
  const lines = [
    bot.tokenPresent === false ? "✗ Token não encontrado. Cole o token em “Editar”." : bot.tokenPresent ? "✓ Token encontrado." : "? Token: salve para conferir.",
    `${connection === "Online" ? "✓" : connection === "Offline" ? "✗" : "?"} Conexão: ${connection.toLowerCase()}.`,
    state.eventsError ? "? Não foi possível ler o histórico." : failure ? `✗ Última falha registrada: ${formatTime(failure.at)}. ${failure.error || "O agente não concluiu a resposta."}` : "✓ Nenhuma falha nos pedidos recentes.",
    "",
    bot.tokenPresent === false ? `Próximo passo: colar o token em “Editar” (ou definir a variável ${bot.tokenEnv}).`
      : connection === "Offline" ? "Próximo passo: confira o token no portal do Discord e reinicie o bridge."
      : "Próximo passo: confira se o OpenBot está aberto com Local scripts ligado no agente, e use “Validar configuração”.",
  ];
  await ask({ title: `Diagnóstico: ${bot.discordName}`, text: lines.join("\n"), ok: "Fechar" });
}

function renderAccess() {
  const access = state.data.accessControl;
  const ids = access?.allowedUserIds || [];
  $("accessText").textContent = !access ? "Esta versão do bridge não informa a lista."
    : access.enabled ? `Ligada: ${ids.length} pessoa(s) autorizada(s). ${ids.join(", ")}`
    : "Desligada: qualquer pessoa no canal pode falar com os bots.";
}

async function editAccess() {
  const access = state.data.accessControl || {};
  const values = await ask({
    title: "Usuários autorizados",
    text: "Só essas pessoas poderão usar os bots. Deixe em branco para desligar a lista. Um ID errado bloqueia você no Discord.",
    ok: "Aplicar",
    fields: [{ name: "ids", label: "IDs de usuário do Discord, separados por vírgula", value: (access.allowedUserIds || []).join(", "), optional: true,
      help: "Discord > Configurações > Avançado > Modo desenvolvedor; depois clique com o direito no nome > Copiar ID." }],
    validate: (v) => v.ids && !v.ids.split(",").every((id) => /^\d{17,20}$/.test(id.trim()))
      ? ["ids", "Cada ID tem de 17 a 20 números."] : null,
  });
  if (!values) return;
  const ids = values.ids.split(",").map((id) => id.trim()).filter(Boolean);
  state.data.accessControl = { ...access, enabled: ids.length > 0, allowedUserIds: ids };
  changed("Lista de autorizados alterada.");
}

function renderChannels() {
  const links = state.data.channelLinks || [];
  const cards = links.map((link, index) =>
    el("li", { className: "card" },
      el("h2", { textContent: `#${link.discord}` }),
      el("p", { className: "meta", textContent: `Canal no OpenBot: ${link.openbotName}` }),
      el("p", { className: "meta", textContent: `ID: ${link.openbotId}` }),
      el("div", { className: "row" },
        button("Editar", () => editChannel(index), `Editar vínculo do canal ${link.discord}`),
        button("Remover", () => removeChannel(index), `Remover vínculo do canal ${link.discord}`, "danger-ghost"))));
  if (!cards.length) {
    cards.push(el("li", { className: "card empty", textContent: "Nenhum canal vinculado. Os bots respondem, mas sem o histórico de um projeto." }));
  }
  $("channelList").replaceChildren(...cards);
}

function renderHome() {
  const { bots, channelLinks = [], gateway, defaultHandler } = state.data;
  const online = gateway ? bots.filter((bot) => gateway[bot.discordName]).length : null;
  const found = bots.filter((bot) => bot.tokenPresent).length;
  $("statOnline").textContent = gateway ? `${online}/${bots.length}` : "—";
  $("statOnlineNote").textContent = gateway ? "informado pelo bridge" : "sem dados: bridge parado ou configuração mudou";
  $("statTokens").textContent = `${found}/${bots.length}`;
  $("statTokensNote").textContent = "colado no painel, arquivo ou variável";
  $("statChannels").textContent = String(channelLinks.length);
  const last = state.sync?.state?.lastSyncAt;
  $("statSync").textContent = last ? formatTime(last) : "Sem dados";
  $("statSyncNote").textContent = `Sincronização: ${syncMode()[1].toLowerCase()}`;

  const alerts = [];
  for (const bot of bots) {
    if (bot.tokenPresent === false) alerts.push([`${bot.discordName}: token não encontrado.`, "#tutoriais/token"]);
    else if (gateway && gateway[bot.discordName] === false) alerts.push([`${bot.discordName}: offline.`, "#tutoriais/semresposta"]);
  }
  if (state.sync?.state?.lastError) alerts.push([`Sincronização: ${state.sync.state.lastError}`, "#tutoriais/canais"]);
  const failed = (state.sync?.state?.jobs || []).filter((job) => job.status === "failed").length;
  if (failed) alerts.push([`${failed} canal(is) com falha na sincronização.`, "#atividade"]);
  if (state.data.accessControl?.enabled === false) alerts.push(["A lista de usuários autorizados está desligada. Ajuste em Usuários autorizados.", "#tutoriais/canais"]);
  if (state.data.accessControl?.enabled && !(state.data.accessControl.allowedUserIds || []).length) {
    alerts.push(["A lista de autorizados está ligada e vazia. Inclua o seu ID do Discord.", "#inicio"]);
  }
  if (bots.some((bot) => bot.discordName === "Example bot" || String(bot.agentId || "").startsWith("replace-with-"))) {
    alerts.push(["A configuração ainda é o modelo de exemplo. Cadastre os seus bots e agentes.", "#bots"]);
  }
  if (!channelLinks.length) alerts.push(["Nenhum canal vinculado. Ligue o Discord ao OpenBot.", "#canais"]);
  if (!bots.some((bot) => bot.discordName === defaultHandler)) alerts.push(["Escolha um bot padrão em Preferências.", "#inicio"]);
  $("alerts").replaceChildren(...(alerts.length
    ? alerts.map(([text, href]) => el("li", {}, pill("warn", "Atenção"), ` ${text} `, el("a", { href, textContent: "Como resolver" })))
    : [el("li", { textContent: gateway ? "Nada pendente." : "Nenhum problema de token. A conexão dos bots está sem dados." })]));
}

function renderPrefs() {
  const form = $("prefs");
  const select = form.elements.defaultHandler;
  select.replaceChildren(...state.data.bots.map((bot) => el("option", { value: bot.discordName, textContent: bot.discordName })));
  select.value = state.data.defaultHandler || "";
  const fallback = form.elements.fallbackHandler;
  fallback.replaceChildren(el("option", { value: "", textContent: "(nenhum: o bot padrão responde)" }),
    ...state.data.bots.map((bot) => el("option", { value: bot.discordName, textContent: bot.discordName })));
  fallback.value = state.data.fallbackHandler || "";
  form.elements.replyLanguage.value = state.data.replyLanguage || "";
  form.elements.guildHint.value = state.data.guildHint || "";
  form.elements.waitTimeoutSec.value = state.data.waitTimeoutSec || 1800;
  form.elements.pollIntervalSec.value = state.data.pollIntervalSec || 2;
  form.elements.everyoneResponds.checked = state.data.everyoneResponds !== false;
  form.elements.showThoughts.checked = state.data.showThoughts !== false;
  form.elements.discordHistory.checked = state.data.discordHistory !== false;
  form.elements.taskThreads.checked = state.data.taskThreads !== false;
  form.elements.alerts.checked = state.data.alerts !== false;
  form.elements.slashCommands.checked = state.data.slashCommands !== false;
}

function renderLists() {
  renderHome();
  renderBots();
  renderChannels();
  renderSync();
  renderAccess();
}

function setDirty(dirty) {
  state.dirty = dirty;
  $("savebar").hidden = !dirty;
}

function adopt(data) {
  state.data = data;
  setDirty(false);
  renderPrefs();
  renderLists();
}

function changed(message) {
  setDirty(true);
  renderPrefs();
  renderLists();
  say(`${message} Falta salvar.`, "busy");
}

// ---------- diálogo ----------
// validate pode ser assíncrono (ex.: conferir o token): o diálogo espera aberto.
// Campos com advanced: true ficam recolhidos em "Opções avançadas".
function ask({ title, text = "", pickers = [], fields = [], ok = "Confirmar", danger = false, validate }) {
  const dialog = $("dlg");
  const form = $("dlgForm");
  $("dlgTitle").textContent = title;
  $("dlgText").textContent = text;
  $("dlgError").textContent = "";
  $("dlgStatus").textContent = "";
  $("dlgOk").textContent = ok;
  $("dlgOk").className = danger ? "danger" : "primary";
  $("dlgOk").disabled = false;
  const picker = ({ label, items, apply }) => {
    const select = el("select", {}, el("option", { value: "", textContent: items.length ? "Escolher…" : "Lista indisponível: preencha abaixo" }),
      ...items.map((item, i) => el("option", { value: String(i), textContent: item.name })));
    select.disabled = !items.length;
    select.onchange = () => {
      if (!select.value) return;
      for (const [name, value] of Object.entries(apply(items[select.value]))) form.elements[name].value = value;
    };
    return el("label", {}, label, select);
  };
  const input = (field) =>
    el("label", {}, field.label,
      el("input", { name: field.name, type: field.type || "text", value: field.value || "", required: !field.optional, autocomplete: "off", spellcheck: false }),
      field.help && el("small", { textContent: field.help }));
  const advanced = fields.filter((field) => field.advanced);
  $("dlgFields").replaceChildren(...pickers.map(picker), ...fields.filter((field) => !field.advanced).map(input),
    ...(advanced.length
      ? [el("details", { className: "advanced" }, el("summary", { textContent: "Opções avançadas" }), el("div", { className: "grid" }, ...advanced.map(input)))]
      : []));
  return new Promise((resolve) => {
    let result = null;
    let checking = false;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (checking) return;
      const values = {};
      let invalid = null;
      for (const field of fields) {
        const node = form.elements[field.name];
        values[field.name] = node.value.trim();
        const bad = !field.optional && !values[field.name];
        node.setAttribute("aria-invalid", String(bad));
        if (bad) invalid ||= [node, `Preencha: ${field.label}.`];
      }
      if (!invalid && validate) {
        checking = true;
        $("dlgOk").disabled = true;
        $("dlgError").textContent = "";
        try {
          const problem = await validate(values, (message) => ($("dlgStatus").textContent = message));
          if (problem) invalid = [form.elements[problem[0]], problem[1]];
        } finally {
          checking = false;
          $("dlgOk").disabled = false;
          $("dlgStatus").textContent = "";
        }
      }
      if (!dialog.open) return;
      if (invalid) {
        $("dlgError").textContent = invalid[1];
        invalid[0].setAttribute("aria-invalid", "true");
        const box = invalid[0].closest("details");
        if (box) box.open = true;
        invalid[0].focus();
        return;
      }
      result = values;
      dialog.close();
    };
    $("dlgCancel").onclick = () => dialog.close();
    dialog.onclose = () => {
      // O token digitado não fica na página depois que o diálogo fecha.
      for (const node of form.querySelectorAll('input[type="password"]')) node.value = "";
      resolve(result);
    };
    dialog.showModal();
    // Em ações destrutivas, Enter não deve confirmar por engano.
    if (danger) $("dlgCancel").focus();
  });
}

// ---------- bots e canais ----------
// Sem a lista (bridge antigo ou fora do ar), o preenchimento manual continua valendo.
async function loadOptions() {
  say("Buscando agentes e canais…", "busy");
  try {
    const options = await api("/api/options");
    say("Listas carregadas.", "ok");
    return options;
  } catch {
    say("Não foi possível buscar as listas. Preencha à mão.", "error");
    return {};
  }
}

// Formato de token do Discord: três blocos longos separados por ponto (igual ao servidor).
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}$/;
const TOKEN_LIKE = /[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}/;
// Separa por vírgula, sem vazios nem repetidos ("Tela" e "tela" contam como um só).
function splitList(text) {
  const seen = new Set();
  return String(text || "").split(",").map((item) => item.trim()).filter((item) => {
    const key = item.toLowerCase();
    if (!item || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function editBot(index) {
  const current = state.data.bots[index] || {};
  const others = state.data.bots.filter((_, i) => i !== index);
  const options = await loadOptions();
  let saved = null;
  const values = await ask({
    pickers: [{ label: "Agente OpenBot", items: options.agents || [], apply: (item) => ({ agentName: item.name, agentId: item.id }) }],
    title: index == null ? "Adicionar bot" : `Editar ${current.discordName}`,
    ok: index == null ? "Adicionar" : "Aplicar",
    fields: [
      { name: "discordName", label: "Nome do bot no Discord", value: current.discordName },
      { name: "agentName", label: "Nome do agente OpenBot", value: current.agentName },
      { name: "agentId", label: "ID do agente OpenBot", value: current.agentId },
      { name: "token", type: "password", optional: true,
        label: current.tokenPresent ? "Token do bot (já encontrado: cole só para trocar)" : "Token do bot",
        help: "Fica só neste computador, na pasta de dados (tokens/), e é conferido com o Discord. Em branco mantém o atual." },
      { name: "keywords", label: "Assuntos deste bot, separados por vírgula", value: (current.keywords || []).join(", "), optional: true,
        help: "Mensagem sem nome vai ao bot do assunto citado. Use * para variações: program* vale para programa e programação." },
      { name: "aliases", label: "Apelidos separados por vírgula", value: (current.aliases || []).join(", "), optional: true },
      { name: "tokenEnv", label: "Variável de ambiente do token", value: current.tokenEnv, optional: true, advanced: true,
        help: "Em branco, é criada a partir do nome. Também dá nome ao arquivo em tokens/." },
      { name: "tokenFile", label: "Caminho de um arquivo com o token", value: current.tokenFile, optional: true, advanced: true,
        help: "Só o caminho, nunca o token. Colar um token acima substitui este caminho." },
    ],
    async validate(v, status) {
      for (const name of Object.keys(v)) {
        if (name !== "token" && TOKEN_LIKE.test(v[name])) {
          $("dlgForm").elements[name].value = "";
          return [name, "Isso parece um token e foi apagado deste campo. Cole-o em “Token do bot”."];
        }
      }
      if (others.some((b) => b.discordName.toLowerCase() === v.discordName.toLowerCase())) return ["discordName", "Já existe um bot com esse nome."];
      if (others.some((b) => b.agentId === v.agentId)) return ["agentId", "Esse agente já está ligado a outro bot."];
      const env = v.tokenEnv || envName(v.discordName);
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(env)) return ["tokenEnv", "Use só letras sem acento, números e _ (sem começar por número)."];
      if (others.some((b) => b.tokenEnv === env)) return ["tokenEnv", "Essa variável já é usada por outro bot."];
      if (!v.token) return null;
      if (!TOKEN_FORMAT.test(v.token)) return ["token", "Isso não parece um token de bot. Copie em Developer Portal > Bot > Reset Token."];
      status("Conferindo o token com o Discord…");
      try {
        saved = await api("/api/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tokenEnv: env, token: v.token }),
        });
      } catch (error) {
        return ["token", error.message];
      }
      return null;
    },
  });
  if (!values) return;
  delete values.token;
  const bot = {
    ...current,
    ...values,
    tokenEnv: values.tokenEnv || envName(values.discordName),
    aliases: splitList(values.aliases),
    keywords: splitList(values.keywords),
  };
  if (index == null || values.tokenFile !== (current.tokenFile || "") || bot.tokenEnv !== current.tokenEnv) delete bot.tokenPresent;
  let note = "";
  if (saved) {
    // O token colado vira o arquivo padrão em tokens/; um caminho antigo teria prioridade sobre ele.
    bot.tokenFile = "";
    bot.tokenPresent = true;
    note = saved.verified ? " Token conferido e salvo neste computador." : ` Token salvo neste computador. ${saved.warning || ""}`;
    if (saved.botName && saved.botName.toLowerCase() !== bot.discordName.toLowerCase()) note += ` No Discord, esse token é do bot “${saved.botName}”.`;
  }
  if (index == null) state.data.bots.push(bot);
  else {
    if (state.data.defaultHandler === current.discordName) state.data.defaultHandler = bot.discordName;
    if (state.data.fallbackHandler === current.discordName) state.data.fallbackHandler = bot.discordName;
    state.data.bots[index] = bot;
  }
  changed(`${index == null ? "Bot adicionado." : "Bot alterado."}${note}`);
}

function envName(name) {
  return `DISCORD_TOKEN_${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

async function removeBot(index) {
  const bot = state.data.bots[index];
  if (bot.discordName === state.data.defaultHandler) {
    say("Esse é o bot padrão. Escolha outro em Preferências antes de remover.", "error");
    return;
  }
  if (!(await ask({ title: `Remover ${bot.discordName}?`, text: "Sai da configuração local. O bot e o arquivo do token continuam existindo.", ok: "Remover", danger: true }))) return;
  state.data.bots.splice(index, 1);
  if (state.data.fallbackHandler === bot.discordName) state.data.fallbackHandler = "";
  changed("Bot removido.");
  $("h-bots").focus();
}

async function editChannel(index) {
  const links = (state.data.channelLinks ||= []);
  const current = links[index] || {};
  const clean = (name) => name.replace(/^#/, "").trim().toLowerCase().replace(/\s+/g, "-");
  const options = await loadOptions();
  let picked = null;
  const values = await ask({
    pickers: [
      { label: "Canal do Discord", items: options.discordChannels || [], apply: (item) => { picked = item; return { discord: item.name }; } },
      { label: "Canal do OpenBot", items: options.openbotChannels || [], apply: (item) => ({ openbotName: item.name, openbotId: item.id }) },
    ],
    title: index == null ? "Vincular canal" : "Editar vínculo",
    ok: index == null ? "Vincular" : "Aplicar",
    fields: [
      { name: "discord", label: "Nome do canal no Discord", value: current.discord },
      { name: "openbotName", label: "Nome do canal no OpenBot", value: current.openbotName },
      { name: "openbotId", label: "ID do canal no OpenBot", value: current.openbotId },
    ],
    validate: (v) => links.some((l, i) => i !== index && clean(l.discord) === clean(v.discord))
      ? ["discord", "Esse canal do Discord já tem um vínculo."] : null,
  });
  if (!values) return;
  values.discord = values.discord.replace(/^#/, "");
  if (picked && clean(picked.name) === clean(values.discord)) values.discordId = picked.id;
  if (index == null) links.push(values);
  else {
    const merged = { ...current, ...values };
    // Outro canal do Discord: o ID antigo não vale mais.
    if (!values.discordId && clean(current.discord) !== clean(values.discord)) delete merged.discordId;
    links[index] = merged;
  }
  changed("Vínculo atualizado.");
}

async function removeChannel(index) {
  const link = state.data.channelLinks[index];
  if (!(await ask({ title: `Remover o vínculo de #${link.discord}?`, text: "Os canais continuam existindo nos dois lados.", ok: "Remover", danger: true }))) return;
  state.data.channelLinks.splice(index, 1);
  changed("Vínculo removido.");
  $("h-canais").focus();
}

// ---------- servidor ----------
async function load() {
  say("Carregando configuração…", "busy");
  try {
    adopt(await api("/api/config"));
  } catch (error) {
    if (!state.data) {
      $("loading").hidden = true;
      $("fatal").hidden = false;
      $("fatalText").textContent = error.message;
    }
    throw error;
  }
  $("loading").hidden = true;
  $("fatal").hidden = true;
  $("app").hidden = false;
  say("Configuração carregada.", "ok");
}

async function save() {
  const prefs = $("prefs");
  if (!prefs.checkValidity()) {
    prefs.closest("details").open = true;
    location.hash = "#inicio";
    prefs.reportValidity();
    throw new Error("Revise as preferências antes de salvar.");
  }
  say("Salvando…", "busy");
  adopt(await api("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(state.data),
  }));
  say("Configuração salva. O bridge usa as mudanças depois de reiniciar.", "ok");
}

const actions = {
  "add-bot": () => editBot(null),
  "add-channel": () => editChannel(null),
  access: () => editAccess(),
  async restart() {
    if (state.dirty) await save();
    if (!(await ask({ title: "Reiniciar o bridge?", text: "Os bots ficam fora do ar por alguns instantes. Se houver pedido em andamento, o reinício é recusado.", ok: "Reiniciar" }))) return;
    say("Pedindo reinício…", "busy");
    const result = await api("/api/restart", { method: "POST" });
    say(`${result.message || "Reinício solicitado."} Acompanhe a situação em Ações.`, "ok");
    loadBridge();
  },
  activity: () => Promise.all([loadEvents(), loadSync()]),
  save,
  async reload() {
    if (state.dirty && !(await ask({ title: "Descartar mudanças?", text: "O que não foi salvo será perdido.", ok: "Descartar", danger: true }))) return;
    await load();
  },
  async restore() {
    if (!(await ask({ title: "Restaurar a configuração anterior?", text: "Substitui a atual pela versão guardada em bots.previous.json. Mudanças não salvas são perdidas.", ok: "Restaurar", danger: true }))) return;
    say("Restaurando…", "busy");
    adopt(await api("/api/restore", { method: "POST" }));
    say("Configuração anterior restaurada.", "ok");
  },
  async check() {
    await save();
    say("Validando… pode levar alguns segundos.", "busy");
    $("output").hidden = true;
    const result = await api("/api/check");
    location.hash = "#inicio";
    $("output").textContent = result.output || "A validação não devolveu detalhes.";
    $("output").hidden = false;
    $("output").scrollIntoView({ block: "nearest" });
    say(result.ok ? "Validação sem pendências." : "Validação com pendências. Veja o resultado em Ações.", result.ok ? "ok" : "error");
  },
  async start() {
    await save();
    say("Pedindo para iniciar…", "busy");
    await api("/api/start", { method: "POST" });
    say("Início solicitado. Isso não confirma que os bots conectaram, nem reinicia um bridge já rodando. Acompanhe “Bots online”.", "ok");
  },
};

async function run(name) {
  if (state.busy) return;
  state.busy = true;
  const buttons = document.querySelectorAll("[data-action]");
  const trigger = document.activeElement;
  buttons.forEach((b) => (b.disabled = true));
  try {
    await actions[name]();
  } catch (error) {
    say(error.message, "error");
  } finally {
    state.busy = false;
    buttons.forEach((b) => (b.disabled = false));
    if (document.activeElement === document.body && trigger?.isConnected && trigger.offsetParent) trigger.focus({ preventScroll: true });
  }
}

// ---------- sincronização de canais ----------
function formatTime(value) {
  const date = new Date(typeof value === "number" && value < 1e12 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? "Sem data" : date.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

const DIRECTIONS = { "openbot-to-discord": "OpenBot → Discord", "discord-to-openbot": "Discord → OpenBot" };
const JOBS = { creating: ["warn", "Criando"], pending: ["warn", "Pendente"], linked: ["ok", "Vinculado"], failed: ["bad", "Falhou"] };

function syncMode() {
  const config = state.data?.channelSync;
  if (!config) return ["off", "Sem dados", "Esta versão do bridge não informa a sincronização."];
  if (!config.enabled) return ["off", "Desligada", "Canais novos não são espelhados."];
  if (!config.apply) return ["warn", "Somente prévia", "Mostra o que seria criado. Nenhum canal é criado."];
  return ["ok", "Criação ligada", "O bridge pode criar canais enquanto estiver rodando."];
}

function syncItem(direction, name, extra, status) {
  return el("li", { className: "card" },
    status && pill(...status),
    el("p", { textContent: `${DIRECTIONS[direction] || direction || ""}: ${name || "canal sem nome"}` }),
    extra && el("p", { className: "meta", textContent: extra }));
}

function notice(title, text) {
  return el("div", { className: "card empty" }, el("h2", { textContent: title }), el("p", { textContent: text }));
}

const EVENTS = { submitted: "Enviado ao agente", accepted: "Aceito pelo OpenBot", finished: "Respondido", failed: "Falhou" };

function fillFilter(id, values) {
  const select = $(id);
  const current = select.value;
  const all = [...new Set([...values, current].filter(Boolean))].sort();
  select.replaceChildren(el("option", { value: "", textContent: "Todos" }), ...all.map((value) => el("option", { value, textContent: value })));
  select.value = current;
}

function renderMetrics() {
  const box = $("metrics");
  if (!box) return;
  const metrics = state.metrics;
  if (!metrics) return box.replaceChildren(notice("Sem métricas ainda", "Os tempos e falhas aparecem depois dos primeiros pedidos."));
  const cards = [
    el("li", { className: "card" }, el("p", { textContent: `${metrics.requests || 0} pedidos` }), el("p", { className: "meta", textContent: `Média ${metrics.avgSec ?? "—"} s · ${metrics.failed || 0} falha(s)` })),
    ...(metrics.agents || []).slice(0, 8).map((item) =>
      el("li", { className: "card" },
        el("p", { textContent: item.agent }),
        el("p", { className: "meta", textContent: `${item.requests} pedido(s) · média ${item.avgSec ?? "—"} s · ${item.failed} falha(s)` }))),
  ];
  box.replaceChildren(el("ul", { className: "cards" }, ...cards));
}

function renderEvents() {
  const box = $("events");
  if (state.eventsError) return box.replaceChildren(notice("Histórico indisponível", state.eventsError));
  if (!state.events) return box.replaceChildren(notice("Carregando pedidos…", ""));
  if (!state.events.length) return box.replaceChildren(notice("Nenhum pedido ainda", "Os pedidos vindos do Discord aparecem aqui."));
  fillFilter("fBot", state.events.map((item) => item.agent));
  fillFilter("fChannel", state.events.map((item) => item.channel));
  const shown = state.events.filter((item) => (!$("fBot").value || item.agent === $("fBot").value)
    && (!$("fChannel").value || item.channel === $("fChannel").value)
    && (!$("fStatus").value || item.event === "failed" || item.status === "needs_attention"));
  if (!shown.length) return box.replaceChildren(notice("Nada com esses filtros", "Mude o bot, o canal ou a situação."));
  box.replaceChildren(el("ul", { className: "plain" }, ...shown.sort((a, b) => b.at - a.at).map((item) =>
    el("li", { className: "card" },
      pill(item.event === "failed" ? "bad" : item.status === "needs_attention" ? "warn" : "off",
        item.status === "needs_attention" ? "Precisa de atenção" : EVENTS[item.event] || String(item.event)),
      el("p", { textContent: `${item.agent || "Bot"} em #${item.channel || "?"}` }),
      el("p", { className: "meta", textContent: [formatTime(item.at), item.elapsed_sec != null && `${item.elapsed_sec} s`, item.error].filter(Boolean).join(" · ") })))));
}

async function loadEvents() {
  const before = JSON.stringify([state.events, state.eventsError]);
  try {
    const activity = await api("/api/activity");
    state.events = activity.events || [];
    state.metrics = activity.metrics || null;
    state.eventsError = null;
    renderMetrics();
  } catch (error) {
    state.events = null;
    state.eventsError = error.status === 404 ? "O painel em execução é antigo. Feche-o e abra de novo." : error.message;
  }
  if (before !== JSON.stringify([state.events, state.eventsError])) renderEvents();
}

function renderSync() {
  const [kind, label, hint] = syncMode();
  const jobs = state.sync?.state?.jobs || [];
  const actions = state.sync?.preview?.actions || [];
  $("syncMode").replaceChildren(pill(kind, label), ` ${hint}`);
  $("preview").replaceChildren(...(actions.length
    ? actions.map((item) => syncItem(item.direction, item.discordName || item.openbotName))
    : [el("li", { className: "meta", textContent: state.sync ? "Nenhuma ação prevista." : "Sem dados de prévia." })]));
  const chatPreview = state.chatSync?.preview;
  const chatMode = $("chatSyncMode");
  const chatList = $("chatPreview");
  if (chatMode && chatList) {
    const apply = Boolean(state.data?.messageSync?.apply);
    chatMode.textContent = apply
      ? "Publicação de chats ligada."
      : "Somente prévia. Nenhum histórico é publicado no Discord.";
    const chats = chatPreview?.chats || [];
    chatList.replaceChildren(...(chats.length
      ? chats.map((chat) => el("li", { textContent: `${chat.name} → #${chat.discordName} (${chat.visibleMessages} mensagens)` }))
      : [el("li", { className: "meta", textContent: "Rode a prévia dos chats para ver o mapeamento." })]));
  }
  const box = $("activity");
  if (state.syncError) box.replaceChildren(notice("Atividade indisponível", state.syncError));
  else if (!state.sync) box.replaceChildren(notice("Carregando atividade…", ""));
  else if (!jobs.length) box.replaceChildren(notice("Nenhuma sincronização registrada", "Canais criados ou pendentes aparecem aqui."));
  else {
    box.replaceChildren(el("ul", { className: "plain" }, ...[...jobs].reverse().map((job) =>
      syncItem(job.direction, job.discordName || job.openbotName,
        [job.updatedAt && formatTime(job.updatedAt), job.error].filter(Boolean).join(" · "),
        JOBS[job.status] || ["off", String(job.status)]))));
  }
}

async function loadSync() {
  const before = JSON.stringify([state.sync, state.syncError]);
  try {
    state.sync = await api("/api/sync");
    try { state.chatSync = await api("/api/message-sync"); } catch { state.chatSync = null; }
    state.syncError = null;
  } catch (error) {
    state.sync = null;
    state.syncError = error.status === 404 ? "O painel em execução é antigo. Feche-o e abra de novo." : error.message;
  }
  if (state.data && before !== JSON.stringify([state.sync, state.syncError])) {
    renderHome();
    renderSync();
  }
}

async function loadBridge() {
  let text;
  try {
    const bridge = await api("/api/bridge");
    text = bridge.running
      ? `Bridge rodando${bridge.startedAt ? ` desde ${formatTime(bridge.startedAt)}` : ""}.`
      : "Bridge parado.";
  } catch {
    text = "Situação do bridge sem dados.";
  }
  $("bridgeState").textContent = text;
}

// Atualiza só a situação ao vivo, sem tocar no que está sendo editado.
async function refresh() {
  if (document.hidden || state.busy || !state.data || $("dlg").open) return;
  try {
    loadSync();
    loadBridge();
    if (!$("view-atividade").hidden) loadEvents();
    const fresh = await api("/api/config");
    if (state.busy || $("dlg").open) return;
    if (fresh.revision !== state.data.revision) {
      if (state.dirty) return say("O arquivo mudou fora do painel. Descarte para recarregar antes de salvar.", "error");
      adopt(fresh);
      return say("A configuração foi atualizada fora do painel.", "ok");
    }
    const snapshot = () => JSON.stringify([state.data.gateway, state.data.bots.map((b) => b.tokenPresent)]);
    const before = snapshot();
    state.data.gateway = fresh.gateway;
    for (const bot of state.data.bots) {
      const match = fresh.bots.find((item) => item.agentId === bot.agentId && item.tokenFile === (bot.tokenFile || "") && item.tokenEnv === bot.tokenEnv);
      if (match) bot.tokenPresent = match.tokenPresent;
    }
    // Só redesenha quando algo mudou, para não tirar o foco do teclado.
    if (snapshot() !== before) renderLists();
  } catch (error) {
    say(error.message, "error");
  }
}

document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-action]");
  if (target) run(target.dataset.action);
});
$("retry").onclick = () => load().catch((error) => say(error.message, "error"));
$("botSearch").oninput = renderBots;
for (const id of ["fBot", "fChannel", "fStatus"]) $(id).onchange = renderEvents;
$("prefs").onsubmit = (event) => event.preventDefault();
$("prefs").oninput = () => {
  const { elements } = $("prefs");
  state.data.guildHint = elements.guildHint.value.trim();
  state.data.defaultHandler = elements.defaultHandler.value;
  state.data.fallbackHandler = elements.fallbackHandler.value;
  state.data.replyLanguage = elements.replyLanguage.value.trim();
  state.data.waitTimeoutSec = Number(elements.waitTimeoutSec.value);
  state.data.pollIntervalSec = Number(elements.pollIntervalSec.value);
  state.data.everyoneResponds = elements.everyoneResponds.checked;
  state.data.showThoughts = elements.showThoughts.checked;
  state.data.discordHistory = elements.discordHistory.checked;
  state.data.taskThreads = elements.taskThreads.checked;
  state.data.alerts = elements.alerts.checked;
  state.data.slashCommands = elements.slashCommands.checked;
  setDirty(true);
  renderHome();
  renderBots();
};
addEventListener("hashchange", () => route());
addEventListener("beforeunload", (event) => {
  if (state.dirty) event.preventDefault();
});
setInterval(refresh, 10000);

load().then(() => { route(false); loadSync(); loadBridge(); }).catch((error) => say(error.message, "error"));

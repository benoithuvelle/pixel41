"use strict";
/* Atelier Poterie — gestionnaire de pièces, émaux, terres et cuissons. Données stockées sur l'appareil (IndexedDB). */

const STAGES = [
  { id: "faconnage", label: "Façonnage", emoji: "🤲" },
  { id: "sechage", label: "Séchage", emoji: "🌬️" },
  { id: "biscuit", label: "Biscuit", emoji: "🧱" },
  { id: "emaillage", label: "Émaillage", emoji: "🎨" },
  { id: "cuisson", label: "Cuisson émail", emoji: "🔥" },
  { id: "termine", label: "Terminé", emoji: "✨" },
  { id: "casse", label: "Cassé / raté", emoji: "💔" },
];
const FLOW = STAGES.filter((s) => s.id !== "casse").map((s) => s.id);
const TECHNIQUES = ["Tournage", "Modelage", "Plaque", "Colombin", "Pincé", "Moulage", "Autre"];
const FIRING_TYPES = ["Biscuit", "Émail", "Raku", "Grès haute température", "Autre"];
const stage = (id) => STAGES.find((s) => s.id === id) || STAGES[0];
const stageColor = (id) => `var(--s-${id})`;

/* ---------- Stockage (IndexedDB) ---------- */
const DB_NAME = "atelier-poterie";
let dbp;
function db() {
  if (!dbp)
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const s of ["pieces", "glazes", "clays", "firings", "photos"]) d.createObjectStore(s, { keyPath: "id" });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => res(out && "result" in out ? out.result : out);
    t.onerror = () => rej(t.error);
  });
}
const getAll = (s) => tx(s, "readonly", (o) => o.getAll());
const put = (s, v) => tx(s, "readwrite", (o) => o.put(v));
const del = (s, id) => tx(s, "readwrite", (o) => o.delete(id));
const getOne = (s, id) => tx(s, "readonly", (o) => o.get(id));

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }) : "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/* ---------- État ---------- */
const S = { tab: "pieces", pieces: [], glazes: [], clays: [], firings: [], q: "", filter: "all", sort: "updated" };
const photoUrls = new Map();
async function photoUrl(id) {
  if (!id) return null;
  if (photoUrls.has(id)) return photoUrls.get(id);
  const p = await getOne("photos", id);
  if (!p) return null;
  const u = URL.createObjectURL(p.blob);
  photoUrls.set(id, u);
  return u;
}
async function loadAll() {
  [S.pieces, S.glazes, S.clays, S.firings] = await Promise.all(["pieces", "glazes", "clays", "firings"].map(getAll));
}

const $ = (sel, el = document) => el.querySelector(sel);
const main = $("#main");
function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2200);
}

/* ---------- Photos ---------- */
function pickImage() {
  return new Promise((res) => {
    const inp = $("#fileIn");
    inp.value = "";
    inp.onchange = () => res(inp.files[0] || null);
    inp.click();
  });
}
async function compress(file, max = 1400) {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return file;
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob((b) => r(b || file), "image/jpeg", 0.82));
}
async function savePhoto(file) {
  const blob = await compress(file);
  const id = uid();
  await put("photos", { id, blob });
  return id;
}

/* ---------- Rendu principal ---------- */
const TITLES = { pieces: "Pièces", glazes: "Émaux", clays: "Terres", firings: "Cuissons", stats: "Bilan" };
async function render() {
  $("#title").textContent = TITLES[S.tab];
  document.querySelectorAll("nav.tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === S.tab));
  $("#fab").classList.toggle("hidden", S.tab === "stats");
  renderToolbar();
  if (S.tab === "pieces") await renderPieces();
  else if (S.tab === "glazes") await renderLibrary("glazes");
  else if (S.tab === "clays") await renderLibrary("clays");
  else if (S.tab === "firings") renderFirings();
  else renderStats();
}

function renderToolbar() {
  const tb = $("#toolbar");
  if (S.tab === "stats") return (tb.innerHTML = "");
  const ph = { pieces: "Rechercher une pièce, un émail, une terre…", glazes: "Rechercher un émail…", clays: "Rechercher une terre…", firings: "Rechercher une cuisson…" }[S.tab];
  let html = `<div class="search"><input id="q" type="search" placeholder="${ph}" value="${esc(S.q)}">`;
  if (S.tab === "pieces")
    html += `<select id="sort" style="width:auto"><option value="updated">Récentes</option><option value="created">Création</option><option value="title">A → Z</option><option value="stage">Étape</option></select>`;
  html += `</div>`;
  if (S.tab === "pieces") {
    const counts = Object.fromEntries(STAGES.map((s) => [s.id, S.pieces.filter((p) => p.stage === s.id).length]));
    html += `<div class="chips"><button class="chip ${S.filter === "all" ? "on" : ""}" data-f="all">Toutes · ${S.pieces.length}</button>
      <button class="chip ${S.filter === "encours" ? "on" : ""}" data-f="encours">En cours · ${S.pieces.filter((p) => !["termine", "casse"].includes(p.stage)).length}</button>
      <button class="chip ${S.filter === "fav" ? "on" : ""}" data-f="fav">★ Favoris</button>
      ${STAGES.map((s) => `<button class="chip ${S.filter === s.id ? "on" : ""}" data-f="${s.id}">${s.emoji} ${s.label} · ${counts[s.id]}</button>`).join("")}</div>`;
  }
  tb.innerHTML = html;
  const q = $("#q");
  q.oninput = () => {
    S.q = q.value;
    render().then(() => {
      const n = $("#q");
      n.focus();
      n.setSelectionRange(n.value.length, n.value.length);
    });
  };
  if ($("#sort")) {
    $("#sort").value = S.sort;
    $("#sort").onchange = (e) => ((S.sort = e.target.value), render());
  }
  tb.querySelectorAll("[data-f]").forEach((b) => (b.onclick = () => ((S.filter = b.dataset.f), render())));
}

const nameOf = (list, id) => list.find((x) => x.id === id)?.name || "";
function pieceText(p) {
  return [p.title, p.technique, p.notes, nameOf(S.clays, p.clayId), ...(p.glazeIds || []).map((g) => nameOf(S.glazes, g)), stage(p.stage).label].join(" ").toLowerCase();
}

async function renderPieces() {
  const q = S.q.trim().toLowerCase();
  let list = S.pieces.filter((p) => {
    if (S.filter === "encours" && ["termine", "casse"].includes(p.stage)) return false;
    if (S.filter === "fav" && !p.fav) return false;
    if (!["all", "encours", "fav"].includes(S.filter) && p.stage !== S.filter) return false;
    return !q || pieceText(p).includes(q);
  });
  const by = {
    updated: (a, b) => b.updated.localeCompare(a.updated),
    created: (a, b) => b.created.localeCompare(a.created),
    title: (a, b) => a.title.localeCompare(b.title, "fr"),
    stage: (a, b) => FLOW.indexOf(a.stage) - FLOW.indexOf(b.stage),
  }[S.sort];
  list.sort(by);
  if (!list.length) {
    main.innerHTML = S.pieces.length
      ? `<div class="empty"><div class="big">🔍</div>Aucune pièce ne correspond.</div>`
      : `<div class="empty"><div class="big">🏺</div><p><b>Votre atelier est vide.</b></p><p>Ajoutez votre première pièce avec le bouton +.<br>Photographiez-la à chaque étape, du façonnage à la cuisson.</p><button class="btn" id="demo">Charger des exemples</button></div>`;
    $("#demo") && ($("#demo").onclick = loadDemo);
    return;
  }
  const urls = await Promise.all(list.map((p) => photoUrl(p.photos?.[p.photos.length - 1]?.id)));
  main.innerHTML = `<div class="grid">${list
    .map((p, i) => {
      const s = stage(p.stage);
      return `<button class="card" data-id="${p.id}"><div class="ph" style="${urls[i] ? `background-image:url(${urls[i]})` : ""}">${urls[i] ? "" : "🏺"}</div>
      <div class="bd"><div class="t">${p.fav ? "★ " : ""}${esc(p.title)}</div>
      <div class="m">${esc(nameOf(S.clays, p.clayId) || p.technique || "")}</div>
      <div style="margin-top:6px"><span class="badge" style="background:${stageColor(s.id)}">${s.emoji} ${s.label}</span></div></div></button>`;
    })
    .join("")}</div>`;
  main.querySelectorAll(".card").forEach((c) => (c.onclick = () => openPiece(c.dataset.id)));
}

async function renderLibrary(kind) {
  const q = S.q.trim().toLowerCase();
  const list = S[kind].filter((x) => !q || [x.name, x.brand, x.notes, x.cone, x.color].join(" ").toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name, "fr"));
  if (!list.length) {
    main.innerHTML = `<div class="empty"><div class="big">${kind === "glazes" ? "🎨" : "🟫"}</div>${
      S[kind].length ? "Aucun résultat." : kind === "glazes" ? "Aucun émail. Ajoutez vos émaux pour les retrouver sur vos pièces." : "Aucune terre. Ajoutez vos argiles (grès, faïence, porcelaine…)."
    }</div>`;
    return;
  }
  const urls = await Promise.all(list.map((x) => photoUrl(x.photoId)));
  main.innerHTML = `<div class="list">${list
    .map((x, i) => {
      const uses = S.pieces.filter((p) => (kind === "glazes" ? (p.glazeIds || []).includes(x.id) : p.clayId === x.id)).length;
      const meta = [x.brand, x.cone && `Cône ${x.cone}`, kind === "clays" && x.shrink && `Retrait ${x.shrink} %`, `${uses} pièce${uses > 1 ? "s" : ""}`].filter(Boolean).join(" · ");
      return `<button class="item" data-id="${x.id}"><div class="swatch" style="background-color:${esc(x.color || "")};${urls[i] ? `background-image:url(${urls[i]})` : ""}"></div>
      <div class="grow"><div style="font-weight:700">${esc(x.name)}</div><div style="font-size:13px;color:var(--muted)">${esc(meta)}</div></div><span>›</span></button>`;
    })
    .join("")}</div>`;
  main.querySelectorAll(".item").forEach((b) => (b.onclick = () => openLib(kind, b.dataset.id)));
}

function renderFirings() {
  const q = S.q.trim().toLowerCase();
  const list = S.firings.filter((f) => !q || [f.type, f.kiln, f.cone, f.notes].join(" ").toLowerCase().includes(q)).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  if (!list.length) {
    main.innerHTML = `<div class="empty"><div class="big">🔥</div>${S.firings.length ? "Aucun résultat." : "Aucune cuisson enregistrée.<br>Notez vos fournées : type, cône, four et pièces enfournées."}</div>`;
    return;
  }
  main.innerHTML = `<div class="list">${list
    .map(
      (f) => `<button class="item" data-id="${f.id}"><div class="swatch" style="display:grid;place-items:center;font-size:22px">🔥</div>
    <div class="grow"><div style="font-weight:700">${esc(f.type)}${f.cone ? ` · cône ${esc(f.cone)}` : ""}</div>
    <div style="font-size:13px;color:var(--muted)">${fmtDate(f.date)}${f.kiln ? " · " + esc(f.kiln) : ""} · ${(f.pieceIds || []).length} pièce(s)</div></div><span>›</span></button>`
    )
    .join("")}</div>`;
  main.querySelectorAll(".item").forEach((b) => (b.onclick = () => openFiring(b.dataset.id)));
}

function renderStats() {
  const P = S.pieces;
  const done = P.filter((p) => p.stage === "termine").length;
  const broken = P.filter((p) => p.stage === "casse").length;
  const wip = P.length - done - broken;
  const rate = done + broken ? Math.round((done / (done + broken)) * 100) : 0;
  const max = Math.max(1, ...STAGES.map((s) => P.filter((p) => p.stage === s.id).length));
  const topG = S.glazes.map((g) => [g.name, P.filter((p) => (p.glazeIds || []).includes(g.id)).length]).filter((x) => x[1]).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const topC = S.clays.map((c) => [c.name, P.filter((p) => p.clayId === c.id).length]).filter((x) => x[1]).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const m = Math.max(1, ...topG.map((x) => x[1]), ...topC.map((x) => x[1]));
  const bars = (rows, color) => rows.map(([n, v]) => `<div class="bar"><span style="width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(n)}</span><div class="tr"><i style="width:${(v / m) * 100}%;background:${color}"></i></div><b>${v}</b></div>`).join("") || `<p style="color:var(--muted);font-size:14px">Rien pour l'instant.</p>`;
  main.innerHTML = `<div class="stats">
    <div class="stat"><b>${P.length}</b>pièces</div><div class="stat"><b>${wip}</b>en cours</div>
    <div class="stat"><b>${done}</b>terminées</div><div class="stat"><b>${rate} %</b>de réussite</div>
    <div class="stat"><b>${S.firings.length}</b>cuissons</div><div class="stat"><b>${S.glazes.length}</b>émaux</div></div>
    <h3>Par étape</h3>${STAGES.map((s) => {
      const v = P.filter((p) => p.stage === s.id).length;
      return `<div class="bar"><span style="width:110px">${s.emoji} ${s.label}</span><div class="tr"><i style="width:${(v / max) * 100}%;background:${stageColor(s.id)}"></i></div><b>${v}</b></div>`;
    }).join("")}
    <h3>Émaux les plus utilisés</h3>${bars(topG, "var(--s-emaillage)")}
    <h3>Terres les plus utilisées</h3>${bars(topC, "var(--s-faconnage)")}
    <h3>Sauvegarde</h3>
    <p style="color:var(--muted);font-size:14px;margin-top:0">Vos données restent sur cet appareil. Exportez-les régulièrement (photos comprises) pour les sauvegarder ou les transférer.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="exp">⬆️ Exporter</button><button class="btn" id="imp">⬇️ Importer</button><button class="btn" id="csv">📄 Export CSV</button></div>
    <h3>Installer l'application</h3>
    <p style="color:var(--muted);font-size:14px;margin-top:0">iPhone / iPad : Partager → « Sur l'écran d'accueil ». Android / ordinateur : menu du navigateur → « Installer l'application ». L'app fonctionne ensuite hors ligne.</p>`;
  $("#exp").onclick = exportData;
  $("#imp").onclick = importData;
  $("#csv").onclick = exportCsv;
}

/* ---------- Feuilles (formulaires) ---------- */
function sheet(title, body, { onSave, onDelete, saveLabel = "Enregistrer" } = {}) {
  const el = document.createElement("div");
  el.className = "sheet";
  el.innerHTML = `<header><button class="icon-btn" data-close>✕</button><h2>${esc(title)}</h2>${onSave ? `<button class="btn primary small" data-save>${saveLabel}</button>` : `<span style="width:40px"></span>`}</header>
  <main>${body}${onDelete ? `<div style="margin-top:28px"><button class="btn danger" data-del style="width:100%">Supprimer</button></div>` : ""}</main>`;
  document.body.appendChild(el);
  document.body.style.overflow = "hidden";
  const close = () => {
    el.remove();
    if (!document.querySelector(".sheet")) document.body.style.overflow = "";
  };
  el.querySelector("[data-close]").onclick = close;
  if (onSave) el.querySelector("[data-save]").onclick = async () => { if ((await onSave(el)) !== false) { close(); await loadAll(); render(); } };
  if (onDelete) el.querySelector("[data-del]").onclick = async () => { if (confirm("Supprimer définitivement ?")) { await onDelete(); close(); await loadAll(); render(); } };
  return { el, close };
}

function options(list, sel, empty = "—") {
  return `<option value="">${empty}</option>` + list.slice().sort((a, b) => a.name.localeCompare(b.name, "fr")).map((x) => `<option value="${x.id}" ${x.id === sel ? "selected" : ""}>${esc(x.name)}</option>`).join("");
}

/* Fiche pièce : consultation + édition au même endroit */
async function openPiece(id) {
  const isNew = !id;
  const p = isNew
    ? { id: uid(), title: "", stage: "faconnage", technique: "Tournage", clayId: "", glazeIds: [], photos: [], notes: "", created: new Date().toISOString(), history: [{ stage: "faconnage", date: today() }], weight: "", height: "", width: "", fav: false }
    : structuredClone(S.pieces.find((x) => x.id === id));
  const draw = async () => {
    const urls = await Promise.all(p.photos.map((ph) => photoUrl(ph.id)));
    const idx = FLOW.indexOf(p.stage);
    return `
    <label>Nom de la pièce</label><input id="f-title" value="${esc(p.title)}" placeholder="Bol à thé, vase, assiette…">
    <label>Photos</label>
    <div class="photos">${p.photos.map((ph, i) => `<button class="p" data-ph="${i}" style="background-image:url(${urls[i]})"><small>${stage(ph.stage).label}</small></button>`).join("")}
      <button class="p add" id="addPh" title="Ajouter une photo">📷</button></div>
    <label>Étape</label>
    <div class="timeline">${FLOW.map((s, i) => `<div style="${p.stage !== "casse" && i <= idx ? `background:${stageColor(p.stage)}` : ""}"></div>`).join("")}</div>
    <div class="stagebar">${STAGES.map((s) => `<button class="chip ${p.stage === s.id ? "on" : ""}" data-st="${s.id}" style="${p.stage === s.id ? `background:${stageColor(s.id)};border-color:${stageColor(s.id)}` : ""}">${s.emoji} ${s.label}</button>`).join("")}</div>
    ${idx >= 0 && idx < FLOW.length - 1 ? `<button class="btn primary" id="next" style="width:100%;margin-top:10px">Passer à « ${stage(FLOW[idx + 1]).label} » →</button>` : ""}
    <div class="row2"><div><label>Technique</label><select id="f-tech">${TECHNIQUES.map((t) => `<option ${t === p.technique ? "selected" : ""}>${t}</option>`).join("")}</select></div>
    <div><label>Terre</label><select id="f-clay">${options(S.clays, p.clayId)}</select></div></div>
    <label>Émaux</label>
    <div class="multi">${S.glazes.length ? S.glazes.map((g) => `<button class="chip ${p.glazeIds.includes(g.id) ? "on" : ""}" data-gl="${g.id}"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${esc(g.color || "#ccc")};margin-right:4px"></span>${esc(g.name)}</button>`).join("") : `<span style="color:var(--muted);font-size:14px">Ajoutez des émaux dans l'onglet Émaux.</span>`}</div>
    <div class="row2" style="grid-template-columns:1fr 1fr 1fr"><div><label>Hauteur (cm)</label><input id="f-h" inputmode="decimal" value="${esc(p.height)}"></div><div><label>Diamètre (cm)</label><input id="f-w" inputmode="decimal" value="${esc(p.width)}"></div><div><label>Poids (g)</label><input id="f-wt" inputmode="decimal" value="${esc(p.weight)}"></div></div>
    <label>Notes</label><textarea id="f-notes" placeholder="Épaisseur, décor, application de l'émail, résultat…">${esc(p.notes)}</textarea>
    <label style="display:flex;align-items:center;gap:8px;color:var(--ink);font-size:15px"><input type="checkbox" id="f-fav" style="width:auto" ${p.fav ? "checked" : ""}> ★ Favori</label>
    ${p.history?.length ? `<h3>Historique</h3><ul class="hist">${p.history.slice().reverse().map((h) => `<li>${fmtDate(h.date)} — ${stage(h.stage).emoji} ${stage(h.stage).label}</li>`).join("")}</ul>` : ""}`;
  };
  const collect = (el) => {
    p.title = $("#f-title", el).value.trim();
    p.technique = $("#f-tech", el).value;
    p.clayId = $("#f-clay", el).value;
    p.height = $("#f-h", el).value;
    p.width = $("#f-w", el).value;
    p.weight = $("#f-wt", el).value;
    p.notes = $("#f-notes", el).value;
    p.fav = $("#f-fav", el).checked;
  };
  const setStage = (s) => {
    if (s === p.stage) return;
    p.stage = s;
    p.history = [...(p.history || []), { stage: s, date: today() }];
  };
  const { el } = sheet(isNew ? "Nouvelle pièce" : p.title || "Pièce", await draw(), {
    onSave: async (el) => {
      collect(el);
      if (!p.title) p.title = `Pièce du ${fmtDate(new Date())}`;
      p.updated = new Date().toISOString();
      await put("pieces", p);
      toast("Pièce enregistrée");
    },
    onDelete: isNew ? null : async () => { for (const ph of p.photos) await del("photos", ph.id); await del("pieces", p.id); },
  });
  const body = el.querySelector("main");
  const tail = body.querySelector("[data-del]")?.parentElement;
  const rebind = async () => {
    collect(el);
    const html = await draw();
    body.innerHTML = html;
    if (tail) body.appendChild(tail);
    bind();
  };
  const bind = () => {
    body.querySelectorAll("[data-st]").forEach((b) => (b.onclick = () => (setStage(b.dataset.st), rebind())));
    $("#next", body) && ($("#next", body).onclick = () => (setStage(FLOW[FLOW.indexOf(p.stage) + 1]), rebind()));
    body.querySelectorAll("[data-gl]").forEach((b) => (b.onclick = () => {
      const g = b.dataset.gl;
      p.glazeIds = p.glazeIds.includes(g) ? p.glazeIds.filter((x) => x !== g) : [...p.glazeIds, g];
      rebind();
    }));
    $("#addPh", body).onclick = async () => {
      const f = await pickImage();
      if (!f) return;
      const pid = await savePhoto(f);
      p.photos.push({ id: pid, stage: p.stage, date: today() });
      rebind();
    };
    body.querySelectorAll("[data-ph]").forEach((b) => (b.onclick = async () => {
      const i = +b.dataset.ph;
      const ph = p.photos[i];
      viewer(await photoUrl(ph.id), `${stage(ph.stage).label} · ${fmtDate(ph.date)}`, async () => {
        await del("photos", ph.id);
        p.photos.splice(i, 1);
        rebind();
      });
    }));
  };
  bind();
}

function viewer(url, caption, onDelete) {
  const v = document.createElement("div");
  v.className = "viewer";
  v.innerHTML = `<img src="${url}" alt=""><div class="bar2"><button data-x>✕ Fermer</button><span style="color:#fff;align-self:center;font-size:14px">${esc(caption)}</span><button data-d>🗑 Supprimer</button></div>`;
  document.body.appendChild(v);
  v.querySelector("[data-x]").onclick = () => v.remove();
  v.querySelector("[data-d]").onclick = async () => { if (confirm("Supprimer cette photo ?")) { await onDelete(); v.remove(); } };
}

async function openLib(kind, id) {
  const isNew = !id;
  const x = isNew ? { id: uid(), name: "", brand: "", cone: "", color: kind === "glazes" ? "#4f7cac" : "#b08968", notes: "", shrink: "", photoId: "" } : structuredClone(S[kind].find((y) => y.id === id));
  const label = kind === "glazes" ? "émail" : "terre";
  const draw = async () => {
    const u = await photoUrl(x.photoId);
    const used = S.pieces.filter((p) => (kind === "glazes" ? (p.glazeIds || []).includes(x.id) : p.clayId === x.id));
    return `<label>Nom</label><input id="l-name" value="${esc(x.name)}" placeholder="${kind === "glazes" ? "Céladon, Tenmoku, Blanc satiné…" : "Grès chamotté, Porcelaine, Faïence rouge…"}">
    <div class="row2"><div><label>Marque / recette</label><input id="l-brand" value="${esc(x.brand)}"></div><div><label>Cône / température</label><input id="l-cone" value="${esc(x.cone)}" placeholder="6, 1280 °C…"></div></div>
    <div class="row2"><div><label>Couleur</label><input type="color" id="l-color" value="${esc(x.color)}" style="height:46px;padding:4px"></div>
    ${kind === "clays" ? `<div><label>Retrait (%)</label><input id="l-shrink" inputmode="decimal" value="${esc(x.shrink)}"></div>` : "<div></div>"}</div>
    <label>Photo ${kind === "glazes" ? "(carreau test)" : ""}</label>
    <div class="photos">${u ? `<button class="p" id="lph" style="background-image:url(${u})"></button>` : ""}<button class="p add" id="laddph">📷</button></div>
    <label>Notes</label><textarea id="l-notes" placeholder="${kind === "glazes" ? "Recette, nombre de couches, comportement en cuisson…" : "Fournisseur, plasticité, température de cuisson…"}">${esc(x.notes)}</textarea>
    ${!isNew ? `<h3>Pièces (${used.length})</h3>${used.map((p) => `<div class="chip" style="display:inline-block;margin:2px">${esc(p.title)}</div>`).join("") || `<p style="color:var(--muted);font-size:14px">Aucune pièce.</p>`}` : ""}`;
  };
  const collect = (el) => {
    x.name = $("#l-name", el).value.trim();
    x.brand = $("#l-brand", el).value.trim();
    x.cone = $("#l-cone", el).value.trim();
    x.color = $("#l-color", el).value;
    x.notes = $("#l-notes", el).value;
    if ($("#l-shrink", el)) x.shrink = $("#l-shrink", el).value;
  };
  const { el } = sheet(isNew ? `Nouvel${kind === "glazes" ? " émail" : "le terre"}` : x.name, await draw(), {
    onSave: async (el) => {
      collect(el);
      if (!x.name) return alert(`Donnez un nom à cet${kind === "glazes" ? " émail" : "te terre"}.`), false;
      await put(kind, x);
      toast(`${label[0].toUpperCase() + label.slice(1)} enregistré${kind === "clays" ? "e" : ""}`);
    },
    onDelete: isNew ? null : async () => { if (x.photoId) await del("photos", x.photoId); await del(kind, x.id); },
  });
  const body = el.querySelector("main");
  const tail = body.querySelector("[data-del]")?.parentElement;
  const bind = () => {
    $("#laddph", body).onclick = async () => {
      const f = await pickImage();
      if (!f) return;
      collect(el);
      if (x.photoId) await del("photos", x.photoId);
      x.photoId = await savePhoto(f);
      body.innerHTML = await draw();
      if (tail) body.appendChild(tail);
      bind();
    };
    $("#lph", body) && ($("#lph", body).onclick = async () => viewer(await photoUrl(x.photoId), x.name, async () => {
      collect(el);
      await del("photos", x.photoId);
      x.photoId = "";
      body.innerHTML = await draw();
      if (tail) body.appendChild(tail);
      bind();
    }));
  };
  bind();
}

async function openFiring(id) {
  const isNew = !id;
  const f = isNew ? { id: uid(), date: today(), type: "Biscuit", cone: "", kiln: "", duration: "", notes: "", pieceIds: [] } : structuredClone(S.firings.find((y) => y.id === id));
  const candidates = S.pieces.filter((p) => p.stage !== "casse" && (f.pieceIds.includes(p.id) || p.stage !== "termine"));
  const body = `<div class="row2"><div><label>Date</label><input type="date" id="fi-date" value="${esc(f.date)}"></div>
    <div><label>Type</label><select id="fi-type">${FIRING_TYPES.map((t) => `<option ${t === f.type ? "selected" : ""}>${t}</option>`).join("")}</select></div></div>
    <div class="row2" style="grid-template-columns:1fr 1fr 1fr"><div><label>Cône / °C</label><input id="fi-cone" value="${esc(f.cone)}"></div><div><label>Four</label><input id="fi-kiln" value="${esc(f.kiln)}"></div><div><label>Durée (h)</label><input id="fi-dur" inputmode="decimal" value="${esc(f.duration)}"></div></div>
    <label>Pièces enfournées</label>
    <div class="multi" id="fi-pieces">${candidates.map((p) => `<button class="chip ${f.pieceIds.includes(p.id) ? "on" : ""}" data-p="${p.id}">${esc(p.title)}</button>`).join("") || `<span style="color:var(--muted);font-size:14px">Aucune pièce en cours.</span>`}</div>
    ${isNew ? `<label style="display:flex;align-items:center;gap:8px;color:var(--ink);font-size:15px"><input type="checkbox" id="fi-adv" style="width:auto" checked> Faire avancer les pièces à l'étape suivante</label>` : ""}
    <label>Notes</label><textarea id="fi-notes" placeholder="Courbe de cuisson, palier, résultat, défauts…">${esc(f.notes)}</textarea>`;
  const { el } = sheet(isNew ? "Nouvelle cuisson" : `Cuisson ${f.type}`, body, {
    onSave: async (el) => {
      f.date = $("#fi-date", el).value;
      f.type = $("#fi-type", el).value;
      f.cone = $("#fi-cone", el).value.trim();
      f.kiln = $("#fi-kiln", el).value.trim();
      f.duration = $("#fi-dur", el).value;
      f.notes = $("#fi-notes", el).value;
      await put("firings", f);
      if (isNew && $("#fi-adv", el)?.checked) {
        const target = f.type === "Biscuit" ? "biscuit" : "termine";
        for (const pid of f.pieceIds) {
          const p = S.pieces.find((x) => x.id === pid);
          if (!p || FLOW.indexOf(p.stage) >= FLOW.indexOf(target)) continue;
          p.stage = target;
          p.history = [...(p.history || []), { stage: target, date: f.date }];
          p.updated = new Date().toISOString();
          await put("pieces", p);
        }
      }
      toast("Cuisson enregistrée");
    },
    onDelete: isNew ? null : () => del("firings", f.id),
  });
  el.querySelectorAll("[data-p]").forEach((b) => (b.onclick = () => {
    const pid = b.dataset.p;
    f.pieceIds = f.pieceIds.includes(pid) ? f.pieceIds.filter((x) => x !== pid) : [...f.pieceIds, pid];
    b.classList.toggle("on");
  }));
}

/* ---------- Import / export ---------- */
const blobToData = (b) => new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
async function exportData() {
  const photos = await getAll("photos");
  const data = { app: "atelier-poterie", version: 1, exported: new Date().toISOString(), pieces: S.pieces, glazes: S.glazes, clays: S.clays, firings: S.firings,
    photos: await Promise.all(photos.map(async (p) => ({ id: p.id, data: await blobToData(p.blob) }))) };
  download(new Blob([JSON.stringify(data)], { type: "application/json" }), `atelier-poterie-${today()}.json`);
}
function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function importData() {
  const inp = $("#importIn");
  inp.value = "";
  inp.onchange = async () => {
    const file = inp.files[0];
    if (!file) return;
    try {
      const d = JSON.parse(await file.text());
      if (d.app !== "atelier-poterie") throw new Error();
      if (!confirm(`Importer ${d.pieces.length} pièces, ${d.glazes.length} émaux, ${d.clays.length} terres ? Les éléments existants de même identifiant seront remplacés.`)) return;
      for (const k of ["pieces", "glazes", "clays", "firings"]) for (const x of d[k] || []) await put(k, x);
      for (const p of d.photos || []) await put("photos", { id: p.id, blob: await (await fetch(p.data)).blob() });
      await loadAll();
      render();
      toast("Import terminé");
    } catch {
      alert("Fichier invalide.");
    }
  };
  inp.click();
}
function exportCsv() {
  const rows = [["Nom", "Étape", "Technique", "Terre", "Émaux", "Hauteur", "Diamètre", "Poids", "Créée", "Notes"]];
  for (const p of S.pieces)
    rows.push([p.title, stage(p.stage).label, p.technique, nameOf(S.clays, p.clayId), (p.glazeIds || []).map((g) => nameOf(S.glazes, g)).join(", "), p.height, p.width, p.weight, p.created.slice(0, 10), p.notes]);
  const csv = rows.map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";")).join("\n");
  download(new Blob(["﻿" + csv], { type: "text/csv" }), `pieces-${today()}.csv`);
}

async function loadDemo() {
  const c1 = { id: uid(), name: "Grès chamotté blanc", brand: "Solargil", cone: "1280 °C", color: "#d8cbb8", shrink: "12", notes: "Bonne tenue au tournage." };
  const c2 = { id: uid(), name: "Faïence rouge", brand: "Ceradel", cone: "1050 °C", color: "#a4522f", shrink: "6", notes: "" };
  const g1 = { id: uid(), name: "Céladon", brand: "Recette maison", cone: "10", color: "#9bbfa6", notes: "2 couches au trempé." };
  const g2 = { id: uid(), name: "Tenmoku", brand: "", cone: "10", color: "#3b2316", notes: "Casse rouille sur les arêtes." };
  const g3 = { id: uid(), name: "Blanc satiné", brand: "", cone: "6", color: "#f1ede4", notes: "" };
  for (const x of [c1, c2]) await put("clays", x);
  for (const x of [g1, g2, g3]) await put("glazes", x);
  const mk = (title, st, clay, glazes, tech, days) => {
    const d = new Date(Date.now() - days * 864e5).toISOString();
    const hist = FLOW.slice(0, Math.max(1, FLOW.indexOf(st) + 1)).map((s, i) => ({ stage: s, date: new Date(Date.now() - (days - i * 3) * 864e5).toISOString().slice(0, 10) }));
    if (st === "casse") hist.push({ stage: "casse", date: today() });
    return { id: uid(), title, stage: st, clayId: clay.id, glazeIds: glazes.map((g) => g.id), technique: tech, photos: [], notes: "", created: d, updated: d, history: hist, height: "", width: "", weight: "", fav: false };
  };
  const ps = [mk("Bol à thé", "termine", c1, [g1], "Tournage", 20), mk("Grand vase", "emaillage", c1, [g2], "Colombin", 14), mk("Assiettes ×4", "biscuit", c1, [g3], "Plaque", 10),
    mk("Tasse à anse", "sechage", c2, [], "Tournage", 4), mk("Petit pichet", "faconnage", c2, [], "Pincé", 1), mk("Saladier", "casse", c1, [g1], "Tournage", 25)];
  ps[0].fav = true;
  for (const p of ps) await put("pieces", p);
  await put("firings", { id: uid(), date: today(), type: "Biscuit", cone: "980 °C", kiln: "Four électrique", duration: "9", notes: "", pieceIds: [ps[2].id] });
  await loadAll();
  render();
}

/* ---------- Démarrage ---------- */
document.querySelectorAll("nav.tabs button").forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; S.q = ""; scrollTo(0, 0); render(); }));
$("#fab").onclick = () => ({ pieces: () => openPiece(), glazes: () => openLib("glazes"), clays: () => openLib("clays"), firings: () => openFiring() })[S.tab]?.();

let installEvt;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; $("#installBtn").classList.remove("hidden"); });
$("#installBtn").onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $("#installBtn").classList.add("hidden"); };
if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

loadAll().then(render);

// Descarga sondeos (Wikipedia) y noticias (RSS) y genera datos.json
// Uso: node scripts/actualizar.mjs [ruta-wikitext-local]
// Sin dependencias: requiere Node 18+ (fetch nativo).

import { readFile, writeFile } from "node:fs/promises";

const UA = "elecciones-espana-dashboard/1.0 (GitHub Actions; proyecto sin ánimo de lucro)";
const WIKI_PAGE = "Opinion_polling_for_the_next_Spanish_general_election";
const SECCIONES = /^=====\s*(20\d\d)[^=]*=====\s*$/gm; // tablas por periodo
const ESCANOS = 350;
const MAYORIA = 176;

const FEEDS = [
  { fuente: "Europa Press", url: "https://www.europapress.es/rss/rss.aspx?ch=00066" },
  { fuente: "El País", url: "https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/section/espana/portada" },
  { fuente: "elDiario.es", url: "https://www.eldiario.es/rss/politica/" },
  { fuente: "Google News", url: "https://news.google.com/rss/search?q=elecciones+generales+Espa%C3%B1a&hl=es&gl=ES&ceid=ES:es" },
];
const FILTRO_NOTICIAS = /elecci|29n|29-n|escaño|sondeo|encuesta|votaci|votar|votos|urnas|participaci|escrutinio|congreso|campaña|candidat|feijóo|sánchez|abascal|investidura|pacto/i;

// Nombres cortos y colores por partido (fallback: gris)
const PARTIDOS = {
  PP: { nombre: "PP", color: "#1d84ce" },
  PSOE: { nombre: "PSOE", color: "#e30613" },
  Vox: { nombre: "Vox", color: "#5ac035" },
  FA: { nombre: "Frente Amplio", color: "#d6336c" },
  FV: { nombre: "Front Valencià", color: "#f08c00" },
  Sumar: { nombre: "Sumar", color: "#e5007d" },
  ERC: { nombre: "ERC", color: "#f5b120" },
  Junts: { nombre: "Junts", color: "#20c0b2" },
  "EH Bildu": { nombre: "EH Bildu", color: "#00a19a" },
  PNV: { nombre: "PNV", color: "#008135" },
  BNG: { nombre: "BNG", color: "#76b3dd" },
  CCa: { nombre: "CC", color: "#ffd700" },
  AA: { nombre: "Adelante And.", color: "#3c9a4c" },
  Podemos: { nombre: "Podemos", color: "#6c2a8c" },
  SALF: { nombre: "SALF", color: "#7a5230" },
  UPN: { nombre: "UPN", color: "#0a3a7a" },
  Cs: { nombre: "Cs", color: "#eb6109" },
};

const MESES = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

// ---------- utilidades de wikitext ----------

// Divide por un separador ignorando lo que esté dentro de {{ }} o [[ ]]
function dividirNivel0(texto, sep) {
  const partes = [];
  let prof = 0, actual = "";
  for (let i = 0; i < texto.length; i++) {
    const dos = texto.slice(i, i + 2);
    if (dos === "{{" || dos === "[[") { prof++; actual += dos; i++; continue; }
    if ((dos === "}}" || dos === "]]") && prof > 0) { prof--; actual += dos; i++; continue; }
    if (prof === 0 && texto.startsWith(sep, i)) { partes.push(actual); actual = ""; i += sep.length - 1; continue; }
    actual += texto[i];
  }
  partes.push(actual);
  return partes;
}

function quitarPlantillas(s, nombres) {
  // elimina {{nombre...}} con anidamiento
  const re = new RegExp("\\{\\{\\s*(" + nombres.join("|") + ")", "i");
  let m;
  while ((m = re.exec(s))) {
    let prof = 0, i = m.index;
    for (; i < s.length; i++) {
      if (s.startsWith("{{", i)) { prof++; i++; }
      else if (s.startsWith("}}", i)) { prof--; i++; if (prof === 0) break; }
    }
    s = s.slice(0, m.index) + s.slice(i + 1);
  }
  return s;
}

function limpiarTexto(s) {
  s = s.replace(/<ref[^>]*\/>/g, "").replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, "");
  s = quitarPlantillas(s, ["efn", "refn", "sfn", "nbsp"]);
  s = s.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1");
  s = s.replace(/'''?/g, "").replace(/<[^>]+>/g, " ");
  return s.replace(/\s+/g, " ").trim();
}

function primerEnlace(s) {
  const m = s.match(/\|\s*url\s*=\s*(https?:\/\/[^\s|}]+)/);
  return m ? m[1] : null;
}

function abreviaturaCabecera(celda) {
  // [[File:X.svg|27px|link=...|PP]]  ->  PP
  // [[Se Acabó La Fiesta|SALF]]      ->  SALF
  const m = celda.match(/\[\[([^\]]*)\]\]/);
  if (!m) return limpiarTexto(celda) || null;
  const trozos = m[1].split("|").map((x) => x.trim());
  const ultimo = trozos[trozos.length - 1];
  if (/^link=/.test(ultimo)) {
    const nombre = ultimo.slice(5).replace(/\s*\(.*\)\s*/, "").trim();
    if (/adelante andaluc/i.test(nombre)) return "AA";
    return nombre;
  }
  return ultimo;
}

function parsearCelda(raw) {
  const partes = dividirNivel0(raw, "|");
  let attr = "", contenido = raw;
  if (partes.length > 1) { attr = partes[0]; contenido = partes.slice(1).join("|"); }
  const colspan = Number((attr.match(/colspan\s*=\s*"?(\d+)/) || [])[1] || 1);
  return { attr, contenido: contenido.trim(), colspan };
}

function valorPartido(contenido) {
  const sinNegrita = contenido.replace(/'''/g, "");
  const pct = sinNegrita.match(/^\s*(\d+(?:\.\d+)?)/);
  const esc = contenido.match(/text\s*=\s*(\d+)(?:\s*\/\s*(\d+))?/);
  return {
    pct: pct ? Number(pct[1]) : null,
    escanos: esc ? (esc[2] ? (Number(esc[1]) + Number(esc[2])) / 2 : Number(esc[1])) : null,
  };
}

function parsearFecha(texto, anioSeccion) {
  // usa el último "D Mon [YYYY]" del rango ("25–27 Nov", "30 Oct–3 Nov 2026")
  const t = limpiarTexto(texto);
  const ms = [...t.matchAll(/(\d{1,2})\s+([A-Z][a-z]{2})(?:\s+(\d{4}))?/g)];
  if (!ms.length) return null;
  const m = ms[ms.length - 1];
  const anio = Number(m[3] || anioSeccion);
  if (!(m[2] in MESES)) return null;
  return new Date(Date.UTC(anio, MESES[m[2]], Number(m[1]))).toISOString().slice(0, 10);
}

// ---------- parser de tablas ----------

function parsearTabla(tabla, anio) {
  const filas = tabla.split(/\n\|-/);
  // cabecera: primera fila con celdas "!" que tengan contenido (logos de partidos)
  const partidos = [];
  for (const fila of filas) {
    const cab = fila.split("\n").filter((l) => l.startsWith("!")).map((l) => l.slice(1));
    if (!cab.length) continue;
    const nombres = [];
    for (const linea of cab) for (const c of dividirNivel0(linea, "!!")) {
      const { attr, contenido } = parsearCelda(c);
      if (/rowspan/.test(attr) || !contenido) continue; // firma, fecha, muestra, participación, Lead
      nombres.push(abreviaturaCabecera(contenido));
    }
    if (nombres.length) { partidos.push(...nombres); break; }
  }

  const resultado = [];
  for (const fila of filas.slice(1)) {
    const lineas = fila.split("\n");
    const estilo = lineas[0];
    const celdas = [];
    for (const l of lineas.slice(1)) {
      if (l.startsWith("|}")) break;
      if (l.startsWith("!")) { celdas.length = 0; break; }
      if (l.startsWith("|")) for (const c of dividirNivel0(l.slice(1), "||")) celdas.push(c);
      else if (celdas.length) celdas[celdas.length - 1] += "\n" + l;
    }
    if (celdas.length < 5) continue;
    const parsed = celdas.map(parsearCelda);
    const encuestadoraRaw = parsed[0].contenido;
    const encuestadora = limpiarTexto(encuestadoraRaw);
    if (!encuestadora) continue;
    const valores = {};
    let idx = 0;
    for (const c of parsed.slice(4)) {
      if (idx >= partidos.length) break;
      const v = valorPartido(c.contenido);
      if (v.pct !== null || v.escanos !== null) valores[partidos[idx]] = v;
      idx += c.colspan;
    }
    const muestra = Number(limpiarTexto(parsed[2].contenido).replace(/[,.\s]/g, "")) || null;
    resultado.push({
      encuestadora,
      fecha: parsearFecha(parsed[1].contenido, anio),
      muestra,
      participacion: limpiarTexto(parsed[3].contenido) || null,
      enlace: primerEnlace(encuestadoraRaw),
      veda: /FFEAEA/i.test(estilo), // realizado durante la prohibición legal de publicar
      eleccion: /general election/i.test(encuestadoraRaw),
      valores,
    });
  }
  return resultado;
}

function extraerSondeos(wikitext) {
  const inicio = wikitext.indexOf("====Voting intention estimates====");
  const fin = wikitext.indexOf("====Voting preferences====");
  const bloque = wikitext.slice(inicio, fin > 0 ? fin : undefined);
  const secciones = [...bloque.matchAll(SECCIONES)];
  const filas = [];
  secciones.forEach((s, i) => {
    const desde = s.index;
    const hasta = i + 1 < secciones.length ? secciones[i + 1].index : bloque.length;
    const trozo = bloque.slice(desde, hasta);
    const t0 = trozo.indexOf("{|");
    if (t0 < 0) return;
    const t1 = trozo.indexOf("\n|}", t0);
    filas.push(...parsearTabla(trozo.slice(t0, t1 > 0 ? t1 : undefined), Number(s[1])));
  });
  return filas;
}

// ---------- media de sondeos ----------

function repartoRestoMayor(valores, total) {
  const suma = Object.values(valores).reduce((a, b) => a + b, 0);
  if (!suma) return {};
  const base = {}, restos = [];
  let asignados = 0;
  for (const [k, v] of Object.entries(valores)) {
    const exacto = (v / suma) * total;
    base[k] = Math.floor(exacto);
    asignados += base[k];
    restos.push([k, exacto - base[k]]);
  }
  restos.sort((a, b) => b[1] - a[1]);
  for (let i = 0; i < total - asignados; i++) base[restos[i % restos.length][0]]++;
  return base;
}

function calcularMedia(sondeos, hoy) {
  // última encuesta de cada empresa en los 30 días previos; se excluyen
  // encuestas encargadas por partidos y las de la veda electoral
  const PARTIDOS_COMO_ENCUESTADORA = /^(PP|PSOE|Vox|Sumar|Podemos|ERC|Junts|PNV|BNG)$/i;
  const validos = sondeos.filter((s) => !s.eleccion && !s.veda && s.fecha && !PARTIDOS_COMO_ENCUESTADORA.test(s.encuestadora));
  if (!validos.length) return null;
  const ultimaFecha = validos.map((s) => s.fecha).sort().at(-1);
  const ref = new Date(ultimaFecha);
  const porEmpresa = new Map();
  for (const s of validos) {
    const empresa = s.encuestadora.split("/")[0].trim();
    const edad = (ref - new Date(s.fecha)) / 864e5;
    if (edad > 30) continue;
    if (!porEmpresa.has(empresa) || porEmpresa.get(empresa).fecha < s.fecha) porEmpresa.set(empresa, s);
  }
  const usados = [...porEmpresa.values()];
  const acum = {};
  for (const s of usados) {
    const edad = (ref - new Date(s.fecha)) / 864e5;
    const peso = Math.exp(-edad / 10) * Math.min(Math.sqrt((s.muestra || 1000) / 1000), 2);
    for (const [p, v] of Object.entries(s.valores)) {
      acum[p] ??= { pct: 0, wp: 0, esc: 0, we: 0 };
      if (v.pct !== null) { acum[p].pct += v.pct * peso; acum[p].wp += peso; }
      if (v.escanos !== null) { acum[p].esc += v.escanos * peso; acum[p].we += peso; }
    }
  }
  const pct = {}, escBrutos = {};
  for (const [p, a] of Object.entries(acum)) {
    if (a.wp) pct[p] = Math.round((a.pct / a.wp) * 10) / 10;
    if (a.we) escBrutos[p] = a.esc / a.we;
  }
  const escanos = repartoRestoMayor(escBrutos, ESCANOS);
  return {
    hasta: ultimaFecha,
    encuestas: usados.length,
    metodo: "Media ponderada (antigüedad y muestra) de la última encuesta de cada empresa en los 30 días previos. Excluye encuestas de partidos y las hechas durante la veda.",
    partidos: Object.keys(pct)
      .map((p) => ({ id: p, pct: pct[p], escanos: escanos[p] ?? 0 }))
      .sort((a, b) => b.escanos - a.escanos || b.pct - a.pct),
  };
}

function evolucionMensual(sondeos) {
  const meses = {};
  for (const s of sondeos) {
    if (s.eleccion || s.veda || !s.fecha) continue;
    const mes = s.fecha.slice(0, 7);
    meses[mes] ??= {};
    for (const [p, v] of Object.entries(s.valores)) {
      if (v.pct === null) continue;
      meses[mes][p] ??= [];
      meses[mes][p].push(v.pct);
    }
  }
  return Object.keys(meses).sort().slice(-12).map((mes) => ({
    mes,
    valores: Object.fromEntries(Object.entries(meses[mes]).map(([p, arr]) => [p, Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10])),
  }));
}

// ---------- noticias ----------

function textoTag(item, tag) {
  const m = item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  if (!m) return "";
  return m[1].replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
}

async function leerFeed({ fuente, url }) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(r.status);
    const xml = await r.text();
    return [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map(([item]) => {
      let titulo = textoTag(item, "title");
      let medio = fuente;
      if (fuente === "Google News") {
        const m = titulo.match(/^(.*) - ([^-]+)$/);
        if (m) { titulo = m[1]; medio = m[2].trim(); }
      }
      const fecha = new Date(textoTag(item, "pubDate") || textoTag(item, "dc:date") || Date.now());
      return { titulo, enlace: textoTag(item, "link"), fuente: medio, fecha: isNaN(fecha) ? null : fecha.toISOString() };
    }).filter((n) => n.titulo && n.enlace && FILTRO_NOTICIAS.test(n.titulo));
  } catch (e) {
    console.warn(`Feed ${fuente} falló: ${e.message}`);
    return [];
  }
}

async function obtenerNoticias() {
  const todas = (await Promise.all(FEEDS.map(leerFeed))).flat();
  const vistos = new Set();
  return todas
    .filter((n) => {
      const clave = n.titulo.toLowerCase().slice(0, 60);
      if (vistos.has(clave)) return false;
      vistos.add(clave);
      return true;
    })
    .sort((a, b) => (b.fecha || "").localeCompare(a.fecha || ""))
    .slice(0, 30);
}

// ---------- principal ----------

async function obtenerWikitext(rutaLocal) {
  if (rutaLocal) {
    const j = JSON.parse(await readFile(rutaLocal, "utf8"));
    return j.parse.wikitext;
  }
  const url = `https://en.wikipedia.org/w/api.php?action=parse&page=${WIKI_PAGE}&redirects=1&prop=wikitext&format=json&formatversion=2`;
  const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`Wikipedia respondió ${r.status}`);
  return (await r.json()).parse.wikitext;
}

async function main() {
  const anterior = await readFile("datos.json", "utf8").then(JSON.parse).catch(() => null);
  let sondeos = [];
  try {
    sondeos = extraerSondeos(await obtenerWikitext(process.argv[2]));
  } catch (e) {
    console.warn(`No se pudieron leer los sondeos: ${e.message}`);
  }

  // fila de la elección: cuando Wikipedia la rellena, pasamos a modo resultados
  const filaEleccion = sondeos.find((s) => s.eleccion && s.fecha >= "2026-01-01");
  const conResultados = filaEleccion && Object.values(filaEleccion.valores).filter((v) => v.escanos !== null).length >= 3;
  // Carga manual (escrutinio.json): se usa mientras Wikipedia no tenga resultados
  const manual = await readFile("escrutinio.json", "utf8").then(JSON.parse).catch(() => null);
  const resultados = conResultados ? {
    participacion: filaEleccion.participacion,
    partidos: Object.entries(filaEleccion.valores)
      .map(([id, v]) => ({ id, pct: v.pct, escanos: v.escanos ?? 0 }))
      .sort((a, b) => b.escanos - a.escanos || b.pct - a.pct),
  } : manual;

  const media = calcularMedia(sondeos) ?? anterior?.media ?? null;
  const lista = sondeos.length
    ? sondeos.filter((s) => !s.eleccion && !s.veda).slice(0, 25)
    : anterior?.sondeos ?? [];

  const datos = {
    actualizado: new Date().toISOString(),
    eleccion: { nombre: "Elecciones generales 29N", fecha: "2026-11-29", cierreUrnas: "2026-11-29T19:00:00Z", escanos: ESCANOS, mayoria: MAYORIA },
    modo: resultados ? "resultados" : "sondeos",
    resultados,
    media,
    sondeos: lista,
    evolucion: sondeos.length ? evolucionMensual(sondeos) : anterior?.evolucion ?? [],
    noticias: (await obtenerNoticias()),
    partidos: PARTIDOS,
    fuentes: {
      resultadosOficiales: "https://resultados.29neleccionesgenerales.es/escrutinio/congreso",
      interior: "https://www.interior.gob.es/",
      sondeos: `https://en.wikipedia.org/wiki/${WIKI_PAGE}`,
      cis: "https://www.cis.es/",
    },
  };
  if (!datos.noticias.length && anterior?.noticias) datos.noticias = anterior.noticias;

  await writeFile("datos.json", JSON.stringify(datos, null, 1) + "\n");
  console.log(`OK · modo=${datos.modo} · sondeos=${lista.length} · media de ${media?.encuestas ?? 0} empresas · noticias=${datos.noticias.length}`);
}

main().catch((e) => { console.error(e); process.exit(1); });

// almacenamiento.js — uso de Firebase Storage y limpieza de imágenes huérfanas (solo admin)
import { db }                         from "./firebase.js";
import { storage }                    from "./firebase-storage.js";
import { ref, listAll, getMetadata,
         deleteObject }               from "https://www.gstatic.com/firebasejs/11.6.0/firebase-storage.js";
import { collection, getDocs }        from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore-lite.js";
import { escaparHTML }                from "./utilidades.js";

// Capa sin costo de Cloud Storage (plan Blaze, bucket *.firebasestorage.app en us-central1/us-east1/us-west1)
export const LIMITE_GRATIS = 5 * 1024 ** 3;
// Una imagen recién subida aún no está en su artículo (el escritor sigue guardando); se respeta unos días
const DIAS_GRACIA = 7;

// TERRITORIO ESTUDIANTIL: sus imágenes NO se borran jamás, ni las que ya no usa ningún artículo
// (son fotos originales de profesores/estudiantes). Debe coincidir con el delete de storage.rules.
// Una imagen sin usar se protege si:
//  - lleva la etiqueta categoria = vida_estudiantil (se pone al subir desde dic 2026), o
//  - está en la carpeta de un editor (el editor solo sube imágenes de Territorio), o
//  - se subió en la ventana en que Territorio ya existía para escritores pero aún no se etiquetaba.
const CATEGORIA_PROTEGIDA = "vida_estudiantil";
const VENTANA_SIN_ETIQUETA = [Date.UTC(2026, 10, 20), Date.UTC(2026, 11, 8)]; // 20 nov – 8 dic 2026
const CLAVE_CACHE = "gaceta-almacenamiento";

export function formatoTamano(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

// URL → ruta en el bucket ("articulos/uid/123_foto.webp").
// null = no es de nuestro Storage (Cloudinary, externa); undefined = parece de Storage pero no se entiende.
export function rutaDeURL(url) {
  let u;
  try { u = new URL(url); } catch { return undefined; }
  if (u.hostname === "firebasestorage.googleapis.com") {
    const partes = u.pathname.split("/o/");
    return partes[1] ? decodeURIComponent(partes[1]) : undefined;
  }
  if (u.hostname === "storage.googleapis.com") {
    const ruta = decodeURIComponent(u.pathname).split("/").slice(2).join("/"); // /{bucket}/{ruta}
    return ruta || undefined;
  }
  if (u.hostname.includes("firebasestorage") || u.hostname.includes("googleapis")) return undefined;
  return null;
}

async function enLotes(lista, tam, fn) {
  const salida = [];
  for (let i = 0; i < lista.length; i += tam) {
    salida.push(...await Promise.all(lista.slice(i, i + tam).map(fn)));
  }
  return salida;
}

export function ultimoAnalisis() {
  try {
    const r = JSON.parse(localStorage.getItem(CLAVE_CACHE));
    const num = v => Number.isFinite(v) && v >= 0;
    if (!r || !num(r.total) || !num(r.archivos) || !r.grupos
        || !["publicado", "flujo", "archivado", "huerfana"].every(k => num(r.grupos[k]))) return null;
    return { fecha: r.fecha, total: r.total, archivos: r.archivos, grupos: r.grupos, mayores: [], huerfanas: [] };
  } catch {
    return null;
  }
}

export function olvidarAnalisis() {
  localStorage.removeItem(CLAVE_CACHE);
}

// Recorre el bucket y cruza cada archivo con los artículos que lo usan
export async function analizarAlmacenamiento(alAvanzar = () => {}) {
  alAvanzar("Leyendo artículos...");
  const snapArt = await getDocs(collection(db, "articulos"));
  const usoPorRuta = new Map(); // ruta → { estado, titulo }
  // Si algún artículo apunta a Storage con una URL que no entendemos, su imagen parecería "sin usar":
  // en ese caso se bloquea la limpieza en vez de arriesgarse a borrarla.
  const urlsDudosas = [];
  snapArt.forEach(d => {
    const a = d.data();
    for (const campo of ["imagenURL", "imagen2URL", "imagen3URL"]) {
      if (!a[campo]) continue;
      const ruta = rutaDeURL(a[campo]);
      if (ruta) usoPorRuta.set(ruta, { estado: a.estado, titulo: a.titulo || "(sin título)" });
      else if (ruta === undefined) urlsDudosas.push({ id: d.id, campo });
    }
  });
  if (urlsDudosas.length) console.warn("URLs de imagen no reconocidas:", urlsDudosas);

  // Rol de cada dueño de carpeta; si no se puede saber, la imagen se protege
  const snapUsr = await getDocs(collection(db, "usuarios"));
  const rolPorUid = new Map(snapUsr.docs.map(u => [u.id, u.data().rol]));

  alAvanzar("Listando carpetas...");
  const raiz     = await listAll(ref(storage, "articulos"));
  const carpetas = await enLotes(raiz.prefixes, 10, p => listAll(p));
  const items    = [...raiz.items, ...carpetas.flatMap(c => c.items)];

  let hechos = 0;
  const archivos = await enLotes(items, 20, async item => {
    const meta = await getMetadata(item);
    if (++hechos % 20 === 0) alAvanzar(`Midiendo archivos... ${hechos}/${items.length}`);
    const uso    = usoPorRuta.get(item.fullPath);
    const creada = new Date(meta.timeCreated).getTime();
    const dueno  = item.fullPath.split("/")[1];
    const territorio = meta.customMetadata?.categoria === CATEGORIA_PROTEGIDA
      || rolPorUid.get(dueno) === "editor"
      || !rolPorUid.has(dueno)
      || !Number.isFinite(creada)
      || (creada >= VENTANA_SIN_ETIQUETA[0] && creada < VENTANA_SIN_ETIQUETA[1]);
    return {
      ruta:   item.fullPath,
      tamano: meta.size,
      fecha:  meta.timeCreated,
      estado: uso?.estado ?? null,
      titulo: uso?.titulo ?? null,
      territorio,
    };
  });

  const limiteGracia = Date.now() - DIAS_GRACIA * 86400000;
  const grupos = { publicado: 0, flujo: 0, archivado: 0, huerfana: 0 };
  const huerfanas = [];
  let recientesSinUso = 0;
  let territorioSinUso = 0;
  for (const f of archivos) {
    if (f.estado === "publicado")      grupos.publicado += f.tamano;
    else if (f.estado === "archivado") grupos.archivado += f.tamano;
    else if (f.estado)                 grupos.flujo     += f.tamano;
    else {
      grupos.huerfana += f.tamano;
      if (f.territorio) territorioSinUso++;
      else if (new Date(f.fecha).getTime() < limiteGracia) huerfanas.push(f);
      else recientesSinUso++;
    }
  }

  const resultado = {
    fecha:      new Date().toISOString(),
    total:      archivos.reduce((s, f) => s + f.tamano, 0),
    archivos:   archivos.length,
    grupos,
    recientesSinUso,
    territorioSinUso,
    mayores:    [...archivos].sort((a, b) => b.tamano - a.tamano).slice(0, 10),
    huerfanas:  urlsDudosas.length ? [] : huerfanas.sort((a, b) => b.tamano - a.tamano),
    urlsDudosas: urlsDudosas.length,
  };
  // Solo números: nada de títulos ni rutas (pueden ser borradores) en el navegador
  const { fecha, total, archivos: n, grupos: g } = resultado;
  localStorage.setItem(CLAVE_CACHE, JSON.stringify({ fecha, total, archivos: n, grupos: g }));
  return resultado;
}

// Vuelve a analizar justo antes de borrar: solo se borra lo que sigue sin usar AHORA
// y que el admin vio en la lista que confirmó.
export async function eliminarHuerfanas(listaVista, alAvanzar = () => {}) {
  const fresco = await analizarAlmacenamiento(alAvanzar);
  if (fresco.urlsDudosas) throw new Error("Hay URLs de imagen no reconocidas; limpieza bloqueada.");
  const vistas = new Set(listaVista.map(f => f.ruta));
  const lista  = fresco.huerfanas.filter(f => vistas.has(f.ruta));
  let borradas = 0, liberado = 0, fallos = 0;
  await enLotes(lista, 10, async f => {
    try {
      await deleteObject(ref(storage, f.ruta));
      borradas++;
      liberado += f.tamano;
    } catch (error) {
      if (error.code === "storage/object-not-found") return;
      fallos++;
      console.error(f.ruta, error);
    }
    alAvanzar(`Eliminando... ${borradas}/${lista.length}`);
  });
  return { borradas, liberado, fallos };
}

export function filaArchivo(f) {
  const nombre = f.ruta.split("/").pop();
  const uso = f.estado
    ? `${escaparHTML(f.titulo)} <span style="color:#888;">(${escaparHTML(f.estado)})</span>`
    : `<span style="color:var(--rojo); font-weight:700;">Sin usar</span>`;
  return `<tr>
    <td style="word-break:break-all;">${escaparHTML(nombre)}</td>
    <td>${uso}</td>
    <td style="white-space:nowrap;">${new Date(f.fecha).toLocaleDateString("es-MX")}</td>
    <td style="white-space:nowrap; text-align:right;">${formatoTamano(f.tamano)}</td>
  </tr>`;
}

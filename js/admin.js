// admin.js — panel del administrador
import { db }                                    from "./firebase.js";
import { auth }                                  from "./firebase-auth.js";
import { onAuthStateChanged, signOut }           from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import { collection, doc, setDoc, updateDoc,
         getDocs, deleteDoc, getDoc,
         query, where, writeBatch,
         Timestamp }                             from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore-lite.js";
import { escaparHTML, avisoSinConexion }         from "./utilidades.js";
import { LIMITE_GRATIS, formatoTamano, ultimoAnalisis,
         analizarAlmacenamiento, eliminarHuerfanas,
         filaArchivo, olvidarAnalisis,
         rutaDeURL }                             from "./almacenamiento.js?v=3";

// --- PROTECCIÓN DE RUTA ---
onAuthStateChanged(auth, async (usuario) => {
  if (!usuario) {
    window.location.href = "login.html";
    return;
  }

  // Verificar que sea admin
  let snap;
  try {
    snap = await getDoc(doc(db, "usuarios", usuario.uid));
  } catch (error) {
    console.error(error);
    avisoSinConexion();
    return;
  }
  if (!snap.exists() || snap.data().rol !== "admin") {
    await signOut(auth);
    window.location.href = "login.html";
    return;
  }

  document.getElementById("nombre-usuario").textContent = usuario.displayName || usuario.email;
  cargarReporte();
  cargarPendientes();
  cargarUsuarios();
  cargarVigias(usuario.uid);
  pintarResumenAlmacenamiento(ultimoAnalisis());
  contarArchivadosRechazo();
});

// --- CERRAR SESIÓN ---
document.getElementById("btn-salir").addEventListener("click", async () => {
  olvidarAnalisis();
  await signOut(auth);
  window.location.href = "login.html";
});

// --- REPORTE DE ARTÍCULOS ---
async function cargarReporte() {
  try {
    const [snap, snapLect] = await Promise.all([
      getDocs(collection(db, "articulos")),
      // Si las reglas de /lecturas aún no están publicadas, el reporte sigue funcionando sin ellas
      getDocs(collection(db, "lecturas")).catch(error => {
        console.warn("Sin acceso a lecturas:", error.code ?? error);
        return null;
      }),
    ]);

    const lecturas = {};          // idArticulo → N
    snapLect?.forEach(d => { lecturas[d.id] = d.data().lecturas ?? 0; });
    const titulos  = {};          // idArticulo → { titulo, autor }

    const conteo    = { borrador: 0, aceptado: 0, publicado: 0, rechazado: 0, total: 0 };
    const porAutor  = {}; // uid → { aceptado, publicado, lecturas, territorio }

    snap.forEach(documento => {
      const datos = documento.data();
      titulos[documento.id] = { titulo: datos.titulo, autor: datos.autorNombre };
      conteo.total++;
      if (datos.estado in conteo) conteo[datos.estado]++;

      if (datos.uid && (datos.estado === "aceptado" || datos.estado === "publicado")) {
        if (!porAutor[datos.uid]) porAutor[datos.uid] = { aceptado: 0, publicado: 0, lecturas: 0, territorio: 0 };
        porAutor[datos.uid][datos.estado]++;
        if (datos.categoria === "vida_estudiantil") porAutor[datos.uid].territorio++;
        porAutor[datos.uid].lecturas += lecturas[documento.id] ?? 0;
      }
    });

    document.getElementById("stat-borrador").textContent  = conteo.borrador;
    document.getElementById("stat-aceptado").textContent  = conteo.aceptado;
    document.getElementById("stat-publicado").textContent = conteo.publicado;
    document.getElementById("stat-rechazado").textContent = conteo.rechazado;
    document.getElementById("stat-total").textContent     = conteo.total;

    pintarMasLeidas(lecturas, titulos);

    const contenedor = document.getElementById("stat-autores");
    const uids       = Object.keys(porAutor);

    if (uids.length === 0) {
      contenedor.innerHTML = "<p style='color:#888; padding:16px; font-size:0.85rem;'>Sin artículos aceptados o publicados aún.</p>";
      return;
    }

    // Obtener nombres de los escritores en paralelo
    const nombres = {};
    await Promise.all(uids.map(async uid => {
      try {
        const docSnap = await getDoc(doc(db, "usuarios", uid));
        nombres[uid] = docSnap.exists() ? (docSnap.data().nombre || uid) : uid;
      } catch { nombres[uid] = uid; }
    }));

    // Ordenar por publicados desc, luego aceptados desc
    const ordenados = uids.sort((a, b) =>
      (porAutor[b].publicado - porAutor[a].publicado) ||
      (porAutor[b].aceptado  - porAutor[a].aceptado)
    );

    // Territorio estudiantil es prioritario: el admin debe ver de un vistazo quién publica ahí
    const filas = ordenados.map(uid => `
      <tr${porAutor[uid].territorio ? ' class="fila-territorio"' : ""}>
        <td>${escaparHTML(nombres[uid])}</td>
        <td style="text-align:center;">${porAutor[uid].aceptado}</td>
        <td style="text-align:center; color:#1565c0; font-weight:700;">${porAutor[uid].publicado}</td>
        <td style="text-align:center;">${porAutor[uid].lecturas}</td>
        <td style="text-align:center;">${porAutor[uid].territorio ? `<span class="etiqueta-territorio">${porAutor[uid].territorio}</span>` : "—"}</td>
      </tr>`).join("");

    contenedor.innerHTML = `
      <table class="tabla-usuarios">
        <thead>
          <tr>
            <th>Autor</th>
            <th style="text-align:center;">Aceptados</th>
            <th style="text-align:center;">Publicados</th>
            <th style="text-align:center;">👁 Lecturas</th>
            <th style="text-align:center; color:var(--territorio);">Territorio estudiantil</th>
          </tr>
        </thead>
        <tbody>${filas}</tbody>
      </table>`;

  } catch (error) {
    console.error("Error al cargar reporte:", error);
  }
}

function pintarMasLeidas(lecturas, titulos) {
  const contenedor = document.getElementById("stat-leidas");
  const top = Object.entries(lecturas)
    .filter(([id]) => titulos[id])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  if (top.length === 0) {
    contenedor.innerHTML = "<p style='color:#888; padding:16px; font-size:0.85rem;'>Aún no hay lecturas registradas.</p>";
    return;
  }

  const filas = top.map(([id, n], i) => `
    <tr>
      <td style="text-align:center; color:#888;">${i + 1}</td>
      <td><a href="articulo.html?id=${encodeURIComponent(id)}" target="_blank" rel="noopener" style="color:inherit;">${escaparHTML(titulos[id].titulo)}</a></td>
      <td>${escaparHTML(titulos[id].autor ?? "—")}</td>
      <td style="text-align:center; font-weight:700;">${n}</td>
    </tr>`).join("");

  contenedor.innerHTML = `
    <table class="tabla-usuarios">
      <thead>
        <tr><th style="text-align:center;">#</th><th>Noticia</th><th>Autor</th><th style="text-align:center;">👁</th></tr>
      </thead>
      <tbody>${filas}</tbody>
    </table>`;
}

// --- SOLICITUDES PENDIENTES ---
async function cargarPendientes() {
  const tbody = document.getElementById("pendientes-body");
  tbody.innerHTML = `<tr><td colspan="3" style="color:#888; padding:16px;">Cargando...</td></tr>`;

  try {
    const q    = query(collection(db, "usuarios"), where("rol", "==", "pendiente"));
    const snap = await getDocs(q);

    if (snap.empty) {
      tbody.innerHTML = `<tr><td colspan="3" style="color:#888; padding:16px;">Sin solicitudes pendientes.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    snap.forEach((documento) => {
      const { nombre, correo } = documento.data();
      const uid = documento.id;
      tbody.innerHTML += `
        <tr>
          <td>${escaparHTML(nombre ?? "—")}</td>
          <td>${escaparHTML(correo ?? "—")}</td>
          <td>
            <select class="sel-rol" data-uid="${escaparHTML(uid)}">
              <option value="escritor">Escritor</option>
              <option value="editor">Editor</option>
            </select>
            <button class="btn-aprobar"  data-uid="${escaparHTML(uid)}" data-nombre="${escaparHTML(nombre)}">Aprobar</button>
            <button class="btn-eliminar" data-uid="${escaparHTML(uid)}" data-nombre="${escaparHTML(nombre)}">Rechazar</button>
          </td>
        </tr>`;
    });

    tbody.querySelectorAll(".btn-aprobar").forEach(btn => {
      btn.addEventListener("click", () => {
        const sel = tbody.querySelector(`.sel-rol[data-uid="${btn.dataset.uid}"]`);
        aprobarUsuario(btn.dataset.uid, btn.dataset.nombre, sel.value);
      });
    });
    tbody.querySelectorAll(".btn-eliminar").forEach(btn =>
      btn.addEventListener("click", () => bloquearUsuario(btn.dataset.uid, btn.dataset.nombre))
    );

  } catch (error) {
    tbody.innerHTML = `<tr><td colspan="3" style="color:var(--rojo); padding:16px;">Error al cargar solicitudes.</td></tr>`;
    console.error(error);
  }
}

async function aprobarUsuario(uid, nombre, rol) {
  if (!confirm(`¿Aprobar a "${nombre}" como ${rol}?`)) return;
  try {
    await updateDoc(doc(db, "usuarios", uid), { rol });
    cargarPendientes();
    cargarUsuarios();
  } catch (error) {
    alert("Error al aprobar. Intenta de nuevo.");
    console.error(error);
  }
}

// --- CARGAR USUARIOS ---
async function cargarUsuarios() {
  const tbody = document.getElementById("tabla-body");
  tbody.innerHTML = `<tr><td colspan="4" style="color:#888; padding:16px;">Cargando...</td></tr>`;

  try {
    const snap = await getDocs(collection(db, "usuarios"));

    if (snap.empty) {
      tbody.innerHTML = `<tr><td colspan="4" style="color:#888; padding:16px;">Sin usuarios registrados.</td></tr>`;
      return;
    }

    tbody.innerHTML = "";
    snap.forEach((documento) => {
      const { nombre, correo, rol } = documento.data();
      const uid = documento.id;

      const accion = rol === "admin"
        ? `<span style="color:#aaa; font-size:0.75rem;">—</span>`
        : rol === "bloqueado"
          ? `<button class="btn-aprobar btn-desbloquear" data-uid="${escaparHTML(uid)}" data-nombre="${escaparHTML(nombre)}">Desbloquear</button>`
          : `<button class="btn-eliminar" data-uid="${escaparHTML(uid)}" data-nombre="${escaparHTML(nombre)}">Bloquear</button>`;

      tbody.innerHTML += `
        <tr>
          <td>${escaparHTML(nombre ?? "—")}</td>
          <td>${escaparHTML(correo ?? "—")}</td>
          <td><span class="badge-rol badge-${escaparHTML(rol)}">${escaparHTML(rol)}</span></td>
          <td>${accion}</td>
        </tr>`;
    });

    tbody.querySelectorAll(".btn-eliminar").forEach((btn) => {
      btn.addEventListener("click", () => bloquearUsuario(btn.dataset.uid, btn.dataset.nombre));
    });
    tbody.querySelectorAll(".btn-desbloquear").forEach((btn) => {
      btn.addEventListener("click", () => desbloquearUsuario(btn.dataset.uid, btn.dataset.nombre));
    });

  } catch (error) {
    tbody.innerHTML = `<tr><td colspan="4" style="color:var(--rojo); padding:16px;">Error al cargar usuarios.</td></tr>`;
    console.error(error);
  }
}

// --- BLOQUEAR USUARIO ---
// No se borra el doc: si se borrara, el usuario (que sigue en Firebase Auth)
// podría recrearlo con el auto-registro y volver a pedir acceso.
async function bloquearUsuario(uid, nombre) {
  if (!confirm(`¿Bloquear a "${nombre}"? No podrá entrar al portal ni volver a solicitar acceso.`)) return;

  try {
    await updateDoc(doc(db, "usuarios", uid), { rol: "bloqueado" });
    cargarPendientes();
    cargarUsuarios();
  } catch (error) {
    alert("Error al bloquear. Intenta de nuevo.");
    console.error(error);
  }
}

async function desbloquearUsuario(uid, nombre) {
  if (!confirm(`¿Desbloquear a "${nombre}"? Volverá a "Solicitudes pendientes" para que elijas su rol.`)) return;

  try {
    await updateDoc(doc(db, "usuarios", uid), { rol: "pendiente" });
    cargarPendientes();
    cargarUsuarios();
  } catch (error) {
    alert("Error al desbloquear. Intenta de nuevo.");
    console.error(error);
  }
}

// ─────────────────────────────────────────────────────────────
// VIGÍAS — programas de ejecución única
// Para agregar uno nuevo: añade un objeto al array VIGIAS_DEFINIDAS.
// ─────────────────────────────────────────────────────────────

const VIGIAS_DEFINIDAS = [
  {
    clave:       "v001-backfill-destacado",
    nombre:      "V001 · Backfill destacado",
    descripcion: "Pone destacado: false en todos los artículos que no tienen ese campo.",
    tarea: async () => {
      const snap = await getDocs(collection(db, "articulos"));
      const batch = writeBatch(db);
      let contador = 0;
      snap.forEach(documento => {
        if (documento.data().destacado === undefined) {
          batch.update(doc(db, "articulos", documento.id), { destacado: false });
          contador++;
        }
      });
      if (contador > 0) await batch.commit();
      return `${contador} artículo(s) actualizados.`;
    }
  },
  {
    clave:       "v002-backfill-autor",
    nombre:      "V002 · Backfill nombre de autor",
    descripcion: "Copia el nombre del escritor a autorNombre en los artículos que no lo tienen (para mostrar el autor al público).",
    tarea: async () => {
      const snap    = await getDocs(collection(db, "articulos"));
      const nombres = {};
      const batch   = writeBatch(db);
      let contador  = 0;
      for (const documento of snap.docs) {
        const { uid, autorNombre } = documento.data();
        if (!uid || autorNombre) continue;
        if (!(uid in nombres)) {
          const u = await getDoc(doc(db, "usuarios", uid));
          nombres[uid] = u.exists() ? (u.data().nombre || "") : "";
        }
        if (!nombres[uid]) continue;
        batch.update(doc(db, "articulos", documento.id), { autorNombre: nombres[uid] });
        contador++;
      }
      if (contador > 0) await batch.commit();
      return `${contador} artículo(s) actualizados.`;
    }
  },
  {
    clave:       "v003-archivar-categorias-obsoletas",
    nombre:      "V003 · Archivar artículos de categorías obsoletas",
    descripcion: "Pasa a estado \"archivado\" los publicados cuya categoría ya no existe (p. ej. el artículo \"Prueba\" de \"tecnologia\"). Dejan de verse en el portal.",
    tarea: async () => {
      const VALIDAS = ["mundo", "informatica", "gastronomia", "ocio", "geochisme", "vida_estudiantil"];
      const snap    = await getDocs(query(collection(db, "articulos"), where("estado", "==", "publicado")));
      const batch   = writeBatch(db);
      const titulos = [];
      snap.forEach(documento => {
        const { categoria, titulo } = documento.data();
        if (!VALIDAS.includes(categoria)) {
          batch.update(doc(db, "articulos", documento.id), { estado: "archivado", destacado: false });
          titulos.push(titulo);
        }
      });
      if (titulos.length > 0) await batch.commit();
      return `${titulos.length} archivado(s)${titulos.length ? ": " + titulos.join(", ") : ""}.`;
    }
  },
];

async function cargarVigias(uidAdmin) {
  const contenedor = document.getElementById("lista-vigias");
  contenedor.innerHTML = "";

  // Leer cuáles ya se ejecutaron
  const ejecutados = {};
  try {
    const snap = await getDocs(collection(db, "vigias"));
    snap.forEach(d => { ejecutados[d.id] = d.data(); });
  } catch (error) {
    console.error("Error al cargar vigías:", error);
  }

  VIGIAS_DEFINIDAS.forEach(vigia => {
    const info = ejecutados[vigia.clave];
    const hecho = !!info?.ejecutado;
    const fecha = hecho
      ? info.fechaEjecucion?.toDate().toLocaleDateString("es-MX", { year: "numeric", month: "long", day: "numeric" })
      : null;

    const card = document.createElement("div");
    card.className = "vigia-card";
    card.innerHTML = `
      <div class="vigia-info">
        <p class="vigia-nombre">${vigia.nombre}</p>
        <p class="vigia-desc">${vigia.descripcion}</p>
        ${hecho ? `<p class="vigia-fecha">✓ Ejecutado el ${fecha}</p>` : ""}
      </div>
      <button class="btn-vigia" data-clave="${vigia.clave}" ${hecho ? "disabled" : ""}>
        ${hecho ? "Completado" : "Ejecutar"}
      </button>`;

    const btn = card.querySelector(".btn-vigia");
    if (!hecho) {
      btn.addEventListener("click", () => ejecutarVigia(vigia, btn, uidAdmin));
    }

    contenedor.appendChild(card);
  });
}

async function ejecutarVigia(vigia, btn, uidAdmin) {
  if (!confirm(`¿Ejecutar "${vigia.nombre}"?\n\n${vigia.descripcion}\n\nEsta acción no puede deshacerse.`)) return;

  btn.disabled     = true;
  btn.textContent  = "Ejecutando...";

  try {
    const resultado = await vigia.tarea();

    await setDoc(doc(db, "vigias", vigia.clave), {
      ejecutado:       true,
      fechaEjecucion:  Timestamp.now(),
      ejecutadoPor:    uidAdmin,
      resultado:       resultado ?? "OK",
    });

    btn.textContent = "Completado";

    const infoEl = btn.closest(".vigia-card").querySelector(".vigia-info");
    const fecha  = new Date().toLocaleDateString("es-MX", { year: "numeric", month: "long", day: "numeric" });
    infoEl.insertAdjacentHTML("beforeend", `<p class="vigia-fecha">✓ Ejecutado el ${fecha} — ${escaparHTML(resultado ?? "OK")}</p>`);

  } catch (error) {
    btn.disabled    = false;
    btn.textContent = "Ejecutar";
    alert(`Error al ejecutar el vigía: ${error.message}`);
    console.error(error);
  }
}

// --- ALMACENAMIENTO ---
// El análisis lista todo el bucket (operaciones de Storage): se corre a mano, no en cada visita.
// El resumen del último análisis se guarda en este navegador para verlo al entrar.
let huerfanasActuales = [];

function pintarResumenAlmacenamiento(r) {
  if (!r) {
    document.getElementById("almac-estado").textContent = "Aún no se ha analizado en este navegador.";
    return;
  }
  const pct   = r.total / LIMITE_GRATIS * 100;
  const barra = document.getElementById("almac-barra");
  barra.style.width = `${Math.min(pct, 100).toFixed(1)}%`;
  barra.className   = `barra-uso-relleno ${pct >= 90 ? "critico" : pct >= 70 ? "alerta" : ""}`;
  document.getElementById("almac-uso").textContent =
    `${formatoTamano(r.total)} de 5 GB (${pct < 0.1 ? "<0.1" : pct.toFixed(1)}%) · ${r.archivos} archivos`;
  document.getElementById("almac-publicado").textContent = formatoTamano(r.grupos.publicado);
  document.getElementById("almac-flujo").textContent     = formatoTamano(r.grupos.flujo);
  document.getElementById("almac-archivado").textContent = formatoTamano(r.grupos.archivado);
  document.getElementById("almac-huerfana").textContent  = formatoTamano(r.grupos.huerfana);
  document.getElementById("almac-estado").textContent =
    `Último análisis: ${new Date(r.fecha).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" })}`;

  const tabla = (titulo, filas) => `
    <p class="stat-subtitulo" style="margin-top:16px;">${titulo}</p>
    <div style="background:#fff; border-radius:4px; overflow:auto;">
      <table class="tabla-usuarios">
        <thead><tr><th>Archivo</th><th>Usado en</th><th>Subido</th><th style="text-align:right;">Tamaño</th></tr></thead>
        <tbody>${filas}</tbody>
      </table>
    </div>`;

  let html = r.mayores.length ? tabla("Archivos más pesados", r.mayores.map(filaArchivo).join("")) : "";
  if (r.huerfanas?.length) {
    html += tabla(`Imágenes sin usar (más de 7 días)`, r.huerfanas.map(filaArchivo).join(""));
  }
  if (r.urlsDudosas) {
    html += `<p style="font-size:0.82rem; color:var(--rojo); font-weight:700; margin-top:10px;">${r.urlsDudosas} imagen(es) de artículos tienen una dirección que no se reconoce. La limpieza queda bloqueada para no borrar algo en uso (detalle en la consola, F12).</p>`;
  }
  if (r.territorioSinUso) {
    html += `<p style="font-size:0.78rem; color:#00796b; font-weight:700; margin-top:8px;">${r.territorioSinUso} imagen(es) sin usar de Territorio estudiantil se conservan siempre (nunca se borran).</p>`;
  }
  if (r.recientesSinUso) {
    html += `<p style="font-size:0.78rem; color:#888; margin-top:8px;">${r.recientesSinUso} imagen(es) sin usar de los últimos 7 días se respetan: pueden ser de un artículo que se está guardando.</p>`;
  }
  document.getElementById("almac-detalle").innerHTML = html;

  huerfanasActuales = r.huerfanas ?? [];
  const btnLimpiar  = document.getElementById("btn-limpiar");
  if (huerfanasActuales.length) {
    const peso = huerfanasActuales.reduce((s, f) => s + f.tamano, 0);
    btnLimpiar.textContent   = `Eliminar ${huerfanasActuales.length} sin usar (${formatoTamano(peso)})`;
    btnLimpiar.style.display = "inline-block";
    btnLimpiar.disabled      = false;
  } else {
    btnLimpiar.style.display = "none";
  }
}

document.getElementById("btn-analizar").addEventListener("click", async () => {
  const btn    = document.getElementById("btn-analizar");
  const estado = document.getElementById("almac-estado");
  btn.disabled = true;
  document.getElementById("btn-limpiar").style.display = "none";
  try {
    const r = await analizarAlmacenamiento(t => { estado.textContent = t; });
    pintarResumenAlmacenamiento(r);
  } catch (error) {
    console.error(error);
    estado.textContent = error.code === "storage/unauthorized"
      ? "Sin permiso: publica las reglas nuevas de Storage (datos/storage.rules)."
      : "Error al analizar. Intenta de nuevo.";
  } finally {
    btn.disabled = false;
  }
});

// --- ARCHIVADOS POR RECHAZO ---
// Rechazados que el escritor no corrigió en 30 días. Se eliminan solos a los 60; el admin puede
// adelantarlo para liberar Storage: borra el artículo y luego sus imágenes (las de Territorio se conservan).
let archivadosRechazo = [];

async function contarArchivadosRechazo() {
  const btn = document.getElementById("btn-eliminar-archivados");
  try {
    const snap = await getDocs(query(collection(db, "articulos"), where("estado", "==", "archivado")));
    archivadosRechazo = snap.docs
      .map(d => ({ id: d.id, datos: d.data() }))
      .filter(a => a.datos.archivadoPorRechazo === true);
  } catch (error) {
    console.error(error);
    archivadosRechazo = [];
  }
  btn.textContent   = `Eliminar ${archivadosRechazo.length} archivado(s) por rechazo y sus imágenes`;
  btn.style.display = archivadosRechazo.length ? "inline-block" : "none";
  btn.disabled      = false;
}

document.getElementById("btn-eliminar-archivados").addEventListener("click", async () => {
  if (!archivadosRechazo.length) return;
  const lista = archivadosRechazo.map(a => `- ${a.datos.titulo || "(sin título)"}`).join("\n");
  if (!confirm(`¿Eliminar ${archivadosRechazo.length} artículo(s) rechazados y archivados, y sus imágenes?\n\n${lista}\n\nNo se puede deshacer. Las imágenes de Territorio estudiantil se conservan.`)) return;

  const btn    = document.getElementById("btn-eliminar-archivados");
  const estado = document.getElementById("almac-estado");
  btn.disabled = true;
  try {
    const rutas = [];
    let articulos = 0;
    for (const { id, datos } of archivadosRechazo) {
      estado.textContent = `Eliminando artículos... ${articulos}/${archivadosRechazo.length}`;
      await deleteDoc(doc(db, "articulos", id));
      articulos++;
      for (const campo of ["imagenURL", "imagen2URL", "imagen3URL"]) {
        const ruta = datos[campo] ? rutaDeURL(datos[campo]) : null;
        if (ruta) rutas.push({ ruta });
      }
    }
    // eliminarHuerfanas vuelve a analizar: solo borra las que ya nadie usa, de más de 7 días y que no sean de Territorio
    const { borradas, liberado, fallos } = rutas.length
      ? await eliminarHuerfanas(rutas, t => { estado.textContent = t; })
      : { borradas: 0, liberado: 0, fallos: 0 };
    const r = await analizarAlmacenamiento(t => { estado.textContent = t; });
    pintarResumenAlmacenamiento(r);
    estado.textContent = `Se eliminaron ${articulos} artículo(s) y ${borradas} imagen(es) (${formatoTamano(liberado)} liberados)` +
      (fallos ? ` · ${fallos} imagen(es) no se pudieron borrar (ver consola)` : "") + ".";
  } catch (error) {
    console.error(error);
    estado.textContent = `Se detuvo: ${error.message ?? "error al eliminar"}. Lo que no se borró sigue igual.`;
  } finally {
    contarArchivadosRechazo();
  }
});

document.getElementById("btn-limpiar").addEventListener("click", async () => {
  if (!huerfanasActuales.length) return;
  if (!confirm(`¿Eliminar ${huerfanasActuales.length} imagen(es) que ningún artículo usa?\n\nNo se puede deshacer.`)) return;

  const btn    = document.getElementById("btn-limpiar");
  const estado = document.getElementById("almac-estado");
  btn.disabled = true;
  try {
    const { borradas, liberado, fallos } = await eliminarHuerfanas(huerfanasActuales, t => { estado.textContent = t; });
    huerfanasActuales = [];
    const r = await analizarAlmacenamiento(t => { estado.textContent = t; });
    pintarResumenAlmacenamiento(r);
    estado.textContent = `Se eliminaron ${borradas} (${formatoTamano(liberado)} liberados)` +
      (fallos ? ` · ${fallos} no se pudieron borrar (ver consola)` : "") + ".";
  } catch (error) {
    console.error(error);
    estado.textContent = `No se eliminó nada más. ${error.message ?? "Error al eliminar."}`;
  } finally {
    btn.disabled = false;
  }
});

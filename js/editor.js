// editor.js — panel del editor (4 estados: borrador · aceptado · publicado · rechazado)
import { db }                                    from "./firebase.js";
import { auth }                                  from "./firebase-auth.js";
import { storage }                               from "./firebase-storage.js";
import { onAuthStateChanged, signOut }           from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import { collection, doc, updateDoc, getDocs,
         getDoc, query, where, orderBy, addDoc,
         deleteDoc, Timestamp, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore-lite.js";
import { ref, uploadBytes, getDownloadURL }      from "https://www.gstatic.com/firebasejs/11.6.0/firebase-storage.js";
import { escaparHTML, urlSegura, renderContenido,
         nombreCategoria, optimizarImagen,
         avisoSinConexion }                      from "./utilidades.js";
import { pintarLecturas }                        from "./interacciones.js";
import { aplicarVencimientos, avisoVencimiento,
         esArchivadoPorRechazo }                 from "./vencimientos.js?v=2";

const MAX_DESTACADOS  = 5;
// Límite del archivo elegido; antes de subir se optimiza con optimizarImagen()
const LIMITE_PORTADA  = 15 * 1024 * 1024;
const LIMITE_DOC      = 15 * 1024 * 1024;
const MIN_W = 600, MIN_H = 400;

let articuloActual    = null; // { id, datos, estado }
let uidActual         = null;
let rolActual         = null;
let vidaEnEdicion     = null; // null = nueva · { id, datos } = edición
let quitarVidaPortada = false;
let quitarVidaImagen2 = false;
let encuadreVida      = null; // herramienta de encuadre del formulario de Territorio

// --- PROTECCIÓN DE RUTA ---
onAuthStateChanged(auth, async (usuario) => {
  if (!usuario) {
    window.location.href = "../login.html";
    return;
  }

  let snap;
  try {
    snap = await getDoc(doc(db, "usuarios", usuario.uid));
  } catch (error) {
    console.error(error);
    document.querySelectorAll(".lista-vacia").forEach(p => { p.textContent = "Sin conexión."; });
    avisoSinConexion();
    return;
  }
  const rol  = snap.exists() ? snap.data().rol : null;

  if (rol === "escritor") {
    window.location.href = "../escritor/index.html";
    return;
  }
  if (rol !== "editor" && rol !== "admin") {
    window.location.href = "../login.html";
    return;
  }

  uidActual = usuario.uid;
  rolActual = rol;
  document.body.classList.toggle("rol-admin", rol === "admin");
  document.getElementById("nombre-usuario").textContent = usuario.displayName || usuario.email;
  cargarTodo();
});

function cargarTodo() {
  cargarPendientes();
  cargarAceptados();
  cargarPublicados("mundo");
  cargarVidaEstudiantil();
  // Primero vencimientos (30 días → archivado, 60 → eliminado) y luego las dos listas que afectan
  aplicarVencimientosGlobal().finally(() => {
    cargarRechazados();
    cargarArchivados();
  });
}

async function aplicarVencimientosGlobal() {
  try {
    const snap = await getDocs(query(
      collection(db, "articulos"),
      where("estado", "in", ["rechazado", "archivado"])
    ));
    await aplicarVencimientos(snap.docs.map(d => ({ id: d.id, datos: d.data() })));
  } catch (error) {
    console.warn("No se pudieron aplicar los vencimientos:", error);
  }
}

async function cargarArchivados() {
  if (rolActual !== "editor") return; // el admin no ve esta lista
  const lista = document.getElementById("lista-archivados");
  lista.innerHTML = "<p class='lista-vacia'>Cargando...</p>";
  try {
    const snap = await getDocs(query(
      collection(db, "articulos"),
      where("estado", "==", "archivado")
    ));
    // Los archivados de la vigía V003 (categorías obsoletas) no son de este flujo
    const docs = snap.docs.filter(d => esArchivadoPorRechazo(d.data()));
    if (!docs.length) {
      lista.innerHTML = "<p class='lista-vacia'>Sin artículos archivados.</p>";
      return;
    }
    lista.innerHTML = "";
    docs.forEach(d => {
      const datos = d.data();
      const fecha = datos.fechaRechazado?.toDate().toLocaleDateString("es-MX") ?? "—";
      lista.appendChild(crearFila(d.id, datos, fecha, "archivado"));
    });
  } catch (error) {
    lista.innerHTML = "<p class='lista-vacia'>Error al cargar.</p>";
    console.error(error);
  }
}

// --- CERRAR SESIÓN ---
document.getElementById("btn-salir").addEventListener("click", async () => {
  await signOut(auth);
  window.location.href = "../login.html";
});

// --- CARGA POR ESTADO ---

async function cargarPendientes() {
  const lista = document.getElementById("lista-pendientes");
  lista.innerHTML = "<p class='lista-vacia'>Cargando...</p>";
  try {
    const snap = await getDocs(query(
      collection(db, "articulos"),
      where("estado", "==", "borrador"),
      orderBy("fecha", "desc")
    ));
    renderLista(lista, snap, "borrador", "Sin artículos pendientes.");
  } catch (error) {
    lista.innerHTML = "<p class='lista-vacia'>Error al cargar.</p>";
    console.error(error);
    avisoSinConexion("No se pudieron cargar los artículos. Revisa tu internet.");
  }
}

async function cargarAceptados() {
  const lista = document.getElementById("lista-aceptados");
  lista.innerHTML = "<p class='lista-vacia'>Cargando...</p>";
  try {
    const snap = await getDocs(query(
      collection(db, "articulos"),
      where("estado", "==", "aceptado")
    ));
    renderLista(lista, snap, "aceptado", "Sin artículos aceptados pendientes de publicación.");
  } catch (error) {
    lista.innerHTML = "<p class='lista-vacia'>Error al cargar.</p>";
    console.error(error);
    avisoSinConexion("No se pudieron cargar los artículos. Revisa tu internet.");
  }
}

async function cargarRechazados() {
  const lista = document.getElementById("lista-rechazados");
  lista.innerHTML = "<p class='lista-vacia'>Cargando...</p>";
  try {
    const snap = await getDocs(query(
      collection(db, "articulos"),
      where("estado", "==", "rechazado")
    ));
    renderLista(lista, snap, "rechazado", "Sin artículos rechazados.");
  } catch (error) {
    lista.innerHTML = "<p class='lista-vacia'>Error al cargar.</p>";
    console.error(error);
    avisoSinConexion("No se pudieron cargar los artículos. Revisa tu internet.");
  }
}

async function cargarPublicados(categoria) {
  const lista = document.getElementById("lista-publicados");
  lista.innerHTML = "<p class='lista-vacia'>Cargando...</p>";
  try {
    const snap = await getDocs(query(
      collection(db, "articulos"),
      where("estado",    "==", "publicado"),
      where("categoria", "==", categoria),
      orderBy("fechaPublicacion", "desc")
    ));
    renderLista(lista, snap, "publicado", "Sin artículos publicados en esta categoría.");
    pintarLecturas(lista);
  } catch (error) {
    lista.innerHTML = "<p class='lista-vacia'>Error al cargar.</p>";
    console.error(error);
    avisoSinConexion("No se pudieron cargar los artículos. Revisa tu internet.");
  }
}

// --- RENDER LISTA GENÉRICO ---
function renderLista(lista, snap, estado, msgVacio) {
  if (snap.empty) {
    lista.innerHTML = `<p class='lista-vacia'>${msgVacio}</p>`;
    return;
  }
  lista.innerHTML = "";
  snap.forEach(documento => {
    const datos = documento.data();
    const fecha = (
      datos.fechaPublicacion ?? datos.fechaAceptado ?? datos.fechaRechazado ?? datos.fecha
    )?.toDate().toLocaleDateString("es-MX") ?? "—";
    lista.appendChild(crearFila(documento.id, datos, fecha, estado));
  });
}

// --- CREAR FILA ---
function crearFila(id, datos, fecha, estado) {
  const fila = document.createElement("div");
  const territorio = datos.categoria === "vida_estudiantil";
  fila.className = "articulo-fila articulo-fila-clickable" + (territorio ? " fila-territorio" : "");
  const categoriaHTML = territorio
    ? `<span class="etiqueta-territorio">${escaparHTML(nombreCategoria(datos.categoria))}</span>`
    : escaparHTML(nombreCategoria(datos.categoria));

  const badges = {
    borrador:  `<span class="estado-borrador">Pendiente</span>`,
    aceptado:  `<span class="estado-aceptado">Aceptado</span>`,
    publicado: `<span class="estado-publicado">Publicado</span>`,
    rechazado: `<span class="estado-rechazado">Rechazado</span>`,
    archivado: `<span class="estado-archivado">Archivado</span>`,
  };
  const vence = estado === "rechazado" || estado === "archivado" ? avisoVencimiento(datos) : "";

  // Destacar solo alimenta "Te puede interesar", donde Territorio estudiantil no aparece
  const btnDestHTML = estado === "publicado" && !territorio ? `
    <button class="btn-destacado ${datos.destacado ? "btn-destacado-activo" : ""}" data-id="${id}">
      ${datos.destacado ? "★ Destacado" : "☆ Destacar"}
    </button>` : "";

  fila.innerHTML = `
    <img src="${urlSegura(datos.imagenURL)}" alt="${escaparHTML(datos.titulo)}" class="articulo-miniatura" loading="lazy">
    <div class="articulo-fila-info">
      <p class="articulo-fila-titulo">${escaparHTML(datos.titulo)}</p>
      <p class="articulo-fila-meta">${categoriaHTML} · ${fecha}${estado === "publicado" ? `<span data-lecturas="${escaparHTML(id)}"></span>` : ""}</p>
      ${vence ? `<p class="aviso-vence${estado === "archivado" ? " aviso-vence-final" : ""}">${escaparHTML(vence.replace(" si no lo corriges", ""))}</p>` : ""}
    </div>
    ${badges[estado] ?? ""}
    ${btnDestHTML}`;

  fila.addEventListener("click", (e) => {
    if (e.target.closest(".btn-destacado")) return;
    // Publicado de Territorio → mismo formulario que su sección (título, contenido e imágenes)
    if (territorio && estado === "publicado") abrirFormVida(id, datos);
    else abrirVista(id, datos, estado);
  });

  const btnDest = fila.querySelector(".btn-destacado");
  if (btnDest) {
    btnDest.addEventListener("click", async (e) => {
      e.stopPropagation();
      btnDest.disabled = true;
      await toggleDestacadoConLimite(id, datos);
      const tabActivo = document.querySelector("#tabs-publicados .tab.activo");
      await cargarPublicados(tabActivo ? tabActivo.dataset.cat : "mundo");
    });
  }

  return fila;
}

// --- ABRIR VISTA DE ARTÍCULO ---
function abrirVista(id, datos, estado) {
  articuloActual = { id, datos, estado };
  ocultarZonaRechazo();
  ocultarZonaEdicion();
  ocultarZonaEncuadre();

  const parrafos = (datos.contenido || "").split("\n\n");
  const mitad    = Math.ceil(parrafos.length / 2);
  const parte1   = renderContenido(parrafos.slice(0, mitad).join("\n\n"));
  const parte2   = renderContenido(parrafos.slice(mitad).join("\n\n"));

  const img2 = urlSegura(datos.imagen2URL) ? `<img src="${urlSegura(datos.imagen2URL)}" alt="" class="art-imagen-extra" loading="lazy">` : "";
  const img3 = urlSegura(datos.imagen3URL) ? `<img src="${urlSegura(datos.imagen3URL)}" alt="" class="art-imagen-extra" loading="lazy">` : "";

  let fechaTexto;
  if (estado === "publicado" && datos.fechaPublicacion) {
    fechaTexto = datos.fechaPublicacion.toDate().toLocaleDateString("es-MX", {
      year: "numeric", month: "long", day: "numeric"
    });
  } else if (estado === "rechazado" && datos.fechaRechazado) {
    fechaTexto = `Rechazado el ${datos.fechaRechazado.toDate().toLocaleDateString("es-MX")}`;
  } else {
    fechaTexto = "Sin publicar";
  }

  const motivoHtml = (estado === "rechazado" || estado === "archivado") && datos.motivoRechazo
    ? `<div class="aviso-rechazo-vista">
        <strong>Motivo del rechazo:</strong>
        <span>${escaparHTML(datos.motivoRechazo)}</span>
       </div>` : "";

  document.getElementById("vista-articulo").innerHTML = `
    ${motivoHtml}
    <p class="art-categoria">${escaparHTML(nombreCategoria(datos.categoria))}</p>
    <h1 class="art-titulo">${escaparHTML(datos.titulo)}</h1>
    <p class="art-meta">${fechaTexto}${(estado === "aceptado" || estado === "publicado") && datos.uid ? ' · Escrito por <span id="escritor-nombre">—</span>' : ""}${estado === "publicado" ? `<span data-lecturas="${escaparHTML(id)}"></span>` : ""}</p>
    <img src="${urlSegura(datos.imagenURL)}" alt="${escaparHTML(datos.titulo)}" class="art-imagen-principal">
    <div class="art-contenido">${parte1}</div>
    ${img2}
    <div class="art-contenido">${parte2}</div>
    ${img3}`;
  pintarLecturas(document.getElementById("vista-articulo"));

  if ((estado === "aceptado" || estado === "publicado") && datos.uid) {
    getDoc(doc(db, "usuarios", datos.uid)).then(snap => {
      const el = document.getElementById("escritor-nombre");
      if (el) el.textContent = snap.exists() ? (snap.data().nombre || datos.uid) : datos.uid;
    }).catch(() => {});
  }

  const btnAceptar  = document.getElementById("btn-aceptar");
  const btnPublicar = document.getElementById("btn-publicar");
  const btnEditar   = document.getElementById("btn-editar");
  const btnRechazar = document.getElementById("btn-rechazar");
  const btnDestacar = document.getElementById("btn-destacar");

  document.getElementById("vista-estado").textContent = "";

  btnAceptar.style.display  = estado === "borrador"  ? "inline-block" : "none";
  btnPublicar.style.display = estado === "aceptado"  ? "inline-block" : "none";
  btnEditar.style.display   = estado === "aceptado"  ? "inline-block" : "none";
  btnRechazar.style.display = (estado === "borrador" || estado === "aceptado") ? "inline-block" : "none";
  btnDestacar.style.display = estado === "publicado" ? "inline-block" : "none";
  // Renovar plazo: solo el editor (no el admin), en rechazados y archivados por rechazo
  document.getElementById("btn-renovar").style.display =
    (estado === "rechazado" || estado === "archivado") && rolActual === "editor" ? "inline-block" : "none";
  // Las reglas dejan al editor modificar aceptados y publicados, no pendientes
  document.getElementById("btn-encuadre").style.display =
    (estado === "aceptado" || estado === "publicado") && datos.imagenURL ? "inline-block" : "none";

  // Las acciones que terminan bien dejan su botón desactivado; se reactivan al abrir otra vista
  document.querySelectorAll("#panel-vista button").forEach(b => { b.disabled = false; });

  if (estado === "publicado") {
    btnDestacar.textContent = datos.destacado ? "★ Quitar destacado" : "☆ Destacar";
    btnDestacar.className   = `btn-destacado ${datos.destacado ? "btn-destacado-activo" : ""}`;
  }

  document.getElementById("panel-lista").style.display = "none";
  document.getElementById("panel-vista").style.display = "block";
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function ocultarZonaRechazo() {
  document.getElementById("zona-rechazo").style.display = "none";
  document.getElementById("motivo-rechazo").value       = "";
}

function ocultarZonaEdicion() {
  document.getElementById("zona-edicion").style.display = "none";
}

// --- VOLVER AL PANEL ---
document.getElementById("btn-volver").addEventListener("click", () => {
  document.getElementById("panel-vista").style.display = "none";
  document.getElementById("panel-lista").style.display = "block";
  articuloActual = null;
  ocultarZonaRechazo();
});

// --- ACEPTAR (borrador → aceptado) ---
document.getElementById("btn-aceptar").addEventListener("click", async () => {
  if (!articuloActual) return;
  const btn    = document.getElementById("btn-aceptar");
  const estado = document.getElementById("vista-estado");

  btn.disabled       = true;
  estado.style.color = "#555";
  estado.textContent = "Guardando...";

  try {
    await updateDoc(doc(db, "articulos", articuloActual.id), {
      estado:        "aceptado",
      fechaAceptado: Timestamp.now()
    });
    estado.style.color = "green";
    estado.textContent = "Artículo aceptado.";
    setTimeout(volverYRecargar, 800);
  } catch (error) {
    estado.style.color = "var(--rojo)";
    estado.textContent = "Error. Intenta de nuevo.";
    btn.disabled = false;
    console.error(error);
  }
});

// --- PUBLICAR (aceptado → publicado) ---
document.getElementById("btn-publicar").addEventListener("click", async () => {
  if (!articuloActual) return;
  const btn    = document.getElementById("btn-publicar");
  const estado = document.getElementById("vista-estado");

  btn.disabled       = true;
  estado.style.color = "#555";
  estado.textContent = "Publicando...";

  try {
    await updateDoc(doc(db, "articulos", articuloActual.id), {
      estado:           "publicado",
      fechaPublicacion: Timestamp.now()
    });
    estado.style.color = "green";
    estado.textContent = "¡Artículo publicado!";
    setTimeout(volverYRecargar, 800);
  } catch (error) {
    estado.style.color = "var(--rojo)";
    estado.textContent = "Error. Intenta de nuevo.";
    btn.disabled = false;
    console.error(error);
  }
});

// --- EDITAR (solo para aceptados) ---
document.getElementById("btn-editar").addEventListener("click", () => {
  const zona = document.getElementById("zona-edicion");
  if (zona.style.display === "block") {
    ocultarZonaEdicion();
    return;
  }
  ocultarZonaRechazo();
  ocultarZonaEncuadre();
  document.getElementById("edicion-titulo").value    = articuloActual.datos.titulo    || "";
  document.getElementById("edicion-contenido").value = articuloActual.datos.contenido || "";
  prepararImagenesEdicion(articuloActual.datos);
  zona.style.display = "block";
  document.getElementById("edicion-titulo").focus();
});

document.getElementById("btn-cancelar-edicion").addEventListener("click", ocultarZonaEdicion);

document.getElementById("btn-confirmar-edicion").addEventListener("click", async () => {
  if (!articuloActual) return;
  const titulo    = document.getElementById("edicion-titulo").value.trim();
  const contenido = document.getElementById("edicion-contenido").value.trim();
  if (!titulo)    { document.getElementById("edicion-titulo").focus();    return; }
  if (!contenido) { document.getElementById("edicion-contenido").focus(); return; }

  const conImagenes = document.getElementById("edicion-imagenes").style.display !== "none";
  const archivo     = conImagenes ? document.getElementById("edicion-imagen").files[0]  : null;
  const archivo2    = conImagenes ? document.getElementById("edicion-imagen2").files[0] : null;
  if (archivo) {
    const error = await validarImagen(archivo, LIMITE_PORTADA, true);
    if (error) { mostrarErrorEdicion("error-edicion-imagen", error); return; }
  }
  if (archivo2) {
    const error = await validarImagen(archivo2, LIMITE_DOC, false);
    if (error) { mostrarErrorEdicion("error-edicion-imagen2", error); return; }
  }

  const btn    = document.getElementById("btn-confirmar-edicion");
  const estado = document.getElementById("vista-estado");

  btn.disabled       = true;
  estado.style.color = "#555";
  estado.textContent = "Guardando...";

  try {
    const cambios = { titulo, contenido };
    if (archivo)  { estado.textContent = "Subiendo portada..."; cambios.imagenURL  = await subirImagenVida(archivo);  }
    if (archivo2) { estado.textContent = "Subiendo imagen...";  cambios.imagen2URL = await subirImagenVida(archivo2); }
    await updateDoc(doc(db, "articulos", articuloActual.id), cambios);
    Object.assign(articuloActual.datos, cambios);
    abrirVista(articuloActual.id, articuloActual.datos, articuloActual.estado);
    document.getElementById("vista-estado").style.color = "green";
    document.getElementById("vista-estado").textContent = "Cambios guardados.";
  } catch (error) {
    estado.style.color = "var(--rojo)";
    estado.textContent = "Error. Intenta de nuevo.";
    btn.disabled = false;
    console.error(error);
  }
});

// Imágenes en "Editar": solo Territorio estudiantil y solo el editor (el admin no sube a Storage)
function prepararImagenesEdicion(datos) {
  const bloque = document.getElementById("edicion-imagenes");
  const mostrar = datos.categoria === "vida_estudiantil" && rolActual === "editor";
  bloque.style.display = mostrar ? "block" : "none";
  if (!mostrar) return;

  document.getElementById("edicion-imagen").value  = "";
  document.getElementById("edicion-imagen2").value = "";
  document.getElementById("error-edicion-imagen").style.display  = "none";
  document.getElementById("error-edicion-imagen2").style.display = "none";

  const previa = document.getElementById("edicion-previa");
  previa.src           = urlSegura(datos.imagenURL);
  previa.style.display = datos.imagenURL ? "block" : "none";
  document.getElementById("btn-descargar-edicion-portada").style.display = datos.imagenURL ? "inline-block" : "none";

  const previa2 = document.getElementById("edicion-previa2");
  previa2.src           = urlSegura(datos.imagen2URL);
  previa2.style.display = datos.imagen2URL ? "block" : "none";
  document.getElementById("btn-descargar-edicion-imagen2").style.display = datos.imagen2URL ? "inline-block" : "none";
}

function mostrarErrorEdicion(idError, texto) {
  const el = document.getElementById(idError);
  el.textContent   = texto;
  el.style.display = "block";
}

async function previsualizarEdicion(e, limite, checkDims, idError, idPrevia) {
  const archivo = e.target.files[0];
  document.getElementById(idError).style.display = "none";
  if (!archivo) return;
  const error = await validarImagen(archivo, limite, checkDims);
  if (error) { mostrarErrorEdicion(idError, error); e.target.value = ""; return; }
  const previa = document.getElementById(idPrevia);
  previa.src           = URL.createObjectURL(archivo);
  previa.style.display = "block";
}

document.getElementById("edicion-imagen").addEventListener("change", (e) =>
  previsualizarEdicion(e, LIMITE_PORTADA, true, "error-edicion-imagen", "edicion-previa"));
document.getElementById("edicion-imagen2").addEventListener("change", (e) =>
  previsualizarEdicion(e, LIMITE_DOC, false, "error-edicion-imagen2", "edicion-previa2"));

document.getElementById("btn-descargar-edicion-portada").addEventListener("click", () => {
  if (articuloActual?.datos?.imagenURL) descargarImagen(articuloActual.datos.imagenURL, articuloActual.datos.titulo, "-portada");
});
document.getElementById("btn-descargar-edicion-imagen2").addEventListener("click", () => {
  if (articuloActual?.datos?.imagen2URL) descargarImagen(articuloActual.datos.imagen2URL, articuloActual.datos.titulo, "-imagen2");
});

// --- ENCUADRE DE PORTADA ---
// La portada recorta la foto con proporciones distintas; el editor elige qué parte debe quedar a la vista.
// Proporciones (ancho/alto) medidas en la portada a 960 px.
const PREVIAS_ENCUADRE = [
  { nombre: "Grande",  proporcion: 1.4 },  // Últimas noticias principal, Explorar
  { nombre: "Tarjeta", proporcion: 1.6 },  // Territorio principal (PC) y carruseles (celular y "Te puede interesar")
  { nombre: "Pequeña", proporcion: 1.2 },  // Últimas noticias secundarias, miniaturas
];

// Monta la herramienta en `raiz` y devuelve { obtener() } con { x, y } en %
function montarEncuadre(raiz, url, encuadre) {
  const u = String(url ?? "");
  const css = /^(https?:|blob:)/i.test(u) && !/["\\\n]/.test(u) ? `url("${u}")` : "";
  let x = Number.isFinite(Number(encuadre?.x)) ? Number(encuadre.x) : 50;
  let y = Number.isFinite(Number(encuadre?.y)) ? Number(encuadre.y) : 50;

  raiz.innerHTML = `
    <p class="campo-ayuda">Haz clic o arrastra sobre la parte de la foto que siempre debe verse en la portada.</p>
    <div class="encuadre-lienzo"><img class="encuadre-foto" alt="Portada"><span class="encuadre-punto"></span></div>
    <div class="encuadre-previas">
      ${PREVIAS_ENCUADRE.map(p => `
        <figure><div class="encuadre-previa" style="aspect-ratio:${p.proporcion}"></div><figcaption>${p.nombre}</figcaption></figure>`).join("")}
    </div>
    <button type="button" class="btn-secundario encuadre-centrar" style="font-size:0.8rem; padding:5px 12px;">Centrar</button>`;

  raiz.querySelector(".encuadre-foto").src = u;
  const lienzo  = raiz.querySelector(".encuadre-lienzo");
  const punto   = raiz.querySelector(".encuadre-punto");
  const previas = raiz.querySelectorAll(".encuadre-previa");
  previas.forEach(p => { p.style.backgroundImage = css; });

  const pintar = () => {
    punto.style.left = `${x}%`;
    punto.style.top  = `${y}%`;
    previas.forEach(p => { p.style.backgroundPosition = `${Math.round(x)}% ${Math.round(y)}%`; });
  };
  const mover = (e) => {
    const r = lienzo.getBoundingClientRect();
    x = Math.min(100, Math.max(0, (e.clientX - r.left) / r.width  * 100));
    y = Math.min(100, Math.max(0, (e.clientY - r.top)  / r.height * 100));
    pintar();
  };
  lienzo.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    lienzo.setPointerCapture(e.pointerId);
    mover(e);
  });
  lienzo.addEventListener("pointermove", (e) => { if (lienzo.hasPointerCapture(e.pointerId)) mover(e); });
  raiz.querySelector(".encuadre-centrar").addEventListener("click", () => { x = 50; y = 50; pintar(); });

  pintar();
  return { obtener: () => ({ x: Math.round(x), y: Math.round(y) }) };
}

// Encuadre desde la vista (aceptados y publicados de cualquier categoría)
let encuadreVista = null;

function ocultarZonaEncuadre() {
  document.getElementById("zona-encuadre").style.display = "none";
  encuadreVista = null;
}

document.getElementById("btn-encuadre").addEventListener("click", () => {
  const zona = document.getElementById("zona-encuadre");
  if (zona.style.display === "block") { ocultarZonaEncuadre(); return; }
  ocultarZonaEdicion();
  ocultarZonaRechazo();
  encuadreVista = montarEncuadre(document.getElementById("encuadre-vista"),
    articuloActual.datos.imagenURL, articuloActual.datos.encuadre);
  zona.style.display = "block";
});

document.getElementById("btn-cancelar-encuadre").addEventListener("click", ocultarZonaEncuadre);

document.getElementById("btn-guardar-encuadre").addEventListener("click", async () => {
  if (!articuloActual || !encuadreVista) return;
  const btn    = document.getElementById("btn-guardar-encuadre");
  const estado = document.getElementById("vista-estado");
  const encuadre = encuadreVista.obtener();

  btn.disabled       = true;
  estado.style.color = "#555";
  estado.textContent = "Guardando encuadre...";
  try {
    await updateDoc(doc(db, "articulos", articuloActual.id), { encuadre });
    articuloActual.datos.encuadre = encuadre;
    ocultarZonaEncuadre();
    estado.style.color = "green";
    estado.textContent = "Encuadre guardado.";
  } catch (error) {
    estado.style.color = "var(--rojo)";
    estado.textContent = "Error. Intenta de nuevo.";
    console.error(error);
  } finally {
    btn.disabled = false;
  }
});

// --- RENOVAR PLAZO (rechazado o archivado por rechazo → rechazado con fecha de hoy) ---
// La fecha de rechazo se sobrescribe a propósito: el contador vuelve a 30 días para archivar y 60 para eliminar
document.getElementById("btn-renovar").addEventListener("click", async () => {
  if (!articuloActual) return;
  if (!confirm(`¿Renovar el plazo de "${articuloActual.datos.titulo}"?\n\nEl escritor tendrá otra vez 30 días antes de que se archive y 60 antes de que se elimine.`)) return;

  const btn    = document.getElementById("btn-renovar");
  const estado = document.getElementById("vista-estado");
  btn.disabled       = true;
  estado.style.color = "#555";
  estado.textContent = "Renovando...";
  try {
    await updateDoc(doc(db, "articulos", articuloActual.id), {
      estado:              "rechazado",
      fechaRechazado:      serverTimestamp(),
      archivadoPorRechazo: null,
    });
    estado.style.color = "green";
    estado.textContent = "Plazo renovado.";
    setTimeout(volverYRecargar, 800);
  } catch (error) {
    estado.style.color = "var(--rojo)";
    estado.textContent = "Error. Intenta de nuevo.";
    btn.disabled = false;
    console.error(error);
  }
});

// --- RECHAZAR: toggle zona ---
document.getElementById("btn-rechazar").addEventListener("click", () => {
  const zona = document.getElementById("zona-rechazo");
  zona.style.display = zona.style.display === "block" ? "none" : "block";
  if (zona.style.display === "block") {
    ocultarZonaEdicion();
    ocultarZonaEncuadre();
    document.getElementById("motivo-rechazo").focus();
  }
});

document.getElementById("btn-cancelar-rechazo").addEventListener("click", ocultarZonaRechazo);

document.getElementById("btn-confirmar-rechazo").addEventListener("click", async () => {
  if (!articuloActual) return;
  const motivo = document.getElementById("motivo-rechazo").value.trim();
  if (!motivo) {
    document.getElementById("motivo-rechazo").focus();
    return;
  }

  const btn    = document.getElementById("btn-confirmar-rechazo");
  const estado = document.getElementById("vista-estado");

  btn.disabled       = true;
  estado.style.color = "#555";
  estado.textContent = "Rechazando...";

  try {
    await updateDoc(doc(db, "articulos", articuloActual.id), {
      estado:         "rechazado",
      motivoRechazo:  motivo,
      fechaRechazado: Timestamp.now()
    });
    estado.style.color = "green";
    estado.textContent = "Artículo rechazado.";
    setTimeout(volverYRecargar, 800);
  } catch (error) {
    estado.style.color = "var(--rojo)";
    estado.textContent = "Error. Intenta de nuevo.";
    btn.disabled = false;
    console.error(error);
  }
});

// --- DESTACAR DESDE VISTA ---
document.getElementById("btn-destacar").addEventListener("click", async () => {
  if (!articuloActual || articuloActual.estado !== "publicado") return;
  const btn = document.getElementById("btn-destacar");
  btn.disabled = true;
  try {
    await toggleDestacadoConLimite(articuloActual.id, articuloActual.datos);
    btn.textContent = articuloActual.datos.destacado ? "★ Quitar destacado" : "☆ Destacar";
    btn.className   = `btn-destacado ${articuloActual.datos.destacado ? "btn-destacado-activo" : ""}`;
  } catch (error) {
    console.error(error);
  } finally {
    btn.disabled = false;
  }
});

// --- TOGGLE DESTACADO FIFO ---
async function toggleDestacadoConLimite(id, datos) {
  const nuevoEstado = !datos.destacado;

  if (nuevoEstado) {
    const snap = await getDocs(query(
      collection(db, "articulos"),
      where("estado",        "==", "publicado"),
      where("categoria",     "==", datos.categoria),
      where("destacado",     "==", true),
      orderBy("fechaDestacado", "asc")
    ));
    if (snap.size >= MAX_DESTACADOS) {
      await updateDoc(doc(db, "articulos", snap.docs[0].id), { destacado: false });
    }
    await updateDoc(doc(db, "articulos", id), {
      destacado:      true,
      fechaDestacado: Timestamp.now()
    });
  } else {
    await updateDoc(doc(db, "articulos", id), { destacado: false });
  }

  datos.destacado = nuevoEstado;
}

// --- HELPER: volver y recargar ---
function volverYRecargar() {
  document.getElementById("panel-vista").style.display = "none";
  document.getElementById("panel-lista").style.display = "block";
  articuloActual = null;
  ocultarZonaRechazo();
  cargarTodo();
}

// --- TABS DE PUBLICADOS ---
document.querySelectorAll("#tabs-publicados .tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll("#tabs-publicados .tab").forEach(t => t.classList.remove("activo"));
    tab.classList.add("activo");
    cargarPublicados(tab.dataset.cat);
  });
});

// ─────────────────────────────────────────────────
// VIDA ESTUDIANTIL
// ─────────────────────────────────────────────────

async function cargarVidaEstudiantil() {
  const lista = document.getElementById("lista-vida");
  lista.innerHTML = "<p class='lista-vacia'>Cargando...</p>";
  try {
    const snap = await getDocs(query(
      collection(db, "articulos"),
      where("estado",    "==", "publicado"),
      where("categoria", "==", "vida_estudiantil"),
      orderBy("fechaPublicacion", "desc")
    ));
    if (snap.empty) {
      lista.innerHTML = "<p class='lista-vacia'>Sin publicaciones de Territorio estudiantil.</p>";
      return;
    }
    lista.innerHTML = "";
    snap.forEach(documento => {
      const datos = documento.data();
      const fecha = datos.fechaPublicacion?.toDate().toLocaleDateString("es-MX") ?? "—";
      lista.appendChild(crearFilaVida(documento.id, datos, fecha));
    });
    pintarLecturas(lista);
  } catch (error) {
    lista.innerHTML = "<p class='lista-vacia'>Error al cargar.</p>";
    console.error(error);
    avisoSinConexion("No se pudieron cargar los artículos. Revisa tu internet.");
  }
}

function crearFilaVida(id, datos, fecha) {
  const fila = document.createElement("div");
  fila.className = "articulo-fila articulo-fila-clickable fila-territorio";
  fila.innerHTML = `
    <img src="${urlSegura(datos.imagenURL)}" alt="${escaparHTML(datos.titulo)}" class="articulo-miniatura" loading="lazy">
    <div class="articulo-fila-info">
      <p class="articulo-fila-titulo">${escaparHTML(datos.titulo)}</p>
      <p class="articulo-fila-meta"><span class="etiqueta-territorio">Territorio estudiantil</span> · ${fecha}<span data-lecturas="${escaparHTML(id)}"></span></p>
    </div>
    <span class="estado-publicado">Publicado</span>`;
  fila.addEventListener("click", () => abrirFormVida(id, datos));
  return fila;
}

function mostrarPanelVida() {
  document.querySelectorAll("#panel-vida-form button").forEach(b => { b.disabled = false; });
  document.getElementById("panel-lista").style.display    = "none";
  document.getElementById("panel-vida-form").style.display = "block";
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function abrirFormVida(id, datos) {
  vidaEnEdicion     = { id, datos };
  quitarVidaPortada = false;
  quitarVidaImagen2 = false;

  document.getElementById("vida-titulo").value    = datos.titulo    || "";
  document.getElementById("vida-contenido").value = datos.contenido || "";
  document.getElementById("vida-imagen").value    = "";
  document.getElementById("vida-imagen2").value   = "";
  document.getElementById("error-vida-imagen").style.display  = "none";
  document.getElementById("error-vida-imagen2").style.display = "none";

  document.getElementById("btn-descargar-vida-portada").style.display = datos.imagenURL  ? "inline-block" : "none";
  document.getElementById("btn-descargar-vida-imagen2").style.display = datos.imagen2URL ? "inline-block" : "none";

  if (datos.imagenURL) {
    document.getElementById("vida-previa").src                        = datos.imagenURL;
    document.getElementById("vida-previa-contenedor").style.display   = "block";
    document.getElementById("btn-quitar-vida-portada").style.display  = "inline-block";
  } else {
    document.getElementById("vida-previa-contenedor").style.display   = "none";
    document.getElementById("btn-quitar-vida-portada").style.display  = "none";
  }
  mostrarEncuadreVida(datos.imagenURL, datos.encuadre);

  if (datos.imagen2URL) {
    document.getElementById("vida-previa2").src                        = datos.imagen2URL;
    document.getElementById("vida-previa2-contenedor").style.display   = "block";
    document.getElementById("btn-quitar-vida-imagen2").style.display   = "inline-block";
  } else {
    document.getElementById("vida-previa2-contenedor").style.display   = "none";
    document.getElementById("btn-quitar-vida-imagen2").style.display   = "none";
  }

  document.getElementById("ayuda-vida-imagen").textContent      = "JPG, PNG o WebP · Mín 600 × 400 px · Se optimiza automáticamente · Deja vacío para conservar la imagen actual.";
  document.getElementById("titulo-vida-form").textContent       = "EDITAR PUBLICACIÓN";
  document.getElementById("btn-publicar-vida").textContent      = "Guardar cambios";
  // Solo se eliminan las del editor; las de escritores conservan su autoría y flujo
  document.getElementById("btn-eliminar-vida").style.display    = datos.uid ? "none" : "inline-block";
  document.getElementById("vida-form-estado").textContent       = "";

  mostrarPanelVida();
}

document.getElementById("btn-nueva-vida").addEventListener("click", () => {
  vidaEnEdicion     = null;
  quitarVidaPortada = false;
  quitarVidaImagen2 = false;

  document.getElementById("form-vida").reset();
  document.getElementById("vida-imagen").value  = "";
  document.getElementById("vida-imagen2").value = "";
  document.getElementById("vida-previa").src    = "";
  document.getElementById("vida-previa2").src   = "";

  document.getElementById("vida-previa-contenedor").style.display   = "none";
  document.getElementById("vida-previa2-contenedor").style.display   = "none";
  document.getElementById("btn-quitar-vida-portada").style.display   = "none";
  document.getElementById("btn-quitar-vida-imagen2").style.display   = "none";
  document.getElementById("btn-descargar-vida-portada").style.display = "none";
  document.getElementById("btn-descargar-vida-imagen2").style.display = "none";
  document.getElementById("error-vida-imagen").style.display         = "none";
  document.getElementById("error-vida-imagen2").style.display        = "none";
  document.getElementById("ayuda-vida-imagen").textContent           = "Obligatoria · JPG, PNG o WebP · Mín 600 × 400 px · Se optimiza automáticamente";
  document.getElementById("titulo-vida-form").textContent            = "NUEVA PUBLICACIÓN";
  document.getElementById("btn-publicar-vida").textContent           = "Publicar";
  document.getElementById("btn-eliminar-vida").style.display         = "none";
  document.getElementById("vida-form-estado").textContent            = "";
  mostrarEncuadreVida(null);

  mostrarPanelVida();
});

document.getElementById("btn-cancelar-vida").addEventListener("click", () => {
  document.getElementById("panel-vida-form").style.display = "none";
  document.getElementById("panel-lista").style.display     = "block";
  vidaEnEdicion     = null;
  quitarVidaPortada = false;
  quitarVidaImagen2 = false;
});

// Validación de imagen (duplicada de escritor.js por diseño sin bundler)
async function validarImagen(archivo, limite, checkDims) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(archivo.type)) {
    return "Solo se admiten imágenes JPG, PNG o WebP.";
  }
  const mb = (limite / 1024 / 1024).toFixed(0);
  if (archivo.size > limite) {
    return `La imagen no puede superar ${mb} MB.`;
  }
  if (!checkDims) return null;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(archivo);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (img.naturalWidth < MIN_W || img.naturalHeight < MIN_H) {
        resolve(`La imagen debe medir al menos ${MIN_W} × ${MIN_H} px (tiene ${img.naturalWidth} × ${img.naturalHeight} px).`);
      } else {
        resolve(null);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve("No se pudo leer la imagen."); };
    img.src = url;
  });
}

async function manejarCambioImagenVida(e, limite, checkDims, idError, idPrevia, idPreviaCont) {
  const archivo    = e.target.files[0];
  const errEl      = document.getElementById(idError);
  const previaCont = document.getElementById(idPreviaCont);
  errEl.style.display = "none";
  if (!archivo) return;
  const error = await validarImagen(archivo, limite, checkDims);
  if (error) {
    errEl.textContent        = error;
    errEl.style.display      = "block";
    e.target.value           = "";
    previaCont.style.display = "none";
    return;
  }
  document.getElementById(idPrevia).src = URL.createObjectURL(archivo);
  previaCont.style.display = "block";
}

document.getElementById("vida-imagen").addEventListener("change", async (e) => {
  quitarVidaPortada = false;
  document.getElementById("btn-descargar-vida-portada").style.display = "none";
  await manejarCambioImagenVida(e, LIMITE_PORTADA, true, "error-vida-imagen", "vida-previa", "vida-previa-contenedor");
  // Foto nueva → encuadre desde el centro
  const archivo = e.target.files[0];
  if (archivo) mostrarEncuadreVida(document.getElementById("vida-previa").src, null);
});

function mostrarEncuadreVida(url, encuadre) {
  const raiz = document.getElementById("vida-encuadre");
  encuadreVida = url ? montarEncuadre(raiz, url, encuadre) : null;
  document.getElementById("vida-encuadre-campo").style.display = url ? "" : "none";
}

document.getElementById("vida-imagen2").addEventListener("change", (e) => {
  quitarVidaImagen2 = false;
  document.getElementById("btn-descargar-vida-imagen2").style.display = "none";
  manejarCambioImagenVida(e, LIMITE_DOC, false, "error-vida-imagen2", "vida-previa2", "vida-previa2-contenedor");
});

document.getElementById("btn-quitar-vida-portada").addEventListener("click", () => {
  quitarVidaPortada = true;
  mostrarEncuadreVida(null);
  document.getElementById("btn-descargar-vida-portada").style.display = "none";
  document.getElementById("vida-imagen").value                      = "";
  document.getElementById("vida-previa").src                        = "";
  document.getElementById("vida-previa-contenedor").style.display   = "none";
  document.getElementById("btn-quitar-vida-portada").style.display  = "none";
  document.getElementById("error-vida-imagen").style.display        = "none";
});

document.getElementById("btn-quitar-vida-imagen2").addEventListener("click", () => {
  quitarVidaImagen2 = true;
  document.getElementById("btn-descargar-vida-imagen2").style.display = "none";
  document.getElementById("vida-imagen2").value                     = "";
  document.getElementById("vida-previa2").src                       = "";
  document.getElementById("vida-previa2-contenedor").style.display  = "none";
  document.getElementById("btn-quitar-vida-imagen2").style.display  = "none";
});

// Descarga la imagen ya subida para mejorarla fuera y volver a subirla.
// Si el bucket no permite fetch (CORS), se abre en otra pestaña para guardarla a mano.
async function descargarImagen(url, titulo, sufijo) {
  const base = String(titulo || "imagen").normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "imagen";
  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(resp.status);
    const blob = await resp.blob();
    const ext  = { "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" }[blob.type] ?? "jpg";
    const a    = document.createElement("a");
    a.href     = URL.createObjectURL(blob);
    a.download = `${base}${sufijo}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch {
    window.open(url, "_blank", "noopener");
  }
}

document.getElementById("btn-descargar-vida-portada").addEventListener("click", () => {
  if (vidaEnEdicion?.datos?.imagenURL) descargarImagen(vidaEnEdicion.datos.imagenURL, vidaEnEdicion.datos.titulo, "-portada");
});

document.getElementById("btn-descargar-vida-imagen2").addEventListener("click", () => {
  if (vidaEnEdicion?.datos?.imagen2URL) descargarImagen(vidaEnEdicion.datos.imagen2URL, vidaEnEdicion.datos.titulo, "-imagen2");
});

// El editor solo sube imágenes de Territorio; la etiqueta impide que la limpieza del admin las borre
async function subirImagenVida(original) {
  const archivo    = await optimizarImagen(original);
  const ruta       = `articulos/${uidActual}/${Date.now()}_${archivo.name}`;
  const storageRef = ref(storage, ruta);
  await uploadBytes(storageRef, archivo, { customMetadata: { categoria: "vida_estudiantil" } });
  return getDownloadURL(storageRef);
}

document.getElementById("form-vida").addEventListener("submit", async (e) => {
  e.preventDefault();

  const titulo      = document.getElementById("vida-titulo").value.trim();
  const contenido   = document.getElementById("vida-contenido").value.trim();
  const archivo     = document.getElementById("vida-imagen").files[0];
  const archivo2    = document.getElementById("vida-imagen2").files[0];
  const errImg      = document.getElementById("error-vida-imagen");
  const errImg2     = document.getElementById("error-vida-imagen2");
  const estadoTexto = document.getElementById("vida-form-estado");
  const btnPublicar = document.getElementById("btn-publicar-vida");

  if (!vidaEnEdicion && !archivo) {
    errImg.textContent   = "La imagen de portada es obligatoria.";
    errImg.style.display = "block";
    return;
  }

  if (archivo) {
    const error = await validarImagen(archivo, LIMITE_PORTADA, true);
    if (error) { errImg.textContent = error; errImg.style.display = "block"; return; }
    errImg.style.display = "none";
  }

  if (archivo2) {
    const error = await validarImagen(archivo2, LIMITE_DOC, false);
    if (error) { errImg2.textContent = error; errImg2.style.display = "block"; return; }
    errImg2.style.display = "none";
  }

  btnPublicar.disabled      = true;
  estadoTexto.style.color   = "#555";

  try {
    let imagenURL  = vidaEnEdicion?.datos?.imagenURL  ?? null;
    let imagen2URL = vidaEnEdicion?.datos?.imagen2URL ?? null;

    if (archivo)  { estadoTexto.textContent = "Subiendo portada...";  imagenURL  = await subirImagenVida(archivo);  }
    if (archivo2) { estadoTexto.textContent = "Subiendo imagen...";   imagen2URL = await subirImagenVida(archivo2); }

    if (!vidaEnEdicion) {
      estadoTexto.textContent = "Publicando...";
      await addDoc(collection(db, "articulos"), {
        titulo,
        contenido,
        estado:           "publicado",
        categoria:        "vida_estudiantil",
        subcategoria:     null,
        continente:       null,
        uid:              null,
        imagenURL,
        imagen2URL:       imagen2URL ?? null,
        encuadre:         encuadreVida?.obtener() ?? null,
        fecha:            Timestamp.now(),
        fechaPublicacion: Timestamp.now(),
      });
      estadoTexto.style.color = "green";
      estadoTexto.textContent = "¡Publicado!";
    } else {
      estadoTexto.textContent = "Guardando...";
      await updateDoc(doc(db, "articulos", vidaEnEdicion.id), {
        titulo,
        contenido,
        ...(archivo  ? { imagenURL }  : quitarVidaPortada  ? { imagenURL: null }  : {}),
        ...(archivo2 ? { imagen2URL } : quitarVidaImagen2  ? { imagen2URL: null } : {}),
        ...(encuadreVida ? { encuadre: encuadreVida.obtener() } : {}),
      });
      estadoTexto.style.color = "green";
      estadoTexto.textContent = "Cambios guardados.";
    }

    setTimeout(() => {
      document.getElementById("panel-vida-form").style.display = "none";
      document.getElementById("panel-lista").style.display     = "block";
      vidaEnEdicion     = null;
      quitarVidaPortada = false;
      quitarVidaImagen2 = false;
      cargarVidaEstudiantil();
    }, 1200);

  } catch (error) {
    estadoTexto.style.color = "var(--rojo)";
    estadoTexto.textContent = "Error. Intenta de nuevo.";
    console.error(error);
  } finally {
    btnPublicar.disabled = false;
  }
});

document.getElementById("btn-eliminar-vida").addEventListener("click", async () => {
  if (!vidaEnEdicion) return;
  if (!confirm(`¿Eliminar "${vidaEnEdicion.datos.titulo}"? Esta acción no se puede deshacer.`)) return;

  const btn         = document.getElementById("btn-eliminar-vida");
  const estadoTexto = document.getElementById("vida-form-estado");

  btn.disabled              = true;
  estadoTexto.style.color   = "#555";
  estadoTexto.textContent   = "Eliminando...";

  try {
    await deleteDoc(doc(db, "articulos", vidaEnEdicion.id));
    estadoTexto.style.color = "green";
    estadoTexto.textContent = "Publicación eliminada.";
    setTimeout(() => {
      document.getElementById("panel-vida-form").style.display = "none";
      document.getElementById("panel-lista").style.display     = "block";
      vidaEnEdicion     = null;
      quitarVidaPortada = false;
      quitarVidaImagen2 = false;
      cargarVidaEstudiantil();
    }, 800);
  } catch (error) {
    estadoTexto.style.color = "var(--rojo)";
    estadoTexto.textContent = "Error al eliminar.";
    btn.disabled = false;
    console.error(error);
  }
});

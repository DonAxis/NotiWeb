// vencimientos.js — artículos rechazados: a los 30 días se archivan, a los 60 se eliminan.
// No hay servidor: lo aplica quien abra un panel (el escritor sus propios artículos; el editor —o el admin
// desde el panel del editor— todos). Las reglas de Firestore validan las fechas con la hora del servidor.
import { db }                          from "./firebase.js";
import { doc, updateDoc, deleteDoc }   from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore-lite.js";

export const DIAS_ARCHIVAR = 30;
export const DIAS_ELIMINAR = 60;
const DIA = 86400000;
// Si el reloj del equipo va adelantado, las reglas rechazarían el cambio: se espera 1 h de más
const MARGEN = 3600000;
// Los rechazos anteriores a esta función cuentan desde aquí: nadie pierde un artículo sin ver el aviso.
// Debe coincidir con rechazoVencido() en firestore.rules.
const INICIO_VENCIMIENTOS = Date.UTC(2026, 11, 6); // 6 dic 2026

// "archivado" también lo usa la vigía V003 (publicados de categorías obsoletas): esos NO vencen
export const esArchivadoPorRechazo = (datos) =>
  datos.estado === "archivado" && datos.archivadoPorRechazo === true;

function msDesdeRechazo(datos) {
  const t = datos.fechaRechazado?.toMillis?.();
  return Number.isFinite(t) ? Date.now() - Math.max(t, INICIO_VENCIMIENTOS) : null;
}

// Texto del contador; "" si no aplica
export function avisoVencimiento(datos) {
  const ms = msDesdeRechazo(datos);
  if (ms === null) return "";
  const faltan = (dias) => {
    const n = Math.max(1, Math.ceil(dias - ms / DIA));
    return `${n} día${n === 1 ? "" : "s"}`;
  };
  if (datos.estado === "rechazado")  return `Se archivará en ${faltan(DIAS_ARCHIVAR)} si no lo corriges`;
  if (esArchivadoPorRechazo(datos))  return `Se eliminará en ${faltan(DIAS_ELIMINAR)} si no lo corriges`;
  return "";
}

// Recibe [{ id, datos }]; devuelve cuántos cambió. Un fallo (p. ej. reloj desfasado) solo se registra.
export async function aplicarVencimientos(articulos) {
  let cambios = 0;
  for (const { id, datos } of articulos) {
    const ms = msDesdeRechazo(datos);
    if (ms === null) continue;
    const edad = ms - MARGEN;
    try {
      if ((datos.estado === "rechazado" || esArchivadoPorRechazo(datos)) && edad > DIAS_ELIMINAR * DIA) {
        await deleteDoc(doc(db, "articulos", id));
        cambios++;
      } else if (datos.estado === "rechazado" && edad > DIAS_ARCHIVAR * DIA) {
        await updateDoc(doc(db, "articulos", id), { estado: "archivado", archivadoPorRechazo: true });
        cambios++;
      }
    } catch (error) {
      console.warn("Vencimiento no aplicado:", id, error);
    }
  }
  return cambios;
}

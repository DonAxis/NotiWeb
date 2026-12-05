// firebase-storage.js — Storage, paneles escritor/editor (subir) y admin (medir y limpiar)
import { app }        from "./firebase.js";
import { getStorage } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-storage.js";

export const storage = getStorage(app);

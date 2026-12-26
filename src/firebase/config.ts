import { initializeApp } from "firebase/app";
import { getAuth, initializeAuth, inMemoryPersistence } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getStorage } from "firebase/storage";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
// Instancia aparte, solo para dar de alta arquitectos: crear una cuenta inicia sesión
// con ella, y así no pisa la del Director. En memoria: no queda guardada en el navegador.
export const authAlta = initializeAuth(initializeApp(firebaseConfig, "alta-arquitectos"), {
  persistence: inMemoryPersistence
});
export const db = getFirestore(app);
export const storage = getStorage(app);
export default app;

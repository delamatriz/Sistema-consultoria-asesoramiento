/// <reference types="vite/client" />

// Public Key de EmailJS: unico lugar de la app donde se lee.
// Si falta, vite.config.ts corta el build y el arranque.
export const EMAILJS_PUBLIC_KEY: string = import.meta.env.VITE_EMAILJS_PUBLIC_KEY.trim();

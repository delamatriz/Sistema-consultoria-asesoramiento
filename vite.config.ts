import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode, isPreview }) => {
    const env = loadEnv(mode, '.', '');
    // Sin esta clave la app compila igual pero no manda ningun mail: mejor cortar aca.
    if (!isPreview && !env.VITE_EMAILJS_PUBLIC_KEY?.trim()) {
      throw new Error('Falta VITE_EMAILJS_PUBLIC_KEY (Public Key de EmailJS). Cargala en .env.local o en las variables de entorno de Render.');
    }
    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
        // Esto es lo que agregamos para desbloquear Render:
        allowedHosts: ['sistema-consultoria-asesoramiento.onrender.com']
      },
      plugins: [react(), tailwindcss()],
      define: {
        'process.env.API_KEY': JSON.stringify(env.GEMINI_API_KEY),
        'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY)
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
export default defineConfig({plugins:[react()],clearScreen:false,server:{strictPort:true,port:5173},build:{rollupOptions:{input:{main:resolve(process.cwd(),'index.html'),analyzer:resolve(process.cwd(),'analyzer.html')}}}});

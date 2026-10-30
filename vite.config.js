import { defineConfig, loadEnv } from 'vite';
import {readFileSync} from 'node:fs';
export default defineConfig(({mode})=>{
  const env=loadEnv(mode,process.cwd(),'');
  const cloud=env.MK_PREVIEW_CLOUD==='true';
  const target=cloud?(env.PUBLIC_BASE_URL||'https://mk-net2.nittc.jp'):'http://127.0.0.1:3000';
  const headers=!cloud&&env.ORIGIN_SECRET?{'X-MK-Origin-Secret':env.ORIGIN_SECRET}:{};
  return {plugins:[{name:'document-header',transformIndexHtml(html){return html.replace('<!-- document-header -->',readFileSync(new URL('./web/document-header.html',import.meta.url),'utf8'));}}],root:'web',envDir:process.cwd(),build:{outDir:'../dist',emptyOutDir:false,minify:false,rollupOptions:{input:{monitor:'web/index.html',about:'web/about/index.html',api:'web/api-docs/index.html',participate:'web/participate/index.html',account:'web/account/index.html',newStation:'web/account/stations/new/index.html'}}},server:{proxy:{'/api/':{target,headers,changeOrigin:cloud},'/ws':{target:target.replace(/^http/,'ws'),ws:true,headers,changeOrigin:cloud}}}};
});

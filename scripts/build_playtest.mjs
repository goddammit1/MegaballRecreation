// Pass the esbuild executable as the second argument if it is not on PATH.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const out = resolve(process.argv[2] || 'dist');
mkdirSync(out, {recursive:true});
for (const [page, script, filename] of [['index','main','Arena'],['viewer','viewer','Arena-Viewer']]) {
  const js = execFileSync(process.argv[3] || 'esbuild',
    ['prototype/js/'+script+'.js','--bundle','--format=iife','--minify','--charset=utf8'],{encoding:'utf8'});
  let html = readFileSync('prototype/'+page+'.html','utf8')
    .replace(/<link rel="stylesheet".*?>/,()=>'<style>'+readFileSync('prototype/style.css','utf8')+'</style>')
    .replace(/<script type="module".*?<\/script>/,()=>'<script>'+js+'</script>');
  if (page==='index') html=html.replace(/<a [^>]*class="developer".*?<\/a>/g,'')
    .replace('<main',`<dialog id="welcome">
    <h2>Пробный матч</h2>
    <p>Сыграйте в своём темпе. Попробуйте оба формата, если есть время.</p>
    <p>Если захотите показать какой-то момент, нажмите <b>F</b>. Браузер скачает файл с последними 12 секундами игры. В нём только состояние матча и игровые команды. Отправки по сети нет.</p>
    <p>После игры расскажите своими словами, что запомнилось и как ощущалось управление. При желании приложите запись.</p>
    <form method="dialog"><button autofocus>Начать матч</button></form>
  </dialog>
  <main`);
  writeFileSync(resolve(out,filename+'.html'),html);
}

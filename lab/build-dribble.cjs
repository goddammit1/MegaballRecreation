const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname,file),'utf8');
const html = read('index.html').replace(/<script src="(physics|dribble).js"><\/script>/g,
  (_,name)=>'<script>\n'+read(name+'.js')+'\n</script>');
fs.writeFileSync(process.argv[2] || path.join(process.cwd(),'Dribble.html'),html);

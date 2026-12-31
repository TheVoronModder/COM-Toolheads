// Node.js 24+ | No dependencies.
// Usage: node generate-fusion-thumbnails.js <COM-Construct folder> <COM-Toolheads folder>
// Reads only Fusion archives in the CAD repository; writes native PNG previews and
// updates thumbnail_file in the website's weights.csv. It does not modify CAD files.
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const maxPreview=8*1024*1024;
function extractNativePreview(bytes){
  if(bytes.length<22)throw Error('Short archive');let end=-1;
  for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--){if(bytes.readUInt32LE(i)===0x06054b50&&i+22+bytes.readUInt16LE(i+20)===bytes.length){end=i;break}}
  if(end<0)throw Error('ZIP end record missing');if(bytes.readUInt16LE(end+4)||bytes.readUInt16LE(end+6))throw Error('Multidisk ZIP not supported');
  const count=bytes.readUInt16LE(end+10),size=bytes.readUInt32LE(end+12),start=bytes.readUInt32LE(end+16);if(count===65535||start+size>end)throw Error('Unsupported ZIP directory');
  let off=start,chosen=null;
  for(let i=0;i<count;i++){
    if(off+46>bytes.length||bytes.readUInt32LE(off)!==0x02014b50)throw Error('Invalid ZIP entry');
    const flags=bytes.readUInt16LE(off+8),method=bytes.readUInt16LE(off+10),compressed=bytes.readUInt32LE(off+20),length=bytes.readUInt32LE(off+24),nl=bytes.readUInt16LE(off+28),xl=bytes.readUInt16LE(off+30),cl=bytes.readUInt16LE(off+32),local=bytes.readUInt32LE(off+42);
    const next=off+46+nl+xl+cl;if(next>start+size)throw Error('Truncated ZIP entry');
    const name=bytes.subarray(off+46,off+46+nl).toString('utf8'),match=/(?:^|\/)Previews\/(small|big)\.png$/i.exec(name);
    if(match&&!(flags&1)&&length>8&&length<=maxPreview&&[0,8,20,93].includes(method)){const rank=match[1].toLowerCase()==='small'?2:1;if(!chosen||rank>chosen.rank)chosen={rank,method,compressed,length,local};}off=next;
  }
  if(!chosen||chosen.local+30>bytes.length||bytes.readUInt32LE(chosen.local)!==0x04034b50)throw Error('No embedded Fusion preview');
  const dataStart=chosen.local+30+bytes.readUInt16LE(chosen.local+26)+bytes.readUInt16LE(chosen.local+28);if(dataStart+chosen.compressed>bytes.length)throw Error('Truncated preview');
  const raw=bytes.subarray(dataStart,dataStart+chosen.compressed);let png;
  if(chosen.method===0)png=raw;else if(chosen.method===8)png=zlib.inflateRawSync(raw,{maxOutputLength:maxPreview});else{if(typeof zlib.zstdDecompressSync!=='function')throw Error('Zstandard archive requires Node.js 24+');png=zlib.zstdDecompressSync(raw,{maxOutputLength:maxPreview});}
  if(png.length!==chosen.length||!png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('Invalid native PNG');return png;
}
function parseCSV(raw){const text=raw.replace(/^\uFEFF/,'');const rows=[];let row=[],field='',quoted=false,closed=false;const pushField=()=>{row.push(field);field='';closed=false};const pushRow=()=>{pushField();if(row.some(v=>v.trim()!==''))rows.push(row);row=[]};for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'){if(text[i+1]==='"'){field+='"';i++}else{quoted=false;closed=true}}else field+=c;continue}if(c===','){pushField();continue}if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;pushRow();continue}if(c==='"'&&!field&&!closed){quoted=true;continue}if(closed){if(c===' '||c==='\t')continue;throw Error('Unexpected character after quote');}if(c==='"')throw Error('Invalid unquoted quote');field+=c;}if(quoted)throw Error('Unclosed CSV quote');if(row.length||field||closed)pushRow();return rows;}
function safeLocalPath(repo,value){const normalized=value.replace(/\\/g,'/');let relative=normalized;if(/^[a-z][a-z\d+.-]*:/i.test(normalized)){const u=new URL(normalized),prefix='/TheVoronModder/COM-Construct/main/';if(u.hostname!=='raw.githubusercontent.com'||!u.pathname.startsWith(prefix))throw Error('Model is not a COM-Construct path');relative=decodeURIComponent(u.pathname.slice(prefix.length));}if(!/\.f3[dz]$/i.test(relative))throw Error('Expected F3D or F3Z');const resolved=path.resolve(repo,relative);const inside=path.relative(repo,resolved);if(!inside||inside.startsWith('..'+path.sep)||inside==='..'||path.isAbsolute(inside))throw Error('Path outside repository');const real=fs.realpathSync(resolved),root=fs.realpathSync(repo);const rel=path.relative(root,real);if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('Resolved archive is outside repository');return real;}
function main(){const [repoArg,siteArg]=process.argv.slice(2);if(!repoArg||!siteArg){console.error('Usage: node generate-fusion-thumbnails.js <COM-Construct-folder> <COM-Toolheads-folder>');process.exitCode=1;return;}const repo=path.resolve(repoArg),site=path.resolve(siteArg),csvPath=path.join(site,'weights.csv'),rows=parseCSV(fs.readFileSync(csvPath,'utf8'));if(!rows.length)throw Error('Empty weights.csv');const headers=rows[0],names=headers.map(h=>h.trim().toLowerCase()),idCol=names.indexOf('id'),fusionCol=names.indexOf('fusion_file');if(idCol<0||fusionCol<0)throw Error('CSV must include id and fusion_file');let thumbCol=names.indexOf('thumbnail_file');if(thumbCol<0){thumbCol=headers.length;headers.push('thumbnail_file')};fs.mkdirSync(path.join(site,'thumbnails'),{recursive:true});let success=0,failed=0;
  for(const row of rows.slice(1)){const id=(row[idCol]||'').trim(),model=(row[fusionCol]||'').trim();if(!model)continue;try{if(!/^[a-z\d][a-z\d_-]*$/i.test(id))throw Error('Use a unique alphanumeric ID with hyphens/underscores');const local=safeLocalPath(repo,model);if(fs.statSync(local).size>512*1024*1024)throw Error('Archive too large for this utility');const png=extractNativePreview(fs.readFileSync(local)),relative='thumbnails/'+id+'.png';fs.writeFileSync(path.join(site,relative),png);row[thumbCol]=relative;success++;console.log('Extracted '+relative);}catch(e){failed++;console.log('Skipped '+id+': '+e.message);}}
  const quote=v=>{v=String(v??'');return /[",\r\n]/.test(v)?'"'+v.replaceAll('"','""')+'"':v};const csv='\uFEFF'+rows.map(row=>headers.map((_,i)=>quote(row[i])).join(',')).join('\r\n')+'\r\n';const temp=csvPath+'.tmp';fs.writeFileSync(temp,csv,'utf8');fs.renameSync(temp,csvPath);console.log('Native previews generated: '+success+'; skipped: '+failed);if(failed)process.exitCode=2;
}
if(require.main===module)main();
module.exports={extractNativePreview,parseCSV};

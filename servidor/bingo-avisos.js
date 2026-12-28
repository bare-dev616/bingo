/* Avisos do Número da sorte pelo Telegram, direto do servidor (Node 22, sem instalar pacotes).
   A chave do robô fica só neste servidor, em /etc/bingo-avisos.json. NUNCA coloque a chave neste arquivo.
     node bingo-avisos.js configurar   pergunta o código da sala e a chave do robô
     node bingo-avisos.js sala CODIGO  troca só o código da sala
     node bingo-avisos.js              fica ligado, vigiando os pedidos (é o que o serviço usa) */
'use strict';
const fs=require('fs'),{webcrypto}=require('crypto');
const CFG=process.env.AVISOS_CFG||'/etc/bingo-avisos.json',MQ=process.env.AVISOS_MQTT||'ws://127.0.0.1:9001/mqtt',TG=process.env.AVISOS_TG||'https://api.telegram.org';
const INTERVALO=Number(process.env.AVISOS_MS)||30000;
const tokOk=t=>/^\d{5,15}:[A-Za-z0-9_-]{30,60}$/.test(t||''),salaOk=s=>/^[A-Z0-9]{4,12}$/.test(s||'');
const limpaSala=s=>String(s||'').toUpperCase().replace(/[^A-Z0-9]/g,''),limpo=(s,n)=>String(s??'').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g,' ').trim().slice(0,n);
const idOk=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,40}$/.test(s);
const ler=()=>{try{return JSON.parse(fs.readFileSync(CFG,'utf8'))}catch(e){return{}}};
function gravar(c){const g=(()=>{try{return fs.statSync(CFG)}catch(e){return null}})();fs.writeFileSync(CFG+'.tmp',JSON.stringify(c),{mode:0o600});if(g){fs.chownSync(CFG+'.tmp',g.uid,g.gid);fs.chmodSync(CFG+'.tmp',g.mode&0o777)}fs.renameSync(CFG+'.tmp',CFG)}
async function tg(tok,met,q){const r=await fetch(`${TG}/bot${tok}/${met}`,{method:'POST',body:new URLSearchParams(q||{}),signal:AbortSignal.timeout(15000)});return r.json()}

/* ---------- configurar ---------- */
function pergunta(txt,oculto){return new Promise((ok,nao)=>{process.stdout.write(txt);const i=process.stdin;let s='';if(i.isTTY)i.setRawMode(true);i.resume();i.setEncoding('utf8');
 const fim=()=>{i.off('data',f);if(i.isTTY)i.setRawMode(false);i.pause();process.stdout.write('\n')};
 const f=d=>{for(const c of d){if(c==='\r'||c==='\n'){fim();return ok(s.trim())}if(c==='\u0003'){fim();return nao(new Error('cancelado'))}if(c==='\u007f'||c==='\b'){if(s){s=s.slice(0,-1);if(!oculto)process.stdout.write('\b \b')}}else if(c>=' '){s+=c;process.stdout.write(oculto?'*':c)}}};i.on('data',f)})}
async function configurar(){
 const sala=limpaSala(await pergunta('Código da sala: '));if(!salaOk(sala))throw new Error('Código de sala inválido.');
 const token=(await pergunta('Chave NOVA do robô (não aparece na tela): ',true)).replace(/\s/g,'');if(!tokOk(token))throw new Error('A chave não parece certa. Copie de novo do @BotFather.');
 const eu=await tg(token,'getMe');if(!eu.ok)throw new Error('O Telegram recusou a chave.');
 console.log(`Robô @${eu.result.username} encontrado. Abra ele no Telegram e mande um "oi".`);
 await pergunta('Depois de mandar, aperte Enter aqui: ');
 const up=await tg(token,'getUpdates');const ms=(up.result||[]).filter(u=>u.message&&u.message.chat&&u.message.chat.type==='private');
 if(!ms.length)throw new Error('Não achei a sua mensagem. Mande "oi" para o robô e rode de novo.');
 const ch=ms.at(-1).message.chat,nome=limpo(ch.first_name,40);
 const r=(await pergunta(`Os avisos vão para "${nome}". É você? (s/n): `)).toLowerCase();if(r!=='s'&&r!=='sim')throw new Error('Nada foi salvo.');
 gravar({sala,token,chat:String(ch.id)});
 const t=await tg(token,'sendMessage',{chat_id:ch.id,text:'✅ Avisos do Número da sorte ligados no servidor.'});
 console.log(t.ok?'Pronto! Confira a mensagem de teste no Telegram.':'Salvo, mas o teste falhou: '+limpo(t.description,120))}

/* ---------- vigiar os pedidos ---------- */
const ECP={name:'ECDSA',namedCurve:'P-256'},ECS={name:'ECDSA',hash:'SHA-256'};
async function confere(w,k){try{const key=await webcrypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:k.x,y:k.y},ECP,false,['verify']);
 return await webcrypto.subtle.verify(ECS,key,Buffer.from(w.s,'base64'),new TextEncoder().encode(w.p))}catch(e){return false}}
const abre=raw=>{try{const w=JSON.parse(raw),m=JSON.parse(w.p);return m&&typeof m==='object'?{w,m}:null}catch(e){return null}};
function vigiar(){
 const c=ler();if(!salaOk(c.sala)||!tokOk(c.token)||!/^-?\d+$/.test(c.chat||'')){console.error('Falta configurar: node bingo-avisos.js configurar');process.exit(1)}
 const base='sorte/'+c.sala.toLowerCase()+'/',jog=new Map(),tit=new Map(),vistos=new Set();
 let fila=[],timer=null,ultimo=0,enviando=false;
 const agenda=()=>{if(timer||enviando||!fila.length)return;timer=setTimeout(envia,Math.max(3000,ultimo+INTERVALO-Date.now()))};
 async function envia(){timer=null;enviando=true;const f=fila;fila=[];ultimo=Date.now();
  const txt='🍀 Número da sorte\n'+f.slice(0,10).join('\n')+(f.length>10?`\n… e mais ${f.length-10} pedido(s)`:'')+'\nAbra o sistema para autorizar.';
  try{const r=await tg(c.token,'sendMessage',{chat_id:c.chat,text:txt});if(!r.ok){console.error('Telegram recusou:',limpo(r.description,120));if(r.error_code===429||r.error_code>=500)fila=f.concat(fila).slice(0,500)}else console.log('Aviso enviado:',f.length,'pedido(s)')}
  catch(e){console.error('Sem conexão com o Telegram, tento de novo.');fila=f.concat(fila).slice(0,500)}
  enviando=false;agenda()}
 async function chegou(t,raw){if(!raw||raw.length>200000||!t.startsWith(base))return;const [tipo,id]=t.slice(base.length).split('/');const a=abre(raw);if(!a||!idOk(id))return;const{w,m}=a;
  if(tipo==='rf'){if(tit.size<500||tit.has(id))tit.set(id,limpo(m.t,60));return}
  if(tipo==='j'){if(m.cid!==id||!m.ppk||!await confere(w,m.ppk))return;const o=jog.get(id);if(o&&(o.k.x!==m.ppk.x||o.k.y!==m.ppk.y))return;if(!o&&jog.size>=5000)return;jog.set(id,{n:limpo(m.n,30)||'Jogador',k:{x:m.ppk.x,y:m.ppk.y}});return}
  if(tipo==='rq'){if(m.t!=='q'||m.k!=='o'||m.id!==id||vistos.has(id))return;
   for(let i=0;i<3&&!jog.has(m.cid);i++)await new Promise(r=>setTimeout(r,1000));
   const p=jog.get(m.cid);if(!p||!await confere(w,p.k)||vistos.has(id))return;vistos.add(id);if(vistos.size>5000)vistos.delete(vistos.values().next().value);
   const q=Math.min(2000,Math.max(1,parseInt(m.q)||1));if(fila.length<500)fila.push(`${p.n} quer ${q} número(s) em "${tit.get(m.rf)||'sorteio'}"`);agenda()}}
 const str=s=>{const b=Buffer.from(s);return Buffer.concat([Buffer.from([b.length>>8,b.length&255]),b])};
 const pkt=(h,b)=>{const o=[];let n=b.length;do{let d=n%128;n=Math.floor(n/128);if(n)d|=128;o.push(d)}while(n);return Buffer.concat([Buffer.from([h,...o]),b])};
 function liga(){let buf=Buffer.alloc(0),ping=null,vivo=Date.now(),fim=false;const ws=new WebSocket(MQ,'mqtt');ws.binaryType='arraybuffer';
  const cai=()=>{if(fim)return;fim=true;clearInterval(ping);try{ws.close()}catch(e){}console.error('Desconectado das mensagens, tentando de novo.');setTimeout(liga,5000)};
  ws.onopen=()=>{ws.send(pkt(0x10,Buffer.concat([str('MQTT'),Buffer.from([4,2,0,60]),str('avisos'+process.pid)])));ping=setInterval(()=>{if(Date.now()-vivo>90000)return cai();try{ws.send(Buffer.from([0xC0,0]))}catch(e){}},30000)};
  ws.onmessage=e=>{vivo=Date.now();buf=Buffer.concat([buf,Buffer.from(e.data)]);
   while(buf.length>=2){let i=1,len=0,mu=1,x;do{if(i>=buf.length)return;x=buf[i++];len+=(x&127)*mu;mu*=128}while(x&128&&i<6);if(buf.length<i+len)return;const h=buf[0],b=buf.subarray(i,i+len);buf=buf.subarray(i+len);
    if(h>>4===2){if(b[1]!==0)return cai();let id=1;for(const s of['j/#','rf/#','rq/#'])ws.send(pkt(0x82,Buffer.concat([Buffer.from([0,id++]),str(base+s),Buffer.from([0])])));console.log('Vigiando a sala',c.sala)}
    else if(h>>4===3){const n=b.readUInt16BE(0),o=2+n+((h>>1)&3?2:0);chegou(b.subarray(2,2+n).toString(),b.subarray(o).toString()).catch(()=>{})}}};
  ws.onclose=cai;ws.onerror=cai}
 liga()}

const [,,cmd,arg]=process.argv;
if(cmd==='configurar')configurar().catch(e=>{console.error('⚠️ '+(e.message==='cancelado'?'Cancelado.':/fetch|timeout|abort/i.test(e.message)?'Sem conexão com o Telegram.':e.message));process.exit(1)});
else if(cmd==='sala'){const c=ler(),s=limpaSala(arg);if(!salaOk(s)||!c.token){console.error(c.token?'Código inválido.':'Falta configurar primeiro.');process.exit(1)}gravar({...c,sala:s});console.log('Sala trocada para',s)}
else vigiar();

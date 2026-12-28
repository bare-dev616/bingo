/* Porteiro do servidor de mensagens (Node 22, sem instalar pacotes).
   Fica entre o Caddy (/mqtt) e o Mosquitto. Só deixa passar assuntos do bingo, do Número da sorte e das cartas,
   e só para quem informa o código da sala: ninguém consegue mais pedir "todas as salas".
     node barezone-porteiro.js                 fica ligado (é o que o serviço usa)
     node barezone-porteiro.js testar ENDERECO confere se passa o que deve e barra o que não deve */
'use strict';
const http=require('http'),crypto=require('crypto');
const PORTA=Number(process.env.PORTEIRO_PORTA)||9010,DESTINO=process.env.PORTEIRO_DESTINO||'ws://127.0.0.1:9001/mqtt';
const MAX_PACOTE=1024*1024,MAX_TOTAL=3000,MAX_IP=200,MAX_SUBS=300,MAX_RITMO=3000,MAX_FILA=8*1024*1024;

/* ---------- regras ---------- */
const SALA=/^(?:(?:bingo|sorte)\/[A-Za-z0-9]{1,40}|cartasbr\/v1\/[A-Za-z0-9]{1,40})\/(.+)$/,PARTE=/^[A-Za-z0-9_-]{1,80}$/;
function topicoOk(t){const m=SALA.exec(t);return !!m&&t.length<=200&&m[1].split('/').every(x=>PARTE.test(x))}
/* pedido de assinatura: assunto exato ou "sala/assunto/#"; nunca "+", nunca a sala inteira, nunca várias salas */
function filtroOk(f){return f.endsWith('/#')?topicoOk(f.slice(0,-2)):topicoOk(f)}

/* ---------- leitura dos pacotes MQTT ---------- */
class Leitor{constructor(max){this.b=Buffer.alloc(0);this.max=max}
 poe(d){this.b=this.b.length?Buffer.concat([this.b,d]):d;const out=[];
  while(this.b.length>=2){let i=1,len=0,mu=1,x;do{if(i>=this.b.length)return out;if(i>4)throw new Error('pacote inválido');x=this.b[i++];len+=(x&127)*mu;mu*=128}while(x&128);
   if(len>this.max)throw new Error('pacote grande demais');if(this.b.length<i+len)return out;out.push({h:this.b[0],corpo:this.b.subarray(i,i+len),cru:this.b.subarray(0,i+len)});this.b=this.b.subarray(i+len)}
  return out}}
function texto(b,p){if(p+2>b.length)throw new Error('pacote inválido');const n=b.readUInt16BE(p),f=p+2+n;if(f>b.length)throw new Error('pacote inválido');return[b.toString('utf8',p+2,f),f]}
/* devolve o motivo para barrar, ou '' se pode passar */
function confere(c,p){const t=p.h>>4,b=p.corpo;
 if(!c.entrou){if(t!==1)return'não se apresentou';let[nome,i]=texto(b,0);if(!(nome==='MQTT'&&b[i]===4)&&!(nome==='MQIsdp'&&b[i]===3))return'versão não aceita';
  const fl=b[i+1];let id;[id,i]=texto(b,i+4);if(!/^[A-Za-z0-9_-]{1,64}$/.test(id)||/^avisos/i.test(id))return'identificação não aceita';if(fl&0xC0)return'usuário ou senha não são usados';
  if(fl&4){const[w]=texto(b,i);if(!topicoOk(w))return'assunto proibido (saída)'}c.entrou=true;return''}
 if(t===3){return topicoOk(texto(b,0)[0])?'':'assunto proibido (envio)'}
 if(t===8){let i=2,n=0;if((p.h&15)!==2||b.length<5)return'pacote inválido';while(i<b.length){let f;[f,i]=texto(b,i);i++;n++;if(!filtroOk(f))return'assunto proibido (leitura)'}c.subs+=n;return c.subs>MAX_SUBS?'assinaturas demais':''}
 return[4,5,6,7,10,12,14].includes(t)?'':'pacote não aceito'}

/* ---------- WebSocket com o navegador ---------- */
function quadro(op,d){const n=d.length,h=n<126?Buffer.from([0x80|op,n]):n<65536?Buffer.from([0x80|op,126,n>>8,n&255]):Buffer.alloc(10);if(n>=65536){h[0]=0x80|op;h[1]=127;h.writeBigUInt64BE(BigInt(n),2)}return Buffer.concat([h,d])}
const conexoes=new Set(),porIp=new Map(),barrados=new Map();
function anota(m){barrados.set(m,(barrados.get(m)||0)+1)}
function ligar(){
 const srv=http.createServer((q,r)=>{if(q.url==='/saude'){r.end('ok '+conexoes.size);return}r.writeHead(426).end()});
 srv.on('upgrade',(q,s)=>{
  s.on('error',()=>{});
  const chave=q.headers['sec-websocket-key'],prot=String(q.headers['sec-websocket-protocol']||'').split(',').map(x=>x.trim()).find(x=>x==='mqtt'||x==='mqttv3.1');
  const ip=String(q.headers['x-forwarded-for']||'').split(',').pop().trim()||s.remoteAddress,nIp=porIp.get(ip)||0;
  if(!chave||!prot||String(q.headers.upgrade).toLowerCase()!=='websocket'||!/^\/mqtt(\/|\?|$)/.test(q.url)){s.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');return}
  if(conexoes.size>=MAX_TOTAL||nIp>=MAX_IP){anota('conexões demais');s.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');return}
  s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+crypto.createHash('sha1').update(chave+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')+'\r\nSec-WebSocket-Protocol: '+prot+'\r\n\r\n');
  s.setNoDelay(true);const c={entrou:false,subs:0};conexoes.add(c);porIp.set(ip,nIp+1);
  let fim=false,buf=Buffer.alloc(0),frag=null,espera=[],ritmo=0,vivo=Date.now();const leitor=new Leitor(MAX_PACOTE);
  const dest=new WebSocket(DESTINO,prot);dest.binaryType='arraybuffer';
  function fecha(motivo){if(fim)return;fim=true;clearInterval(rel);clearTimeout(prazo);conexoes.delete(c);const n=(porIp.get(ip)||1)-1;n>0?porIp.set(ip,n):porIp.delete(ip);if(motivo)anota(motivo);
   try{s.end(quadro(8,Buffer.from([0x03,motivo?0xF0:0xE8])))}catch(e){}setTimeout(()=>s.destroy(),1000).unref();try{dest.close()}catch(e){}}
  const prazo=setTimeout(()=>{if(!c.entrou)fecha('não se apresentou')},15000);
  const rel=setInterval(()=>{ritmo=0;if(Date.now()-vivo>150000)fecha()},10000);
  const passa=d=>{if(dest.readyState===1){if(dest.bufferedAmount>MAX_FILA)return fecha('fila cheia');dest.send(d)}else if(espera.length<2000)espera.push(Buffer.from(d));else fecha('fila cheia')};
  dest.onopen=()=>{for(const d of espera)dest.send(d);espera=[]};
  dest.onmessage=e=>{if(fim||typeof e.data==='string')return;if(s.writableLength>MAX_FILA)return fecha('leitor lento');s.write(quadro(2,Buffer.from(e.data)))};
  dest.onclose=()=>fecha();dest.onerror=()=>fecha();
  function dados(d){for(const p of leitor.poe(d)){if(++ritmo>MAX_RITMO)return fecha('mensagens demais');const m=confere(c,p);if(m)return fecha(m);passa(p.cru)}}
  s.on('data',d=>{if(fim)return;vivo=Date.now();buf=buf.length?Buffer.concat([buf,d]):d;
   try{while(!fim&&buf.length>=2){const op=buf[0]&15,ult=buf[0]&128;let n=buf[1]&127,i=2;if(buf[0]&0x70||!(buf[1]&128))throw new Error('quadro inválido');
     if(n===126){if(buf.length<4)return;n=buf.readUInt16BE(2);i=4}else if(n===127){if(buf.length<10)return;const g=buf.readBigUInt64BE(2);if(g>BigInt(MAX_PACOTE*2))throw new Error('pacote grande demais');n=Number(g);i=10}
     if(n>MAX_PACOTE*2)throw new Error('pacote grande demais');if(buf.length<i+4+n)return;const m=buf.subarray(i,i+4),x=Buffer.from(buf.subarray(i+4,i+4+n));for(let k=0;k<n;k++)x[k]^=m[k&3];buf=buf.subarray(i+4+n);
     if(op===8)return fecha();if(op===9){s.write(quadro(10,x.subarray(0,125)));continue}if(op===10)continue;
     if(op===2){if(frag)throw new Error('quadro inválido');if(ult)dados(x);else{frag=true;dados(x)}}else if(op===0){if(!frag)throw new Error('quadro inválido');dados(x);if(ult)frag=null}else throw new Error('quadro inválido')}}
   catch(e){fecha(/^(pacote|quadro)/.test(e.message)?e.message:'pacote inválido')}});
  s.on('close',()=>fecha());s.on('end',()=>fecha());
 });
 setInterval(()=>{if(!barrados.size)return;console.log('Barrados na última hora:',[...barrados].map(([m,n])=>m+': '+n).join(', '));barrados.clear()},Number(process.env.PORTEIRO_RELATO)||3600000);
 srv.listen(PORTA,'127.0.0.1',()=>console.log('Porteiro ligado na porta '+PORTA))}

/* ---------- teste ---------- */
const str=s=>{const b=Buffer.from(s);return Buffer.concat([Buffer.from([b.length>>8,b.length&255]),b])};
const pkt=(h,b)=>{const o=[];let n=b.length;do{let d=n%128;n=Math.floor(n/128);if(n)d|=128;o.push(d)}while(n);return Buffer.concat([Buffer.from([h,...o]),b])};
function cliente(url,aoLigar){return new Promise(ok=>{const ws=new WebSocket(url,'mqtt'),L=new Leitor(1e7),r={ligou:false,msgs:[],caiu:false};ws.binaryType='arraybuffer';
 const fim=()=>{clearTimeout(t);try{ws.close()}catch(e){}ok(r)},t=setTimeout(fim,5000);
 ws.onopen=()=>ws.send(pkt(0x10,Buffer.concat([str('MQTT'),Buffer.from([4,2,0,60]),str('teste'+crypto.randomBytes(5).toString('hex'))])));
 ws.onmessage=e=>{for(const p of L.poe(Buffer.from(e.data))){const k=p.h>>4;if(k===2&&p.corpo[1]===0){r.ligou=true;aoLigar(ws,r)}if(k===9)r.sub=p.corpo[2];if(k===3){r.msgs.push(texto(p.corpo,0)[0]);if(r.sai)fim()}}};
 ws.onclose=ws.onerror=()=>{r.caiu=true;fim()}})}
async function testar(url){let bom=true;const diz=(n,v)=>{console.log((v?'✅ ':'❌ ')+n);if(!v)bom=false};
 const sala='teste'+crypto.randomBytes(5).toString('hex');
 for(const base of['bingo/'+sala,'sorte/'+sala,'cartasbr/v1/'+sala.toUpperCase()]){const r=await cliente(url,(ws,r)=>{r.sai=true;ws.send(pkt(0x82,Buffer.concat([Buffer.from([0,1]),str(base+'/rf/#'),Buffer.from([0])])));setTimeout(()=>{try{ws.send(pkt(0x30,Buffer.concat([str(base+'/rf/a1'),Buffer.from('oi')])))}catch(e){}},300)});diz('Passa: '+base.split('/')[0],r.msgs.includes(base+'/rf/a1'))}
 for(const f of['#','sorte/#','sorte/+/s','bingo/'+sala+'/#','$SYS/#']){const r=await cliente(url,(ws)=>ws.send(pkt(0x82,Buffer.concat([Buffer.from([0,1]),str(f),Buffer.from([0])]))));diz('Barra a leitura de '+f.replace(sala,'SALA'),r.ligou&&r.caiu&&!r.msgs.length&&r.sub===undefined)}
 return bom}

if(process.argv[2]==='testar')testar(process.argv[3]||`ws://127.0.0.1:${PORTA}/mqtt`).then(b=>process.exit(b?0:1));
else if(require.main===module)ligar();
module.exports={topicoOk,filtroOk};

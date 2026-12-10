import {createServer} from 'node:http';
import {readFileSync,mkdirSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {scryptSync,timingSafeEqual} from 'node:crypto';

const here=dirname(fileURLToPath(import.meta.url));
const page=readFileSync(resolve(here,'index.html'));
const dataPath=resolve(process.env.SCOUT_DATA_FILE||resolve(here,'data','pipeline.json'));
const port=Number(process.env.SCOUT_PORT||8700);
const statuses=new Set(['new','review','call','no-reply','pass']);
const proofs=new Set(['pending','verified']);
const idPattern=/^[a-zA-Z0-9_-]{1,80}$/;
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
const activityKinds=new Set(['outreach','followup','reply','call','advanced','note']);
const additionalFields={followUp:10,website:800,round:80,region:100,revenue:120,fit:4,reason:500,batch:100};
const auth=readAuth(process.env.SCOUT_AUTH_FILE);
mkdirSync(dirname(dataPath),{recursive:true});
let records=existsSync(dataPath)?JSON.parse(readFileSync(dataPath,'utf8')):[];
if(!Array.isArray(records)) throw Error('Файл данных должен содержать массив карточек.');

const send=(res,code,value)=>{
  res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(value));
};

const field=(v,max,empty=false)=>{
  if(typeof v!=='string'||v.trim().length>max||(!empty&&!v.trim())) throw Error('Проверьте заполнение полей.');
  return v.trim();
};

function readAuth(path) {
  if(!path) return null;
  const {username,salt,hash}=JSON.parse(readFileSync(path,'utf8'));
  if(typeof username!=='string'||!username.trim()||username.includes(':')||!/^[a-f0-9]{32}$/i.test(salt??'')||!/^[a-f0-9]{64}$/i.test(hash??'')) {
    throw Error('Некорректный файл входа в рабочую базу.');
  }
  return {username,salt:Buffer.from(salt,'hex'),hash:Buffer.from(hash,'hex'),verified:''};
}

function authenticated(request) {
  if(!auth) return true;
  const credentials=request.headers.authorization??'';
  if(!/^Basic [A-Za-z0-9+/=]{1,2048}$/.test(credentials)) return false;
  if(auth.verified===credentials) return true;
  const decoded=Buffer.from(credentials.slice(6),'base64').toString('utf8');
  const colon=decoded.indexOf(':');
  if(colon<1||decoded.slice(0,colon)!==auth.username) return false;
  const key=scryptSync(decoded.slice(colon+1),auth.salt,auth.hash.length);
  const verified=timingSafeEqual(key,auth.hash);
  if(verified) auth.verified=credentials;
  return verified;
}

function validDate(value) {
  return datePattern.test(value)&&!Number.isNaN(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
}

function urlField(value) {
  const location=field(value,800,true);
  const url=location?new URL(location):null;
  if(url&&(!['https:','http:'].includes(url.protocol)||url.username||url.password)) throw Error('Проверьте ссылки.');
  return url?.href??'';
}

function cleanSource(source) {
  const title=field(source?.title,300);
  const claim=field(source?.claim,300);
  const date=field(source?.date,10);
  const location=field(source?.url,800,true);
  const url=location?new URL(location):null;
  if(!datePattern.test(date)||!proofs.has(source?.proof)||
     (url&&(!['https:','http:'].includes(url.protocol)||url.username||url.password))) {
    throw Error('Проверьте ссылку, дату и статус источника.');
  }
  return {title,claim,date,url:url?.href??'',proof:source.proof};
}

function cleanRecord(input,id) {
  if(!input||input.id!==id||!statuses.has(input.status)||!Number.isSafeInteger(input.rev)||input.rev<0||
     !Array.isArray(input.sources)||input.sources.length>10) throw Error('Проверьте поля карточки.');
  const details={};
  for(const [key,max] of Object.entries(additionalFields)) {
    if(input[key]!==undefined) details[key]=field(input[key],max,true);
  }
  if(details.website) details.website=urlField(details.website);
  if((details.followUp&&!validDate(details.followUp))||(details.fit&&!['fit','pass'].includes(details.fit))) throw Error('Проверьте дату или соответствие мандату.');
  if(input.activity!==undefined) {
    if(!Array.isArray(input.activity)||input.activity.length>50) throw Error('Можно сохранить до 50 событий на карточку.');
    details.activity=input.activity.map(cleanActivity);
  }
  return {id,rev:input.rev,status:input.status,name:field(input.name,100),sector:field(input.sector,80),
    mandate:field(input.mandate,100),description:field(input.description,1200),next:field(input.next,300,true),
    sources:input.sources.map(cleanSource),...details};
}

function cleanActivity(event) {
  const date=field(event?.date,10),kind=event?.kind;
  const note=field(event?.note,800,true),url=urlField(event?.url);
  if(!validDate(date)||!activityKinds.has(kind)||(kind==='note'&&!note&&!url)) throw Error('Проверьте дату и поля события.');
  return {date,kind,note,url,fund:field(event.fund,100,true),batch:field(event.batch,100,true)};
}

async function parseBody(request,maxBytes=48000) {
  if(!/^application\/json(?:;|$)/i.test(request.headers['content-type']||'')) throw Error('Ожидается JSON.');
  const chunks=[];
  let bytes=0;
  for await(const chunk of request){
    bytes+=chunk.length;
    if(bytes>maxBytes) throw Error('Слишком большой запрос.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function persistRecords(updated) {
  const temp=dataPath+'.tmp';
  writeFileSync(temp,JSON.stringify(updated,null,2),{mode:0o600});
  renameSync(temp,dataPath);
  records=updated;
}

const key=value=>value.normalize('NFKC').trim().toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/\s+/g,' ');

function recordKeys(record) {
  if(!record) return [];
  const keys=['name:'+key(record.name)];
  if(record.website) keys.push('site:'+new URL(record.website).hostname.replace(/^www\./,''));
  return keys;
}

async function batchRecords(request,response) {
  let changes;
  try {
    const input=await parseBody(request,8000000);
    if(!Array.isArray(input?.records)||input.records.length<1||input.records.length>1000) throw Error('Можно изменить от 1 до 1 000 карточек за раз.');
    changes=input.records.map(row=>{
      if(typeof row?.id!=='string'||!idPattern.test(row.id)) throw Error('Неверный идентификатор карточки.');
      return cleanRecord(row,row.id);
    });
    if(new Set(changes.map(row=>row.id)).size!==changes.length) throw Error('В запросе повторяются карточки.');
  } catch(error) {send(response,400,{error:error.message});return;}
  const existing=new Map(records.map(row=>[row.id,row]));
  const lookup=new Map();
  for(const row of records) for(const identity of recordKeys(row)) {
    if(!lookup.has(identity)) lookup.set(identity,new Set());
    lookup.get(identity).add(row.id);
  }
  const saved=[];
  for(const change of changes) {
    const old=existing.get(change.id);
    if((old?.rev??0)!==change.rev){send(response,409,{error:'Карточка изменилась. Обновите данные и повторите действие.'});return;}
    const row={...old,...change,rev:change.rev+1},oldKeys=recordKeys(old),newKeys=recordKeys(row);
    if(newKeys.some(identity=>!oldKeys.includes(identity)&&lookup.get(identity)?.size)) {
      send(response,409,{error:'Карточка с тем же названием или сайтом уже существует.'});return;
    }
    for(const identity of oldKeys) lookup.get(identity)?.delete(row.id);
    for(const identity of newKeys) {
      if(!lookup.has(identity)) lookup.set(identity,new Set());
      lookup.get(identity).add(row.id);
    }
    existing.set(row.id,row);saved.push(row);
  }
  try {persistRecords([...existing.values()]);send(response,200,{records:saved});}
  catch(error) {
    console.error('Failed to save scout records:',error.code);
    send(response,500,{error:'Данные не записались. Повторите попытку.'});
  }
}

async function importRecords(request,response) {
  let incoming;
  try {
    const input=await parseBody(request,4000000);
    if(!Array.isArray(input?.records)||input.records.length<1||input.records.length>1000) {
      throw Error('Можно импортировать от 1 до 1 000 стартапов.');
    }
    incoming=input.records.map(row=>{
      if(typeof row?.id!=='string'||!idPattern.test(row.id)||row.rev!==0) throw Error('Неверная карточка для импорта.');
      return cleanRecord(row,row.id);
    });
  }catch(error){send(response,400,{error:error.message});return;}

  const names=new Set(records.map(row=>key(row.name)));
  const ids=new Set(records.map(row=>row.id));
  const added=[];
  for(const row of incoming) {
    const name=key(row.name);
    if(names.has(name)||ids.has(row.id)) continue;
    names.add(name);ids.add(row.id);added.push({...row,rev:1});
  }
  try {
    if(added.length) persistRecords([...records,...added]);
    send(response,200,{added:added.length,skipped:incoming.length-added.length});
  }catch(error){
    console.error('Failed to import scout records:',error.code);
    send(response,500,{error:'Данные не записались. Повторите попытку.'});
  }
}

export async function handleRequest(request,response) {
  if(!authenticated(request)) {
    response.setHeader('WWW-Authenticate','Basic realm="Forza Pipeline", charset="UTF-8"');
    send(response,401,{error:'Войдите в рабочую базу.'});return;
  }
  if(request.method!=='GET'&&request.headers.origin&&request.headers['sec-fetch-site']==='cross-site') {
    send(response,403,{error:'Изменение из другого сайта отклонено.'});return;
  }
  const path=new URL(request.url,'http://localhost').pathname;
  if(request.method==='GET'&&(path==='/'||path==='/index.html')){
    const query=new URL(request.url,'http://localhost').searchParams;
    if(!query.has('shared')&&path==='/'){
      response.writeHead(302,{Location:'/?shared=1'});response.end();return;
    }
    response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    response.end(page);return;
  }
  if(request.method==='GET'&&path==='/api/records'){send(response,200,records);return;}
  if(request.method==='POST'&&path==='/api/records/batch'){await batchRecords(request,response);return;}
  if(request.method==='POST'&&path==='/api/records/import'){await importRecords(request,response);return;}
  const route=/^\/api\/records\/([a-zA-Z0-9_-]{1,80})$/.exec(path);
  if(request.method!=='PUT'||!route){send(response,404,{error:'Маршрут не найден.'});return;}
  const id=route[1];
  let record;
  try {
    if(!idPattern.test(id)) throw Error('Неверный идентификатор.');
    record=cleanRecord(await parseBody(request),id);
  }catch(error){send(response,400,{error:error.message});return;}
  // No asynchronous operation may intervene between this version check and the write.
  const old=records.find(row=>row.id===id);
  if((old?.rev??0)!==record.rev){
    send(response,409,{error:'Другой пользователь изменил карточку. Откройте её заново.'});return;
  }
  const saved={...old,...record,rev:record.rev+1};
  const updated=[...records.filter(row=>row.id!==id),saved];
  try {
    persistRecords(updated);
  }catch(error){
    console.error('Failed to persist scout records:',error.code);
    send(response,500,{error:'Данные не записались. Повторите попытку.'});return;
  }
  send(response,200,saved);
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  createServer(handleRequest).listen(port,'127.0.0.1',()=>console.log('Scout pipeline: http://127.0.0.1:'+port));
}

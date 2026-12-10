import {createServer} from 'node:http';
import {readFileSync,mkdirSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url));
const page=readFileSync(resolve(here,'index.html'));
const dataPath=resolve(process.env.SCOUT_DATA_FILE||resolve(here,'data','pipeline.json'));
const port=Number(process.env.SCOUT_PORT||8700);
const statuses=new Set(['new','review','call','no-reply','pass']);
const proofs=new Set(['pending','verified']);
const idPattern=/^[a-zA-Z0-9_-]{1,80}$/;
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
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
  return {id,rev:input.rev,status:input.status,name:field(input.name,100),sector:field(input.sector,80),
    mandate:field(input.mandate,100),description:field(input.description,1200),next:field(input.next,300,true),
    sources:input.sources.map(cleanSource)};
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

  const key=value=>value.normalize('NFKC').trim().toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/\s+/g,' ');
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
  const saved={...record,rev:record.rev+1};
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

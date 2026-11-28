import {access,forbidden} from '../../../lib/access.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
import {createPaperBook,reconcilePaperBook,setPaperHalt} from '../../../lib/paper-store.mjs';
import {proposeOrder,decideOrder} from '../../../lib/paper-orders.mjs';
import {markPaperBook} from '../../../lib/paper-valuation.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
export async function GET(req){
 const subject=await access(req,'research.read');if(!subject||subject.local)return forbidden();
 try{
 const db=runtimeDb(),id=new URL(req.url).searchParams.get('id');
 if(!id){const books=(await db.query('SELECT id,name,halted,created_at FROM lab_paper_books WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 50',[subject.tenantId])).rows;return reply({books,externalExecution:false})}
 if(!uuid(id))return reply({error:'Invalid portfolio'},400);
 const detail=await db.transaction(async tx=>{
 const book=(await tx.query('SELECT id,name,halted,created_at FROM lab_paper_books WHERE tenant_id=$1 AND id=$2 FOR SHARE',[subject.tenantId,id])).rows[0];
 if(!book)return null;
 const positions=(await tx.query('SELECT symbol,shares::text,cost_minor::text FROM lab_paper_positions WHERE book_id=$1 ORDER BY symbol',[id])).rows;
 const orders=(await tx.query('SELECT id,payload,state,created_at FROM lab_paper_orders WHERE book_id=$1 ORDER BY created_at DESC LIMIT 50',[id])).rows;
 const fills=(await tx.query('SELECT id,payload,result,created_at FROM lab_paper_fills WHERE book_id=$1 ORDER BY created_at DESC LIMIT 50',[id])).rows;
 const marks=(await tx.query('SELECT peak_equity,day_opening_equity,session_date::text,marked_at FROM lab_paper_risk_marks WHERE book_id=$1',[id])).rows[0]??null;
 const cash=(await tx.query("SELECT COALESCE(sum(signed_units),0)::text AS minor FROM accelerate_ledger_lines WHERE book=$1 AND account_id='cash'",[id])).rows[0].minor;
 return {book,positions,orders,fills,marks,cashMinor:cash,externalExecution:false};
 });
 return detail?reply(detail):reply({error:'Not found'},404);
 }catch{return reply({error:'Portfolio storage unavailable'},503)}
}
export async function POST(req){
 try{
 const raw=await req.text();if(raw.length>8000)return reply({error:'Payload too large'},413);
 const input=JSON.parse(raw);
 if(!input||typeof input!=='object'||Array.isArray(input))return reply({error:'Invalid request'},400);
 const permission=({create:'risk.manage',halt:'risk.manage',reconcile:'risk.manage',mark:'risk.manage',propose:'paper.execute',decide:'risk.manage'})[input.action];
 if(!permission)return reply({error:'Unsupported action'},400);
 const subject=await access(req,permission);if(!subject||subject.local)return forbidden();
 const db=runtimeDb();
 if(input.action==='create')return reply(await createPaperBook(db,{tenantId:subject.tenantId,name:input.name,capital:input.capital}),201);
 if(!uuid(input.bookId))return reply({error:'Invalid portfolio'},400);
 const scope={tenantId:subject.tenantId,bookId:input.bookId,actorId:subject.id};
 if(input.action==='halt')return reply(await setPaperHalt(db,{...scope,halted:input.halted,reason:input.reason}));
 if(input.action==='reconcile')return reply(await reconcilePaperBook(db,scope));
 if(input.action==='mark')return reply(await markPaperBook(db,scope));
 if(input.action==='propose')return reply(await proposeOrder(db,{...scope,order:input.order}),201);
 if(input.action==='decide')return reply(await decideOrder(db,{...scope,id:input.id,decision:input.decision,reason:input.reason}));
 return reply({error:'Unsupported action'},400);
 }catch{return reply({error:'Portfolio action denied or unavailable'},400)}
}

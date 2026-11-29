import {paperSignalOrderId,readPaperSignal} from '../../../lib/paper-signal-proposals.mjs';
import {closeValuationCronEnabled,setCloseValuationSchedule} from '../../../lib/paper-close-valuations.mjs';
import {access,forbidden} from '../../../lib/access.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
import {createPaperBook,reconcilePaperBook,reversePaperFill,setPaperHalt} from '../../../lib/paper-store.mjs';
import {proposeFromPaperSignal,proposeOrder,decideOrder,simulateApprovedOrder} from '../../../lib/paper-orders.mjs';
import {markPaperBook,loadPaperQuotes} from '../../../lib/paper-valuation.mjs';
import {audited} from '../../../lib/operations.mjs';
import {portfolioValuations,quoteSnapshotStatus} from '../../../lib/paper-insights.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
async function quotesForBook(db,{tenantId,bookId},symbol){
 const positions=(await db.query('SELECT p.symbol FROM lab_paper_positions p JOIN lab_paper_books b ON b.id=p.book_id WHERE b.tenant_id=$1 AND b.id=$2 AND p.shares>0',[tenantId,bookId])).rows;
 return loadPaperQuotes(db,[symbol,...positions.map(p=>p.symbol)],AbortSignal.timeout(15000));
}
export async function GET(req){
 const subject=await access(req,'research.read');if(!subject||subject.local)return forbidden();
 try{
 const db=runtimeDb(),id=new URL(req.url).searchParams.get('id');
 const canManage=!!(await access(req,'risk.manage')),canPropose=!!(await access(req,'paper.execute'));
 const capabilities={canManage,canPropose};
 if(!id){const books=(await db.query('SELECT id,name,halted,created_at FROM lab_paper_books WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 50',[subject.tenantId])).rows;return reply({books,capabilities,externalExecution:false})}
 if(!uuid(id))return reply({error:'Invalid portfolio'},400);
 const detail=await db.transaction(async tx=>{
 const book=(await tx.query('SELECT id,name,halted,created_at,close_valuation_since,close_valuation_attempted_at,close_valuation_status FROM lab_paper_books WHERE tenant_id=$1 AND id=$2 FOR SHARE',[subject.tenantId,id])).rows[0];
 if(!book)return null;
 const positions=(await tx.query('SELECT symbol,shares::text,cost_minor::text FROM lab_paper_positions WHERE book_id=$1 ORDER BY symbol',[id])).rows;
 const orders=(await tx.query(`
  SELECT o.id,o.payload,CASE WHEN r.id IS NULL THEN o.state ELSE 'reversed' END AS state,o.created_at
  FROM lab_paper_orders o LEFT JOIN accelerate_ledger_journals r
   ON r.book=o.book_id AND r.reversal_of='fill:order:'||o.id
  WHERE o.book_id=$1 ORDER BY o.created_at DESC,o.id LIMIT 50
 `,[id])).rows;
 const fills=(await tx.query(`
  SELECT f.id,f.payload,f.result,f.created_at,r.id AS reversal_id,r.effective_at AS reversed_at,
   coalesce(j.id=(SELECT latest.id FROM accelerate_ledger_journals latest
    WHERE latest.book=$1 AND latest.id LIKE 'fill:%' AND NOT EXISTS (
     SELECT 1 FROM accelerate_ledger_journals rev WHERE rev.book=latest.book AND rev.reversal_of=latest.id
    ) ORDER BY latest.sequence DESC LIMIT 1),false) AS can_reverse
  FROM lab_paper_fills f JOIN accelerate_ledger_journals j ON j.book=f.book_id AND j.id='fill:'||f.id
  LEFT JOIN accelerate_ledger_journals r ON r.book=j.book AND r.reversal_of=j.id
  WHERE f.book_id=$1 ORDER BY j.sequence DESC LIMIT 50
 `,[id])).rows;
 const marks=(await tx.query('SELECT peak_equity,day_opening_equity,session_date::text,marked_at FROM lab_paper_risk_marks WHERE book_id=$1',[id])).rows[0]??null;
 const cash=(await tx.query("SELECT COALESCE(sum(signed_units),0)::text AS minor FROM accelerate_ledger_lines WHERE book=$1 AND account_id='cash'",[id])).rows[0].minor;
 const events=(await tx.query('SELECT order_id,action,reason,occurred_at FROM lab_paper_order_events WHERE book_id=$1 ORDER BY occurred_at DESC LIMIT 50',[id])).rows;
 const halts=(await tx.query('SELECT actor_id,halted,reason,occurred_at FROM lab_paper_halt_events WHERE book_id=$1 ORDER BY occurred_at DESC,id LIMIT 50',[id])).rows;
 const valuations=await portfolioValuations(tx,{tenantId:subject.tenantId,bookId:id});
 const valuationStatus=quoteSnapshotStatus(valuations.at(-1),cash,positions);
 return {book,positions,orders,fills,marks,events,halts,valuations,valuationStatus,closeValuationAutomatic:closeValuationCronEnabled()&&process.env.LAB_RESEARCH_CRON_ENABLED==='1',capabilities,cashMinor:cash,externalExecution:false};
 });
 return detail?reply(detail):reply({error:'Not found'},404);
 }catch{return reply({error:'Portfolio storage unavailable'},503)}
}
export async function POST(req){
 try{
 const raw=await req.text();if(raw.length>8000)return reply({error:'Payload too large'},413);
 const input=JSON.parse(raw);
 if(!input||typeof input!=='object'||Array.isArray(input))return reply({error:'Invalid request'},400);
 const permission=({create:'risk.manage',halt:'risk.manage',reconcile:'risk.manage',mark:'risk.manage',scheduleClose:'risk.manage',reverse:'risk.manage',propose:'paper.execute',proposeSignal:'paper.execute',decide:'risk.manage',simulate:'paper.execute'})[input.action];
 if(!permission)return reply({error:'Unsupported action'},400);
 const subject=await access(req,permission);if(!subject||subject.local)return forbidden();
 const db=runtimeDb();
 if(input.action==='create')return reply(await createPaperBook(db,{tenantId:subject.tenantId,name:input.name,capital:input.capital}),201);
 if(!uuid(input.bookId))return reply({error:'Invalid portfolio'},400);
 const scope={tenantId:subject.tenantId,bookId:input.bookId,actorId:subject.id};
 if(input.action==='halt')return reply(await setPaperHalt(db,{...scope,halted:input.halted,reason:input.reason}));
 if(input.action==='reconcile')return reply(await reconcilePaperBook(db,scope));
 if(input.action==='reverse')return reply(await reversePaperFill(db,{...scope,fillId:input.fillId,reason:input.reason}));
 if(input.action==='scheduleClose')return audited('paper.valuation.schedule',subject,async()=>
  reply(await setCloseValuationSchedule(db,scope,input.enabled)),{db});
 if(input.action==='mark'){
  const outcome=await markPaperBook(db,scope);
  return reply(outcome,outcome.marked?200:409);
 }
 if(input.action==='proposeSignal')return audited('paper.propose',subject,async()=>{
  const signal=await readPaperSignal(db,scope.tenantId,input.evidenceId);
  if(!signal)return reply({error:'SIGNAL_NOT_FOUND'},404);
  const orderId=await paperSignalOrderId(scope.bookId,signal);
  const book=(await db.query(`
   SELECT b.halted, o.id AS existing_order, a.book_id IS NOT NULL AS mapped
   FROM lab_paper_books b LEFT JOIN lab_paper_orders o ON o.book_id=b.id AND o.id=$3
   LEFT JOIN lab_paper_broker_accounts a ON a.book_id=b.id
   WHERE b.tenant_id=$1 AND b.id=$2
  `,[scope.tenantId,scope.bookId,orderId])).rows[0];
  if(!book)return reply({error:'Not found'},404);
  if(book.mapped)return reply({error:'SIGNAL_INTERNAL_ONLY'},409);
  const quotes=book.halted||book.existing_order?{}:await quotesForBook(db,scope,signal.symbol);
  const outcome=await proposeFromPaperSignal(db,scope,{evidenceId:input.evidenceId,shares:input.shares,limitPrice:input.limitPrice,quotes});
  return reply(outcome.allowed===false?{...outcome,error:outcome.reason}:outcome,outcome.allowed===false?409:201);
 },{db});
 if(input.action==='propose')return audited('paper.propose',subject,async()=>{
  const book=(await db.query(`
   SELECT b.halted,o.id AS existing_order FROM lab_paper_books b
   LEFT JOIN lab_paper_orders o ON o.book_id=b.id AND o.id=$3
   WHERE b.tenant_id=$1 AND b.id=$2
  `,[scope.tenantId,scope.bookId,input.order?.id])).rows[0];
  if(!book)return reply({error:'Not found'},404);
  const quotes=book.halted||book.existing_order?{}:await quotesForBook(db,scope,input.order?.symbol);
  const outcome=await proposeOrder(db,{...scope,order:input.order,quotes});
  return reply(outcome.allowed===false?{...outcome,error:outcome.reason}:outcome,outcome.allowed===false?409:201);
 },{db});
 if(input.action==='decide')return reply(await decideOrder(db,{...scope,id:input.id,decision:input.decision,reason:input.reason}));
 if(input.action==='simulate'){
 const order=(await db.query('SELECT o.payload,o.state,b.halted FROM lab_paper_orders o JOIN lab_paper_books b ON b.id=o.book_id WHERE b.tenant_id=$1 AND b.id=$2 AND o.id=$3',[subject.tenantId,input.bookId,input.id])).rows[0];
 if(!order)return reply({error:'Not found'},404);
 if(order.state==='simulated')return reply(await simulateApprovedOrder(db,{...scope,id:input.id,quotes:{}}));
 if(order.state!=='approved')return reply({error:'Approval required'},409);
 const quotes=order.halted?{}:await quotesForBook(db,scope,order.payload.symbol);
 const outcome=await simulateApprovedOrder(db,{...scope,id:input.id,quotes});
 return reply(outcome,outcome.allowed===false?409:200);
 }
 return reply({error:'Unsupported action'},400);
 }catch{return reply({error:'Portfolio action denied or unavailable'},400)}
}

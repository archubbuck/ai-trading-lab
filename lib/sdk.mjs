import {amount,add,subtract,multiply} from '@accelerate/core/decimal';
import {systemClock} from '@accelerate/core/time';
import {createAuthorization,definePermissions,MemoryAuthorizationStore} from '@accelerate/identity/authorization';
import {createLogger} from '@accelerate/observability/logging';
import {seededRandom} from '@accelerate/testing/fixtures';
export const money={of:n=>amount(n.toFixed(8),'USD',2,'halfEven'),number:a=>Number(a.value),add,sub:subtract,times:(a,n)=>multiply(a,String(n),'halfEven')};
export const logger=createLogger({service:'ai-trading-lab',level:'info'});
export {systemClock};
const permissions=definePermissions({backtests:{run:'Run simulated backtests'},research:{read:'Read research'}});
export async function demoAuthorization(){const store=new MemoryAuthorizationStore();const auth=createAuthorization({permissions,store});await auth.admin.createRole({id:'demo',key:'demo',name:'Local demo',active:true});await auth.admin.grant('demo','backtests.run');await auth.admin.grant('demo','research.read');await auth.admin.assignRole('local-demo','demo');return auth}
export function fixture(seed=42,{ranges=false}={}){const rng=seededRandom(seed);let a=100,b=100;const bars=[],benchmark=[];let date=new Date('2022-01-03T00:00:00Z');while(bars.length<750){if(date.getUTCDay()!==0&&date.getUTCDay()!==6){const day=date.toISOString().slice(0,10);const op=a*(1+(rng()-.5)*.008),bp=b*(1+(rng()-.5)*.004);a=op*(1+.0005+(rng()-.5)*.035);b=bp*(1+.0003+(rng()-.5)*.02);bars.push({date:day,open:op,close:a,...(ranges?{high:Math.max(op,a)*1.005,low:Math.min(op,a)*.995}:{})});benchmark.push({date:day,open:bp,close:b})}date.setUTCDate(date.getUTCDate()+1)}return {bars,benchmark}}

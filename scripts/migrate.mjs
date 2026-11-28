import {migrationDb} from '../lib/db.mjs';
import {migrateLab} from '../lib/migrations.mjs';
const db=migrationDb();
try{console.log(JSON.stringify({applied:await migrateLab(db,{dryRun:process.argv.includes('--dry-run')})}))}finally{await db.close()}

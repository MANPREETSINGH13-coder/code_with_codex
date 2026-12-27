import { openDatabase } from './database.js';
import { processNews } from './intelligence.js';
const db=openDatabase();
try { console.log(JSON.stringify(await processNews(db),null,2)); }
finally { db.close(); }

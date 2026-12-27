import { openDatabase, defaultDatabasePath, getCounts } from './database.js';
const db = openDatabase();
console.log('Database ready:', defaultDatabasePath);
console.log(JSON.stringify(getCounts(db), null, 2));
db.close();

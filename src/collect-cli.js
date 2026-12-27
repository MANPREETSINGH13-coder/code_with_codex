import { openDatabase } from './database.js';
import { collectNews } from './collector.js';
const db = openDatabase();
try {
  const result = await collectNews(db);
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'failed') process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally { db.close(); }

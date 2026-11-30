import { initDb, db } from './client.js';

initDb();
const users = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
console.log(`[db] users: ${users}`);
db.close();

const fs = require('fs');
const path = './database/db.js';

let src = fs.readFileSync(path, 'utf8');

const oldStr = `  const cleanConn = connStr.includes('sslmode=')
    ? connStr.replace(/sslmode=[^&]+/, 'sslmode=verify-full')
    : connStr + (connStr.includes('?') ? '&' : '?') + 'sslmode=verify-full';

  pool = new Pool({
    connectionString: cleanConn,
    ssl: { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
  });`;

const newStr = `  const cleanConn = connStr.includes('sslmode=')
    ? connStr.replace(/sslmode=[^&]+/, 'sslmode=require')
    : connStr + (connStr.includes('?') ? '&' : '?') + 'sslmode=require';

  pool = new Pool({
    connectionString: cleanConn,
    ssl: { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
    keepAlive: true,
  });`;

if (!src.includes(oldStr)) {
  console.error('Did not find the expected block - db.js may already be patched, or differs from what I expected. No changes made.');
  process.exit(1);
}

src = src.replace(oldStr, newStr);
fs.writeFileSync(path, src);
console.log('Patched sslmode=verify-full -> sslmode=require, added keepAlive: true');

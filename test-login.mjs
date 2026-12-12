aimport { db } from './src/data/store.js';
import { SECRET } from './src/config/secret.js';
import jwt from 'jsonwebtoken';

console.log('db users:', db.users);
console.log('SECRET:', SECRET);

try {
  const user = { email: 'admin@stylezora.demo', role: 'admin', name: '', phone: '' };
  const token = jwt.sign(user, SECRET, { expiresIn: '1d' });
  console.log('token generated successfully:', token.slice(0, 20));
} catch (e) {
  console.error('JWT sign error:', e);
}

import 'dotenv/config';
import crypto from 'crypto';

const s = process.env.JWT_SECRET;
export const SECRET =
  s && !s.startsWith('replace_') ? s : crypto.randomBytes(32).toString('hex');

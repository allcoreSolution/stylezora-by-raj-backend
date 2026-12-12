import jwt from 'jsonwebtoken';
import { SECRET } from '../config/secret.js';

export const auth = (req, res, next) => {
  try {
    req.user = jwt.verify((req.headers.authorization || '').slice(7), SECRET);
    next();
  } catch {
    res.status(401).json({ message: 'Please sign in again' });
  }
};

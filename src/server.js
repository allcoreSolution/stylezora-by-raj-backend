import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import auth from './routes/auth.js';
import api from './routes/api.js';
import { connectMongoStore } from './config/db.js';
import { db } from './data/store.js';
const app=express();
app.use(helmet(),cors({origin:(process.env.CLIENT_URL||'http://localhost:5173').split(',')}),express.json({limit:'2mb'}));
app.use('/api',rateLimit({windowMs:15*60*1000,max:2000,standardHeaders:true,legacyHeaders:false,message:{message:'Too many requests, please wait a moment.'}}));
app.use('/api/auth',auth);
app.use('/api',api);
app.use((err,req,res,next)=>{console.error(err);res.status(500).json({message:'Server error'})});
const port=process.env.PORT||5000;
connectMongoStore(db).finally(()=>{
  app.listen(port,()=>console.log('API on http://localhost:'+port));
});

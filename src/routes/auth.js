import {Router} from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { db, save } from '../data/store.js';
import { SECRET } from '../config/secret.js';
const r=Router();
const demo=['admin','vendor','delivery','customer'].map(role=>({email:role+'@stylezora.demo',password:role[0].toUpperCase()+role.slice(1)+'@123',role}));
r.post('/login',async(req,res,next)=>{try{
 const email=String(req.body?.email||'').trim().toLowerCase(),password=String(req.body?.password||'');
 let u=process.env.DEMO_MODE!=='false'&&demo.find(x=>x.email===email&&x.password===password);
 if(!u){const s=db.users.find(x=>x.email===email);if(s&&await bcrypt.compare(password,s.hash))u=s}
 if(!u)return res.status(401).json({message:'Wrong email or password'});
 const user={email:u.email,role:u.role,name:u.name||'',phone:u.phone||''};res.json({user,token:jwt.sign(user,SECRET,{expiresIn:'1d'})});
}catch(e){next(e)}});
r.post('/register',async(req,res,next)=>{try{
 const name=String(req.body?.name||'').trim().slice(0,100);
 const email=String(req.body?.email||'').trim().toLowerCase();
 const phone=String(req.body?.phone||'').replace(/\D/g,'').slice(0,10);
 const password=String(req.body?.password||'');
 if(!name||!/^\S+@\S+\.\S+$/.test(email)||password.length<6){
  return res.status(400).json({message:'Provide valid name, email, and 6+ char password'});
 }
 if(db.users.some(x=>x.email===email)){
  return res.status(409).json({message:'Account with this email already exists'});
 }
 const hash=await bcrypt.hash(password,10);
 const record={email,name,phone,role:'customer',hash,createdAt:new Date().toISOString()};
 db.users.push(record);save();
 const user={email,role:'customer',name,phone};
 res.status(201).json({user,token:jwt.sign(user,SECRET,{expiresIn:'1d'})});
}catch(e){next(e)}});
export default r;

import nodemailer from 'nodemailer';
export async function sendEmail({to,subject,text,html}) {
 const configured=process.env.SMTP_HOST&&process.env.SMTP_USER&&process.env.SMTP_PASS;
 if(!configured){console.log('\n[STYLEZORA DEMO EMAIL]\nTO:',to,'\nSUBJECT:',subject,'\n',text||html,'\n');return {sent:false,mode:'console-preview',preview:{to,subject,text}};}
 const transport=nodemailer.createTransport({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT||587),secure:Number(process.env.SMTP_PORT)===465,auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS}});
 const info=await transport.sendMail({from:process.env.EMAIL_FROM,to,subject,text,html});return {sent:true,messageId:info.messageId};
}

export const paymentService={
 async createOrder({amount,currency='INR',receipt='SZ-DEMO'}) {
  return {id:`pay_demo_${Date.now()}`,amount,currency,receipt,status:'created',mode:'mock',message:'No real money is collected in demo mode.'};
 },
 async refund({paymentId,amount}) {return {id:`rfnd_demo_${Date.now()}`,paymentId,amount,status:'demo_pending',mode:'mock'};}
};
export const uploadService={
 async image(file){return {url:'https://placehold.co/800x1000?text=STYLEZORA+Demo+Upload',publicId:`demo_${Date.now()}`,mode:'mock',originalName:file?.originalname||'demo-image'};}
};
export const smsService={
 async send({to,message}){console.log('[STYLEZORA DEMO SMS]',{to,message});return {sent:false,mode:'console-preview',to,message};}
};

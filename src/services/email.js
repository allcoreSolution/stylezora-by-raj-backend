import nodemailer from 'nodemailer';

export function buildEmailHtml({ eyebrow = 'STYLEZORA PRIVÉ', title, subtitle, code, bodyText }) {
  return `
  <div style="font-family:'Helvetica Neue',Arial,sans-serif;background:#faf8f4;padding:32px 16px;color:#171513;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e5dccb;border-radius:16px;overflow:hidden;">
      <div style="background:linear-gradient(135deg,#171513,#2b231b);padding:22px 26px;color:#f5deb3;">
        <div style="font-size:10px;letter-spacing:2px;font-weight:700;color:#e5c48e;">✦ ${eyebrow}</div>
        <h1 style="margin:6px 0 0;font-size:22px;color:#ffffff;font-weight:600;">${title}</h1>
      </div>
      <div style="padding:24px 26px;font-size:14px;line-height:1.6;color:#2c251d;">
        ${subtitle ? `<p style="margin:0 0 14px;font-weight:600;color:#171513;">${subtitle}</p>` : ''}
        ${bodyText ? `<p style="margin:0 0 18px;color:#5c5043;">${bodyText}</p>` : ''}
        ${
          code
            ? `<div style="background:#faf6ee;border:1px dashed #b18a51;border-radius:12px;padding:16px;text-align:center;margin:18px 0;">
                <div style="font-size:10px;letter-spacing:1.4px;color:#8a6529;font-weight:700;margin-bottom:6px;">VERIFICATION CODE</div>
                <div style="font-size:28px;font-weight:800;letter-spacing:6px;color:#171513;">${code}</div>
              </div>`
            : ''
        }
        <p style="margin:18px 0 0;font-size:12px;color:#8c7e6e;">If you did not request this, please ignore this email or contact StyleZora Concierge.</p>
      </div>
      <div style="background:#faf8f4;border-top:1px solid #efe9de;padding:14px 26px;font-size:11px;color:#8c7e6e;display:flex;justify-content:space-between;">
        <span>StyleZora Luxury Rentals</span>
        <span>hello@stylezora.com</span>
      </div>
    </div>
  </div>`;
}

export async function sendEmail({ to, subject, text, html }) {
  const configured =
    process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS;

  if (!configured) {
    throw new Error('SMTP is not configured in backend/.env (set SMTP_HOST, SMTP_USER, SMTP_PASS).');
  }

  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });

  const info = await transport.sendMail({
    from: process.env.EMAIL_FROM || process.env.SMTP_USER,
    to,
    subject,
    text,
    html,
  });

  return { sent: true, mode: 'smtp', messageId: info.messageId };
}

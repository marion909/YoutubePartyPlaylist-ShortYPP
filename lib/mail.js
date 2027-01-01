'use strict';
// Mailversand über SMTP. MAIL_DEV=1 schreibt die Mails nur ins Log (zum Testen).
module.exports = env => {
  if (env.MAIL_DEV === '1') {
    return async (to, subject, body) => console.log(`--- Mail an ${to}: ${subject}\n${body}\n---`);
  }
  if (!env.SMTP_HOST) return null;
  const port = Number(env.SMTP_PORT) || 587;
  const transport = require('nodemailer').createTransport({
    host: env.SMTP_HOST, port,
    secure: port === 465, requireTLS: port !== 465, // nie unverschlüsselt
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
  const from = env.MAIL_FROM || env.SMTP_USER;
  return (to, subject, body) => transport.sendMail({ from, to, subject, text: body });
};

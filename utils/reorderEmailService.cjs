'use strict';

const nodemailer = require('nodemailer');

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

async function sendOrPreviewReorderEmail(payload) {
    const {
        managerEmail,
        managerName,
        companyName = 'نظام إدارة المخازن',
        currencySymbol = 'ج.م',
        alertItems = [],
        isTest = false,
    } = payload && typeof payload === 'object' ? payload : {};

    const trimmedEmail = typeof managerEmail === 'string' ? managerEmail.trim() : '';
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        const err = new Error('يرجى إدخال بريد إلكتروني صحيح للمدير.');
        err.statusCode = 400;
        throw err;
    }

    if (!Array.isArray(alertItems) || alertItems.length === 0) {
        const err = new Error('لا توجد أصناف لتضمينها في رسالة التنبيه.');
        err.statusCode = 400;
        throw err;
    }

    const safeCompany = typeof companyName === 'string' && companyName.trim()
        ? companyName.trim()
        : 'نظام إدارة المخازن';
    const safeCurrency = typeof currencySymbol === 'string' && currencySymbol.trim()
        ? currencySymbol.trim()
        : 'ج.م';

    const greeting = typeof managerName === 'string' && managerName.trim()
        ? `السيد/ ${managerName.trim()}`
        : 'السيد مدير المخازن والمشتريات';
    const prefixTag = isTest ? '[تجريبي] ' : '';
    const subject = `${prefixTag}تنبيه إعادة طلب المخزون (${alertItems.length} صنف) — ${safeCompany}`;

    const totalEstimatedCost = alertItems.reduce(
        (sum, item) => sum + Math.max(0, Number(item.suggestedQty) || 0) * Math.max(0, Number(item.unitCost) || 0),
        0
    );

    const textLines = [
        `${greeting}، تحية طيبة،`,
        '',
        isTest
            ? `هذه رسالة تنبيه تجريبية من نظام "${safeCompany}" للتحقق من جاهزية إرسال تنبيهات حد إعادة الطلب.`
            : `نحيطكم علماً بأن الأصناف التالية في "${safeCompany}" وصلت إلى مستوى إعادة الطلب أو أقل وتحتاج إلى طلب توريد لتفادي توقف العمليات:`,
        '',
        ...alertItems.map((it, idx) => {
            const whHint = it.lowestWarehouseName ? ` | الأقل في: ${it.lowestWarehouseName}` : '';
            return `${idx + 1}. ${it.name} (${it.sku}) — الرصيد الحالي: ${it.currentStock} | حد الطلب: ${it.reorderPoint} | المقترح توريده: ${it.suggestedQty}${whHint}`;
        }),
        '',
        `إجمالي التكلفة التقديرية للتعويض: ${totalEstimatedCost.toFixed(2)} ${safeCurrency}`,
        `تاريخ الإشعار: ${new Date().toLocaleString('ar-EG')}`,
    ];
    const textBody = textLines.join('\n');

    const rowsHtml = alertItems
        .map((it) => {
            const isOut = Number(it.currentStock) <= 0;
            const statusColor = isOut ? '#dc2626' : '#d97706';
            const statusLabel = isOut ? 'نفد الرصيد' : 'تحت حد الطلب';
            const estCost = (Math.max(0, Number(it.suggestedQty) || 0) * Math.max(0, Number(it.unitCost) || 0)).toFixed(2);
            return `
            <tr>
              <td style="padding:10px;border-bottom:1px solid #e5e7eb;font-weight:600;">${escapeHtml(it.name)}<br><span style="font-size:12px;color:#6b7280;font-family:monospace;">${escapeHtml(it.sku)}</span></td>
              <td style="padding:10px;border-bottom:1px solid #e5e7eb;text-align:center;font-weight:700;color:${statusColor};">${Number(it.currentStock)}</td>
              <td style="padding:10px;border-bottom:1px solid #e5e7eb;text-align:center;">${Number(it.reorderPoint)}</td>
              <td style="padding:10px;border-bottom:1px solid #e5e7eb;text-align:center;color:#4f46e5;font-weight:700;">+${Number(it.suggestedQty)}</td>
              <td style="padding:10px;border-bottom:1px solid #e5e7eb;text-align:left;font-family:monospace;">${estCost} ${escapeHtml(safeCurrency)}</td>
              <td style="padding:10px;border-bottom:1px solid #e5e7eb;color:${statusColor};font-weight:600;">${statusLabel}</td>
            </tr>
          `;
        })
        .join('');

    const htmlBody = `
        <div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#f9fafb;padding:24px;color:#111827;">
          <div style="max-width:720px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:10px;padding:24px;">
            <h2 style="margin:0 0 8px 0;color:#1e293b;">${escapeHtml(safeCompany)}</h2>
            <p style="margin:0 0 16px 0;color:#475569;font-size:14px;">${escapeHtml(greeting)}،</p>
            <p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;">
              ${isTest
                ? 'هذا بريد تنبيه تجريبي للتحقق من إعدادات إرسال تنبيهات إعادة الطلب التلقائية.'
                : 'وصلت الأصناف التالية إلى حد إعادة الطلب المسجل أو أقل، ويرجى التوجيه بإصدار طلب توريد جديد لضمان استمرار العمليات:'}
            </p>
            <table style="width:100%;border-collapse:collapse;font-size:13px;text-align:right;">
              <thead>
                <tr style="background:#f3f4f6;color:#374151;">
                  <th style="padding:10px;border-bottom:2px solid #e5e7eb;">الصنف</th>
                  <th style="padding:10px;border-bottom:2px solid #e5e7eb;text-align:center;">الرصيد الحالي</th>
                  <th style="padding:10px;border-bottom:2px solid #e5e7eb;text-align:center;">حد الطلب</th>
                  <th style="padding:10px;border-bottom:2px solid #e5e7eb;text-align:center;">المقترح</th>
                  <th style="padding:10px;border-bottom:2px solid #e5e7eb;text-align:left;">التكلفة التقديرية</th>
                  <th style="padding:10px;border-bottom:2px solid #e5e7eb;">الحالة</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
            <p style="margin:16px 0 0 0;font-size:14px;font-weight:700;">
              التكلفة التقديرية الإجمالية للتوريد: ${totalEstimatedCost.toFixed(2)} ${escapeHtml(safeCurrency)}
            </p>
          </div>
        </div>
      `;

    const mailtoUrl = `mailto:${encodeURIComponent(trimmedEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(textBody)}`;

    const smtpHost = process.env.SMTP_HOST?.trim();
    const smtpUser = process.env.SMTP_USER?.trim();
    const smtpPass = process.env.SMTP_PASS?.trim();
    const smtpPort = Number(process.env.SMTP_PORT) || 587;
    const smtpSecure = process.env.SMTP_SECURE === 'true' || smtpPort === 465;
    const smtpFrom = process.env.SMTP_FROM?.trim() || smtpUser || 'noreply@inventory.local';

    if (smtpHost && smtpUser && smtpPass) {
        const transporter = nodemailer.createTransport({
            host: smtpHost,
            port: smtpPort,
            secure: smtpSecure,
            auth: {
                user: smtpUser,
                pass: smtpPass,
            },
        });

        const info = await transporter.sendMail({
            from: `"${safeCompany}" <${smtpFrom}>`,
            to: trimmedEmail,
            subject,
            text: textBody,
            html: htmlBody,
        });

        return {
            ok: true,
            deliveryMode: 'smtp',
            messageId: info.messageId,
            recipient: trimmedEmail,
            subject,
            sentAt: new Date().toISOString(),
        };
    }

    return {
        ok: true,
        deliveryMode: 'preview',
        recipient: trimmedEmail,
        subject,
        textBody,
        mailtoUrl,
        sentAt: new Date().toISOString(),
    };
}

module.exports = {
    sendOrPreviewReorderEmail,
};

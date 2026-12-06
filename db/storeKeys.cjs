'use strict';

/**
 * Shared storage-key contract used by both the SQLite and PostgreSQL engines.
 * Keeping the allow-list in one place guarantees the Express/Electron layers
 * cannot drift apart when a new module is added.
 */

const ALLOWED_EXACT_KEYS = new Set([
    'erp_auth',
    'erp_warehouses',
    'erp_items',
    'erp_transactions',
    'erp_suppliers',
    'erp_customers',
    'erp_purchase_invoices',
    'erp_sales_invoices',
    'erp_accounts',
    'erp_journal_entries',
    'erp_vouchers',
    'erp_users',
    'erp_roles',
    'erp_current_user_id',
    'erp_active_report_user_id',
    'erp_settings',
    'erp_printer_profiles',
    'erp_printed_documents',
    'erp_audit_logs',
    'erp_stocktaking_drafts',
    'erp_backup_snapshots',
    'erp_last_backup_at',
    'erp_email_alert_sent_log',
    'erp_read_notifications',
    'erp_security_epoch',
]);

const REPORT_PREFS_KEY_REGEX = /^erp_report_prefs_[a-zA-Z0-9_-]{1,64}$/;
const MAX_PAYLOAD_BYTES = 25 * 1024 * 1024; // 25 MB safety cap per store entry
const ALLOWED_SECRET_NAMES = new Set(['gemini_api_key']);

function isAllowedStoreKey(key) {
    if (typeof key !== 'string') return false;
    return ALLOWED_EXACT_KEYS.has(key) || REPORT_PREFS_KEY_REGEX.test(key);
}

function computeRecordCount(value) {
    if (Array.isArray(value)) return value.length;
    if (value && typeof value === 'object') return Object.keys(value).length;
    return value === null || value === undefined ? 0 : 1;
}

module.exports = {
    ALLOWED_EXACT_KEYS,
    ALLOWED_SECRET_NAMES,
    MAX_PAYLOAD_BYTES,
    REPORT_PREFS_KEY_REGEX,
    computeRecordCount,
    isAllowedStoreKey,
};

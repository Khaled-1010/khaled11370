const ARABIC_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'] as const;

export const ARABIC_DECIMAL_SEPARATOR = '٫';

/**
 * Converts Western (0-9) and Persian (۰-۹) digits to Egyptian/Eastern Arabic digits (٠-٩),
 * and normalizes decimal dots (.) to the Arabic decimal separator (٫) for seamless RTL typing.
 */
export function toArabicDigits(
    value: string | number | null | undefined,
    options?: { decimalSeparator?: '٫' | '.' }
): string {
    if (value === null || value === undefined) return '';
    const str = String(value);
    if (!str) return '';
    const decSep = options?.decimalSeparator ?? ARABIC_DECIMAL_SEPARATOR;

    let out = '';
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        const code = str.charCodeAt(i);
        if (code >= 48 && code <= 57) {
            out += ARABIC_DIGITS[code - 48];
        } else if (code >= 0x06f0 && code <= 0x06f9) {
            out += ARABIC_DIGITS[code - 0x06f0];
        } else if (ch === '.') {
            out += decSep;
        } else {
            out += ch;
        }
    }
    return out;
}

/**
 * Converts Egyptian/Eastern Arabic (٠-٩) and Persian (۰-۹) digits to Western ASCII digits (0-9),
 * removes Arabic/Western thousands separators, and normalizes decimal separators to `.`.
 */
export function toWesternDigits(raw: string): string {
    if (!raw) return '';
    const hasExplicitDot = raw.includes('.') || raw.includes(ARABIC_DECIMAL_SEPARATOR);

    let out = '';
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        const code = raw.charCodeAt(i);
        if (code >= 0x0660 && code <= 0x0669) {
            out += String(code - 0x0660);
        } else if (code >= 0x06f0 && code <= 0x06f9) {
            out += String(code - 0x06f0);
        } else if (ch === ARABIC_DECIMAL_SEPARATOR) {
            out += '.';
        } else if (ch === '٬') {
            // Arabic thousands separator: ignore
        } else if (ch === ',' || ch === '،') {
            // If an explicit dot/٫ also exists, treat comma as thousands separator; otherwise decimal
            if (!hasExplicitDot) {
                out += '.';
            }
        } else {
            out += ch;
        }
    }
    return out;
}

/**
 * Sanitizes arbitrary user input into a valid normalized Western numeric draft string
 * (supporting optional single leading `-` and optional single decimal `.`).
 */
export function sanitizeWesternNumericDraft(
    raw: string,
    options?: { allowDecimal?: boolean; allowNegative?: boolean }
): string {
    const allowDecimal = options?.allowDecimal ?? true;
    const allowNegative = options?.allowNegative ?? false;

    const western = toWesternDigits(raw);
    let result = '';
    let hasDot = false;
    let hasSign = false;

    for (let i = 0; i < western.length; i++) {
        const ch = western[i];
        if (ch >= '0' && ch <= '9') {
            result += ch;
        } else if (allowDecimal && ch === '.' && !hasDot) {
            hasDot = true;
            result += '.';
        } else if (allowNegative && ch === '-' && !hasSign && result.length === 0) {
            hasSign = true;
            result += '-';
        }
    }
    return result;
}

/**
 * Parses an Arabic, Persian, or Western numeric string safely into a finite JS number.
 */
export function parseArabicNumber(raw: string | number | null | undefined, fallback = 0): number {
    if (typeof raw === 'number') {
        return Number.isFinite(raw) ? raw : fallback;
    }
    if (!raw) return fallback;
    const cleaned = sanitizeWesternNumericDraft(String(raw), {
        allowDecimal: true,
        allowNegative: true,
    });
    if (!cleaned || cleaned === '-' || cleaned === '.' || cleaned === '-.') {
        return fallback;
    }
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Clamps and normalizes precision for numeric values on commit/step.
 */
export function normalizeNumericBounds(
    num: number,
    options?: { min?: number; max?: number; allowDecimal?: boolean }
): number {
    const allowDecimal = options?.allowDecimal ?? true;
    let next = Number.isFinite(num) ? num : 0;
    if (!allowDecimal) {
        next = Math.round(next);
    } else {
        next = Math.round(next * 1000000) / 1000000;
    }
    if (options?.min !== undefined && next < options.min) {
        next = options.min;
    }
    if (options?.max !== undefined && next > options.max) {
        next = options.max;
    }
    return next;
}

/**
 * Formats any number using mandatory Egyptian Arabic digits (٠١٢٣٤٥٦٧٨٩),
 * Arabic thousands separator (٬), and Arabic decimal separator (٫).
 */
export function formatArabicNumber(
    value: number | string | null | undefined,
    decimals = 0
): string {
    const rawNum = typeof value === 'number' ? value : parseArabicNumber(value, 0);
    const finite = Number.isFinite(rawNum) ? rawNum : 0;
    const safe = Math.abs(finite) < 1e-12 ? 0 : finite;
    const d = Math.max(0, Math.min(6, Math.floor(decimals)));
    const formatted = safe.toLocaleString('ar-EG-u-nu-arab', {
        minimumFractionDigits: d,
        maximumFractionDigits: d,
    });
    return toArabicDigits(formatted, { decimalSeparator: ARABIC_DECIMAL_SEPARATOR });
}

/**
 * Formats monetary amounts rounded to 2 decimal places in Egyptian Arabic digits (٠١٢٣٤٥٦٧٨٩).
 */
export function formatArabicAmount(value: number | string | null | undefined): string {
    const rawNum = typeof value === 'number' ? value : parseArabicNumber(value, 0);
    const finite = Number.isFinite(rawNum) ? rawNum : 0;
    const rounded = Math.round((finite + Number.EPSILON) * 100) / 100;
    return formatArabicNumber(Math.abs(rounded) < 0.005 ? 0 : rounded, 2);
}

/**
 * Formats percentage values in Egyptian Arabic digits (٠١٢٣٤٥٦٧٨٩).
 */
export function formatArabicPercent(
    value: number | string | null | undefined,
    decimals = 1
): string {
    return `${formatArabicNumber(value, decimals)}%`;
}

function integerUnder1000ToArabic(n: number): string {
    const ones = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة'];
    const teens = [
        'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر',
        'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر',
    ];
    const tens = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
    const hundreds = [
        '', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة',
        'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة',
    ];

    const parts: string[] = [];
    const h = Math.floor(n / 100);
    const rem = n % 100;
    if (h > 0) parts.push(hundreds[h]);

    if (rem > 0) {
        if (rem < 10) {
            parts.push(ones[rem]);
        } else if (rem < 20) {
            parts.push(teens[rem - 10]);
        } else {
            const u = rem % 10;
            const t = Math.floor(rem / 10);
            if (u > 0) parts.push(`${ones[u]} و${tens[t]}`);
            else parts.push(tens[t]);
        }
    }
    return parts.join(' و');
}

function integerToArabicWords(num: number): string {
    if (num === 0) return 'صفر';
    const billions = Math.floor(num / 1_000_000_000);
    const millions = Math.floor((num % 1_000_000_000) / 1_000_000);
    const thousands = Math.floor((num % 1_000_000) / 1_000);
    const rest = num % 1_000;

    const parts: string[] = [];
    if (billions > 0) {
        if (billions === 1) parts.push('مليار');
        else if (billions === 2) parts.push('ملياران');
        else if (billions <= 10) parts.push(`${integerUnder1000ToArabic(billions)} مليارات`);
        else parts.push(`${integerUnder1000ToArabic(billions)} مليار`);
    }
    if (millions > 0) {
        if (millions === 1) parts.push('مليون');
        else if (millions === 2) parts.push('مليونان');
        else if (millions <= 10) parts.push(`${integerUnder1000ToArabic(millions)} ملايين`);
        else parts.push(`${integerUnder1000ToArabic(millions)} مليون`);
    }
    if (thousands > 0) {
        if (thousands === 1) parts.push('ألف');
        else if (thousands === 2) parts.push('ألفان');
        else if (thousands <= 10) parts.push(`${integerUnder1000ToArabic(thousands)} آلاف`);
        else parts.push(`${integerUnder1000ToArabic(thousands)} ألف`);
    }
    if (rest > 0) {
        parts.push(integerUnder1000ToArabic(rest));
    }
    return parts.join(' و');
}

/**
 * Converts a monetary amount into formal Arabic currency wording (التفقيط).
 */
export function amountToArabicWords(amount: number, currencySymbol: string): string {
    const clean = Math.round((Math.max(0, Number(amount) || 0) + Number.EPSILON) * 100) / 100;
    const whole = Math.floor(clean);
    const fraction = Math.round((clean - whole) * 100);

    let mainUnit = currencySymbol;
    let subUnit = 'قرش';
    if (currencySymbol === 'ج.م') {
        mainUnit = whole >= 3 && whole <= 10 ? 'جنيهات مصرية' : 'جنيه مصري';
        subUnit = fraction >= 3 && fraction <= 10 ? 'قروش' : 'قرش';
    } else if (currencySymbol === 'ر.س') {
        mainUnit = whole >= 3 && whole <= 10 ? 'ريالات سعودية' : 'ريال سعودي';
        subUnit = fraction >= 3 && fraction <= 10 ? 'هللات' : 'هللة';
    } else if (currencySymbol === 'د.إ') {
        mainUnit = whole >= 3 && whole <= 10 ? 'دراهم إماراتية' : 'درهم إماراتي';
        subUnit = 'فلس';
    } else if (currencySymbol === '$') {
        mainUnit = 'دولار أمريكي';
        subUnit = 'سنت';
    } else if (currencySymbol === '€') {
        mainUnit = 'يورو';
        subUnit = 'سنت';
    }

    const wholeWords = `${integerToArabicWords(whole)} ${mainUnit}`;
    if (fraction > 0) {
        return `فقط ${wholeWords} و${integerToArabicWords(fraction)} ${subUnit} لا غير`;
    }
    return `فقط ${wholeWords} لا غير`;
}


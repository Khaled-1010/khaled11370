/**
 * Pure TypeScript Code-128B vector barcode encoder.
 * Produces deterministic, scanner-readable bar widths for SVG rendering at any print DPI.
 */

// Standard Code 128 bar/space widths (indices 0..106)
const CODE128_PATTERNS: readonly string[] = [
    '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
    '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
    '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
    '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
    '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
    '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
    '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
    '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
    '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
    '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
    '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const START_CODE_B = 104;
const STOP_CODE = 106;

export interface BarcodeBar {
    x: number;
    width: number;
}

export interface EncodedBarcode {
    encodedText: string;
    bars: BarcodeBar[];
    totalUnitsWidth: number;
    quietZoneUnits: number;
}

/**
 * Normalizes any SKU/code (including Arabic-Indic digits) into printable ASCII Code128B text.
 */
export function normalizeBarcodeAscii(input: string): string {
    const raw = (input || '').trim();
    if (!raw) return 'ERP-0000';
    let ascii = '';
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        const code = raw.charCodeAt(i);
        if (code >= 0x0660 && code <= 0x0669) {
            ascii += String(code - 0x0660);
        } else if (code >= 0x06f0 && code <= 0x06f9) {
            ascii += String(code - 0x06f0);
        } else if (code >= 32 && code <= 126) {
            ascii += ch;
        } else {
            ascii += '-';
        }
    }
    const compact = ascii.replace(/\s+/g, '-').slice(0, 32);
    return compact || 'ERP-0000';
}

export function encodeCode128B(input: string): EncodedBarcode {
    const encodedText = normalizeBarcodeAscii(input);
    const values: number[] = [START_CODE_B];
    let checksum = START_CODE_B;

    for (let i = 0; i < encodedText.length; i++) {
        const val = encodedText.charCodeAt(i) - 32;
        const safeVal = val >= 0 && val <= 94 ? val : 13; // fallback '-'
        values.push(safeVal);
        checksum += safeVal * (i + 1);
    }

    values.push(checksum % 103);
    values.push(STOP_CODE);

    const quietZoneUnits = 10;
    let cursor = quietZoneUnits;
    const bars: BarcodeBar[] = [];

    for (const symVal of values) {
        const pattern = CODE128_PATTERNS[symVal] || CODE128_PATTERNS[0];
        for (let idx = 0; idx < pattern.length; idx++) {
            const moduleWidth = Number(pattern[idx]);
            const isBar = idx % 2 === 0;
            if (isBar) {
                bars.push({ x: cursor, width: moduleWidth });
            }
            cursor += moduleWidth;
        }
    }

    return {
        encodedText,
        bars,
        totalUnitsWidth: cursor + quietZoneUnits,
        quietZoneUnits,
    };
}

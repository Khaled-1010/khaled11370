import type { Voucher } from '../../types.ts';
export {
    getEffectiveMarginMm,
    getEffectivePageDimensionsMm,
} from '../../utils/printService.ts';

export function getCheckSettledSafe(voucher: Voucher): number {
    if (typeof voucher.settledAmount === 'number' && Number.isFinite(voucher.settledAmount)) {
        return voucher.settledAmount;
    }
    if (Array.isArray(voucher.checkInstallments)) {
        return voucher.checkInstallments.reduce((s, inst) => s + (Number(inst.amount) || 0), 0);
    }
    return 0;
}

import React, { useMemo, useState } from 'react';
import type { AppSettings, Item } from '../types.ts';
import { PrinterIcon, QrCodeIcon } from './icons/Icons.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import PrintPreviewModal from './ui/PrintPreviewModal.tsx';
import { Code128BarcodeSvg, type BarcodePrintPayload } from './print/PrintableDocuments.tsx';
import { formatArabicAmount, formatArabicNumber, toArabicDigits } from '../utils/arabicNumbers.ts';
import { resolvePrintSettings } from '../utils/printService.ts';

interface BarcodeProps {
    items: Item[];
    currencySymbol?: string;
    companyName?: string;
    settings?: AppSettings;
}

const Barcode: React.FC<BarcodeProps> = ({
    items,
    currencySymbol = 'ج.م',
    companyName = 'شركة النظم المتقدمة لإدارة المخازن',
    settings,
}) => {
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedItemId, setSelectedItemId] = useState(items[0]?.id || '');
    const [labelCount, setLabelCount] = useState<number>(6);
    const [showPrice, setShowPrice] = useState(true);
    const [showCategory, setShowCategory] = useState(true);
    const [showCompany, setShowCompany] = useState(true);
    const [printStudioState, setPrintStudioState] = useState<{ open: boolean; autoPrint: boolean }>({
        open: false,
        autoPrint: false,
    });

    const filteredItems = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return items;
        return items.filter(
            i =>
                i.name.toLowerCase().includes(q) ||
                i.sku.toLowerCase().includes(q) ||
                toArabicDigits(i.sku).toLowerCase().includes(q) ||
                i.category.toLowerCase().includes(q)
        );
    }, [items, searchQuery]);

    const selectedItem = items.find(i => i.id === selectedItemId) || filteredItems[0] || null;
    const printDefaults = useMemo(() => resolvePrintSettings(settings), [settings]);

    const barcodePayload: BarcodePrintPayload | null = selectedItem
        ? {
              kind: 'barcode',
              docKey: `barcode:${selectedItem.id}:${labelCount}`,
              title: `باركود الصنف: ${selectedItem.name}`,
              item: selectedItem,
              currencySymbol,
              companyName: settings?.companyName || companyName,
              showPrice,
              showCategory,
              showCompany,
              labelCount: Math.max(1, Math.min(210, Math.round(labelCount || 1))),
          }
        : null;

    return (
        <div className="space-y-6">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-white">طباعة الباركود والملصقات</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        توليد باركود قياسي Code ١٢٨ قابل للمسح الضوئي وطباعته مفرداً أو في شبكة ملصقات A4
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        disabled={!selectedItem}
                        onClick={() =>
                            setPrintStudioState({
                                open: true,
                                autoPrint: !printDefaults.showPreviewBeforePrint,
                            })
                        }
                        className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm shadow-lg whitespace-nowrap shrink-0"
                    >
                        <QrCodeIcon className="w-5 h-5" />
                        معاينة وطباعة الملصقات / PDF
                    </button>
                    <button
                        type="button"
                        disabled={!selectedItem}
                        onClick={() => setPrintStudioState({ open: true, autoPrint: true })}
                        className="inline-flex items-center gap-1.5 bg-gray-800 hover:bg-gray-700 disabled:opacity-40 text-indigo-300 border border-indigo-500/40 font-semibold py-2 px-3.5 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <PrinterIcon className="w-4 h-4" />
                        طباعة مباشرة
                    </button>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Configuration Column */}
                <div className="bg-gray-800 p-6 rounded-xl shadow-lg border border-gray-700/60 space-y-4">
                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1.5">بحث سريع في الأصناف</label>
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            placeholder="ابحث بالاسم أو الكود SKU..."
                            className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1.5">اختر الصنف</label>
                        <select
                            value={selectedItem?.id || ''}
                            onChange={e => setSelectedItemId(e.target.value)}
                            className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                        >
                            {filteredItems.map(i => (
                                <option key={i.id} value={i.id}>
                                    {i.name} ({toArabicDigits(i.sku)})
                                </option>
                            ))}
                        </select>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1.5">
                            عدد الملصقات المطلوب طباعتها
                        </label>
                        <ArabicNumberInput
                            allowDecimal={false}
                            min={1}
                            max={210}
                            value={labelCount}
                            onValueChange={v => setLabelCount(Math.max(1, Math.min(210, Math.round(v || 1))))}
                            className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                        />
                        <p className="text-[11px] text-gray-400 mt-1 tabular-nums">
                            يتم توزيع {formatArabicNumber(labelCount)} ملصقاً تلقائياً في المعاينة (شبكة ٢١ ملصقاً/صفحة أو ملصق مفرد).
                        </p>
                    </div>

                    <div className="space-y-2.5 pt-2 border-t border-gray-700/70 text-xs">
                        <label className="flex items-center justify-between gap-2 text-gray-300 cursor-pointer">
                            <span>إظهار سعر البيع على الملصق</span>
                            <input
                                type="checkbox"
                                checked={showPrice}
                                onChange={e => setShowPrice(e.target.checked)}
                                className="rounded bg-gray-900 border-gray-600 text-indigo-600 focus:ring-indigo-500"
                            />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-gray-300 cursor-pointer">
                            <span>إظهار التصنيف</span>
                            <input
                                type="checkbox"
                                checked={showCategory}
                                onChange={e => setShowCategory(e.target.checked)}
                                className="rounded bg-gray-900 border-gray-600 text-indigo-600 focus:ring-indigo-500"
                            />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-gray-300 cursor-pointer">
                            <span>إظهار اسم المنشأة</span>
                            <input
                                type="checkbox"
                                checked={showCompany}
                                onChange={e => setShowCompany(e.target.checked)}
                                className="rounded bg-gray-900 border-gray-600 text-indigo-600 focus:ring-indigo-500"
                            />
                        </label>
                    </div>
                </div>

                {/* Live Crisp Vector Barcode Preview Card */}
                <div className="lg:col-span-2 bg-gray-800 p-8 rounded-xl shadow-lg border border-gray-700/60 flex flex-col items-center justify-center gap-4">
                    {selectedItem ? (
                        <>
                            <div className="bg-white text-gray-900 p-7 rounded-xl shadow-2xl w-full max-w-sm text-center border-2 border-gray-300 space-y-2">
                                {showCompany && (
                                    <p className="text-xs font-medium text-gray-500">
                                        {settings?.companyName || companyName}
                                    </p>
                                )}
                                <h3 className="font-bold text-xl text-gray-900">{selectedItem.name}</h3>
                                {showCategory && (
                                    <p className="text-xs text-gray-600">{selectedItem.category}</p>
                                )}
                                <div className="bg-white p-3 rounded-lg border border-gray-200 my-2">
                                    <Code128BarcodeSvg
                                        code={selectedItem.sku}
                                        heightPx={68}
                                        showText
                                        labelText={toArabicDigits(selectedItem.sku)}
                                    />
                                </div>
                                {showPrice && (
                                    <div className="text-lg font-bold text-indigo-700 tabular-nums pt-1">
                                        {formatArabicAmount(selectedItem.salePrice)} {currencySymbol}
                                    </div>
                                )}
                            </div>
                            <p className="text-xs text-gray-400 tabular-nums">
                                معاينة حية لملصق الصنف · الكمية المحددة للطباعة: {formatArabicNumber(labelCount)} ملصق
                            </p>
                        </>
                    ) : (
                        <p className="text-gray-400">لا توجد أصناف متاحة لعرض الباركود</p>
                    )}
                </div>
            </div>

            <PrintPreviewModal
                isOpen={printStudioState.open}
                onClose={() => setPrintStudioState({ open: false, autoPrint: false })}
                payload={barcodePayload}
                settings={settings}
                autoExecutePrintOnOpen={printStudioState.autoPrint}
            />
        </div>
    );
};

export default Barcode;

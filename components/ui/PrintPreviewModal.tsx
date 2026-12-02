import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
    AppSettings,
    PrintDomain,
    PrintMarginsPreset,
    PrintOrientation,
    PrintPaperSize,
    PrintTemplateId,
    PrinterProfile,
} from '../../types.ts';
import {
    checkPrintPermission,
    executeIsolatedPrint,
    exportPagesToPdf,
    getDocumentPrintHistory,
    getEffectivePageDimensionsMm,
    getTemplatesForDomain,
    loadPrinterProfiles,
    MARGIN_PRESETS_MM,
    mmToPx,
    PAPER_DIMENSIONS_MM,
    recordPrintExecution,
    resolvePrintSettings,
} from '../../utils/printService.ts';
import { formatArabicNumber, formatArabicPercent, toArabicDigits } from '../../utils/arabicNumbers.ts';
import ArabicNumberInput from './ArabicNumberInput.tsx';
import { PrintableDocumentPages, type PrintablePayload } from '../print/PrintableDocuments.tsx';
import {
    ArrowDownTrayIcon,
    CheckCircleIcon,
    PrinterIcon,
    XMarkIcon,
} from '../icons/Icons.tsx';

interface PrintPreviewModalProps {
    isOpen: boolean;
    onClose: () => void;
    payload: PrintablePayload | null;
    settings?: AppSettings;
    autoExecutePrintOnOpen?: boolean;
}

type FitMode = 'manual' | 'fit-width' | 'fit-page';

function resolveDomainFromPayload(payload: PrintablePayload | null): PrintDomain {
    if (!payload) return 'report';
    if (payload.kind === 'invoice') return 'invoice';
    if (payload.kind === 'voucher') return 'voucher';
    if (payload.kind === 'barcode') return 'barcode';
    return payload.domain;
}

const PrintPreviewModal: React.FC<PrintPreviewModalProps> = ({
    isOpen,
    onClose,
    payload,
    settings,
    autoExecutePrintOnOpen = false,
}) => {
    const printDefaults = useMemo(() => resolvePrintSettings(settings), [settings]);
    const domain = resolveDomainFromPayload(payload);
    const availableTemplates = useMemo(() => getTemplatesForDomain(domain), [domain]);
    const [printerProfiles, setPrinterProfiles] = useState<PrinterProfile[]>(() => loadPrinterProfiles());

    const [selectedPrinterId, setSelectedPrinterId] = useState<string>(printDefaults.defaultPrinterProfileId);
    const [selectedTemplateId, setSelectedTemplateId] = useState<PrintTemplateId>(
        printDefaults.defaultTemplates[domain] || availableTemplates[0]?.id || 'tbl_standard_a4'
    );
    const [paperSize, setPaperSize] = useState<PrintPaperSize>(printDefaults.defaultPaperSize);
    const [orientation, setOrientation] = useState<PrintOrientation>(printDefaults.defaultOrientation);
    const [margins, setMargins] = useState<PrintMarginsPreset>(printDefaults.defaultMargins);
    const [copies, setCopies] = useState<number>(printDefaults.defaultCopies);

    const [zoom, setZoom] = useState<number>(0.88);
    const [fitMode, setFitMode] = useState<FitMode>('fit-width');
    const [currentPage, setCurrentPage] = useState<number>(1);
    const [totalPages, setTotalPages] = useState<number>(1);

    const [isPrinting, setIsPrinting] = useState(false);
    const [isExportingPdf, setIsExportingPdf] = useState(false);
    const [statusFeedback, setStatusFeedback] = useState<{
        type: 'success' | 'error' | 'warning';
        text: string;
    } | null>(null);

    const viewportRef = useRef<HTMLDivElement | null>(null);
    const previewPagesHostRef = useRef<HTMLDivElement | null>(null);
    const rawExportHostRef = useRef<HTMLDivElement | null>(null);
    const autoTriggeredRef = useRef(false);
    const executePrintRef = useRef<(() => Promise<void>) | null>(null);

    const printHistory = useMemo(
        () => (payload ? getDocumentPrintHistory(payload.docKey) : null),
        [payload, isOpen, statusFeedback]
    );
    const isReprint = !!printHistory && printHistory.printCount > 0;

    // Reset per-open defaults cleanly when modal opens for a document
    useEffect(() => {
        if (!isOpen || !payload) {
            autoTriggeredRef.current = false;
            return;
        }
        const latestPrinters = loadPrinterProfiles();
        setPrinterProfiles(latestPrinters);

        const dom = resolveDomainFromPayload(payload);
        const tplList = getTemplatesForDomain(dom);
        const defaultTpl = printDefaults.defaultTemplates[dom] || tplList[0]?.id;
        const tplMeta = tplList.find(t => t.id === defaultTpl) || tplList[0];

        setSelectedPrinterId(printDefaults.defaultPrinterProfileId);
        setSelectedTemplateId(tplMeta.id);

        if (tplMeta.id === 'inv_thermal_80' || tplMeta.id === 'vch_thermal_80') {
            setPaperSize('80mm');
            setOrientation('portrait');
        } else if (tplMeta.id === 'tbl_wide_landscape') {
            setPaperSize(printDefaults.defaultPaperSize === '80mm' ? 'A4' : printDefaults.defaultPaperSize);
            setOrientation('landscape');
        } else if (tplMeta.id === 'inv_compact_a5') {
            setPaperSize('A5');
            setOrientation('portrait');
        } else {
            setPaperSize(printDefaults.defaultPaperSize);
            setOrientation(printDefaults.defaultOrientation);
        }
        setMargins(printDefaults.defaultMargins);
        setCopies(printDefaults.defaultCopies);
        setCurrentPage(1);
        setFitMode('fit-width');
        setStatusFeedback(null);
    }, [isOpen, payload?.docKey]);

    // Count rendered pages & recalculate auto-fit zoom
    const recalcLayout = useCallback(() => {
        if (!isOpen) return;
        const rawHost = rawExportHostRef.current;
        if (rawHost) {
            const pages = rawHost.querySelectorAll('[data-print-page="true"]').length;
            const safeTotal = Math.max(1, pages);
            setTotalPages(safeTotal);
            setCurrentPage(prev => Math.min(prev, safeTotal));
        }

        const vp = viewportRef.current;
        if (!vp || fitMode === 'manual') return;
        const { widthMm, heightMm } = getEffectivePageDimensionsMm(paperSize, orientation);
        const pageW = mmToPx(widthMm);
        const pageH = mmToPx(heightMm);
        const availW = Math.max(240, vp.clientWidth - 48);
        const availH = Math.max(280, vp.clientHeight - 48);

        if (fitMode === 'fit-width') {
            const nextScale = Math.min(1.5, Math.max(0.4, availW / pageW));
            setZoom(Math.round(nextScale * 100) / 100);
        } else if (fitMode === 'fit-page') {
            const scaleW = availW / pageW;
            const scaleH = availH / pageH;
            const nextScale = Math.min(1.5, Math.max(0.35, Math.min(scaleW, scaleH)));
            setZoom(Math.round(nextScale * 100) / 100);
        }
    }, [isOpen, fitMode, paperSize, orientation]);

    useEffect(() => {
        if (!isOpen) return;
        const raf = requestAnimationFrame(() => recalcLayout());
        window.addEventListener('resize', recalcLayout);
        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener('resize', recalcLayout);
        };
    }, [isOpen, recalcLayout, selectedTemplateId, paperSize, orientation, margins, payload]);

    const handleSelectTemplate = (tplId: PrintTemplateId) => {
        setSelectedTemplateId(tplId);
        const meta = availableTemplates.find(t => t.id === tplId);
        if (meta) {
            setPaperSize(meta.recommendedPaper);
            setOrientation(meta.recommendedOrientation);
            if (meta.recommendedPaper === '80mm') {
                setMargins('narrow');
            }
        }
        setCurrentPage(1);
    };

    const handleSelectPrinter = (profileId: string) => {
        setSelectedPrinterId(profileId);
        const prof = printerProfiles.find(p => p.id === profileId);
        if (prof) {
            setPaperSize(prof.defaultPaperSize);
            setOrientation(prof.defaultOrientation);
            setMargins(prof.defaultMargins);
            if (prof.defaultPaperSize === '80mm') {
                if (domain === 'invoice') setSelectedTemplateId('inv_thermal_80');
                if (domain === 'voucher') setSelectedTemplateId('vch_thermal_80');
            } else {
                if (domain === 'invoice' && selectedTemplateId === 'inv_thermal_80') {
                    setSelectedTemplateId('inv_classic_a4');
                }
                if (domain === 'voucher' && selectedTemplateId === 'vch_thermal_80') {
                    setSelectedTemplateId('vch_official_a4');
                }
            }
        }
    };

    const handlePaperSizeChange = (nextPaper: PrintPaperSize) => {
        setPaperSize(nextPaper);
        if (nextPaper === '80mm') {
            setOrientation('portrait');
            setMargins('narrow');
            if (domain === 'invoice') setSelectedTemplateId('inv_thermal_80');
            if (domain === 'voucher') setSelectedTemplateId('vch_thermal_80');
        } else {
            if (domain === 'invoice' && selectedTemplateId === 'inv_thermal_80') {
                setSelectedTemplateId(nextPaper === 'A5' ? 'inv_compact_a5' : 'inv_classic_a4');
            }
            if (domain === 'voucher' && selectedTemplateId === 'vch_thermal_80') {
                setSelectedTemplateId('vch_official_a4');
            }
        }
    };

    const scrollToPage = (targetPage: number) => {
        const clamped = Math.max(1, Math.min(totalPages, targetPage));
        setCurrentPage(clamped);
        const host = previewPagesHostRef.current;
        if (!host) return;
        const pageEls = host.querySelectorAll('[data-print-page="true"]');
        const targetEl = pageEls[clamped - 1] as HTMLElement | undefined;
        if (targetEl) {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    };

    const handleViewportScroll = () => {
        const vp = viewportRef.current;
        const host = previewPagesHostRef.current;
        if (!vp || !host) return;
        const pageEls = Array.from(host.querySelectorAll('[data-print-page="true"]')) as HTMLElement[];
        if (pageEls.length <= 1) return;
        const vpTop = vp.getBoundingClientRect().top + vp.clientHeight * 0.35;
        let closestIdx = 0;
        let minDist = Infinity;
        pageEls.forEach((p, idx) => {
            const dist = Math.abs(p.getBoundingClientRect().top - vpTop);
            if (dist < minDist) {
                minDist = dist;
                closestIdx = idx;
            }
        });
        setCurrentPage(closestIdx + 1);
    };

    const handleExecutePrint = useCallback(async () => {
        if (!payload || isPrinting) return;
        setStatusFeedback(null);

        const perm = checkPrintPermission(domain, payload.docKey);
        if (!perm.allowed) {
            setStatusFeedback({
                type: 'error',
                text: perm.reason || 'غير مصرح لك بطباعة هذا المستند.',
            });
            return;
        }

        const activePrinter = printerProfiles.find(p => p.id === selectedPrinterId);
        setIsPrinting(true);
        try {
            const result = await executeIsolatedPrint({
                sourceContainer: rawExportHostRef.current,
                paperSize,
                orientation,
                copies,
                documentTitle: payload.title,
            });

            if (!result.ok) {
                setStatusFeedback({
                    type: 'error',
                    text: result.error || 'تعذر تنفيذ الطباعة. يرجى التحقق من الطابعة.',
                });
                return;
            }

            recordPrintExecution({
                docKey: payload.docKey,
                docTitle: payload.title,
                domain,
                actionType: 'print',
                templateId: selectedTemplateId,
                printerName: activePrinter?.name || 'الطابعة الافتراضية',
                copies,
                user: perm.user,
            });

            const renderedPageCount = Math.max(
                1,
                rawExportHostRef.current?.querySelectorAll('[data-print-page="true"]').length || totalPages
            );

            setStatusFeedback({
                type: 'success',
                text: `تم إرسال المستند (${toArabicDigits(renderedPageCount)} صفحة × ${toArabicDigits(copies)} نسخة) إلى نافذة الطباعة بدون أي تعديل على البيانات المحاسبية.`,
            });
        } finally {
            setIsPrinting(false);
        }
    }, [
        payload,
        isPrinting,
        domain,
        printerProfiles,
        selectedPrinterId,
        paperSize,
        orientation,
        copies,
        selectedTemplateId,
        totalPages,
    ]);

    executePrintRef.current = handleExecutePrint;

    const handleExportPdf = async () => {
        if (!payload || isExportingPdf) return;
        setStatusFeedback(null);

        const perm = checkPrintPermission(domain, payload.docKey);
        if (!perm.allowed) {
            setStatusFeedback({
                type: 'error',
                text: perm.reason || 'غير مصرح لك بتصدير هذا المستند.',
            });
            return;
        }

        const activePrinter = printerProfiles.find(p => p.id === selectedPrinterId);
        setIsExportingPdf(true);
        try {
            const res = await exportPagesToPdf({
                sourceContainer: rawExportHostRef.current,
                paperSize,
                orientation,
                filename: `${payload.docKey || payload.title}_${selectedTemplateId}`,
            });

            if (!res.ok) {
                setStatusFeedback({
                    type: 'error',
                    text: res.error || 'تعذر تصدير ملف PDF.',
                });
                return;
            }

            recordPrintExecution({
                docKey: payload.docKey,
                docTitle: payload.title,
                domain,
                actionType: 'pdf',
                templateId: selectedTemplateId,
                printerName: activePrinter?.name || 'تصدير PDF مباشر',
                copies: 1,
                user: perm.user,
            });

            setStatusFeedback({
                type: 'success',
                text: 'تم تصدير وتنزيل ملف PDF بنجاح بنفس تخطيط المعاينة.',
            });
        } finally {
            setIsExportingPdf(false);
        }
    };

    // Optional instant direct print trigger if caller requested autoExecutePrintOnOpen
    // Uses executePrintRef so recalcLayout page-count updates never cancel the timer mid-flight.
    useEffect(() => {
        if (isOpen && payload && autoExecutePrintOnOpen && !autoTriggeredRef.current) {
            autoTriggeredRef.current = true;
            const timer = setTimeout(() => {
                void executePrintRef.current?.();
            }, 260);
            return () => clearTimeout(timer);
        }
    }, [isOpen, payload?.docKey, autoExecutePrintOnOpen]);

    if (!isOpen || !payload) return null;

    const { widthMm, heightMm } = getEffectivePageDimensionsMm(paperSize, orientation);
    const pageWpx = mmToPx(widthMm);
    const pageHpx = mmToPx(heightMm);

    // Split raw pages for zoomable visual wrappers vs unscaled export host
    const zoomPct = Math.round(zoom * 100);

    return (
        <div
            className="fixed inset-0 z-[70] bg-gray-950/90 backdrop-blur-sm flex flex-col text-gray-100"
            dir="rtl"
            role="dialog"
            aria-modal="true"
            aria-label={`معاينة الطباعة - ${payload.title}`}
        >
            {/* Top Studio Header Bar */}
            <header className="bg-gray-900 border-b border-gray-800 px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3 flex-wrap">
                    <button
                        type="button"
                        onClick={onClose}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-xs font-semibold text-gray-200 transition-colors"
                    >
                        <XMarkIcon className="w-4 h-4" />
                        رجوع للشاشة السابقة
                    </button>
                    <div>
                        <div className="flex items-center gap-2 flex-wrap">
                            <h2 className="text-sm sm:text-base font-bold text-white">
                                معاينة الطباعة — {payload.title}
                            </h2>
                            {isReprint && (
                                <span className="px-2 py-0.5 rounded bg-amber-950/70 border border-amber-500/40 text-amber-300 text-[11px] font-semibold">
                                    إعادة طباعة (سابقاً: {formatArabicNumber(printHistory?.printCount || 0)} مرة)
                                </span>
                            )}
                        </div>
                        <p className="text-[11px] text-gray-400">
                            المعاينة مطابقة للشكل النهائي عند الطباعة والتصدير · القيم المالية ثابتة لا تتغير بتغيير النموذج
                        </p>
                    </div>
                </div>

                {/* Zoom, Fit & Pagination Controls */}
                <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-center bg-gray-800 border border-gray-700 rounded-lg p-0.5 text-xs">
                        <button
                            type="button"
                            onClick={() => scrollToPage(currentPage - 1)}
                            disabled={currentPage <= 1}
                            className="px-2.5 py-1 rounded hover:bg-gray-700 disabled:opacity-40 font-semibold"
                            title="الصفحة السابقة"
                        >
                            السابقة
                        </button>
                        <span className="px-2.5 text-gray-300 tabular-nums whitespace-nowrap">
                            صفحة {formatArabicNumber(currentPage)} من {formatArabicNumber(totalPages)}
                        </span>
                        <button
                            type="button"
                            onClick={() => scrollToPage(currentPage + 1)}
                            disabled={currentPage >= totalPages}
                            className="px-2.5 py-1 rounded hover:bg-gray-700 disabled:opacity-40 font-semibold"
                            title="الصفحة التالية"
                        >
                            التالية
                        </button>
                    </div>

                    <div className="inline-flex items-center bg-gray-800 border border-gray-700 rounded-lg p-0.5 text-xs">
                        <button
                            type="button"
                            onClick={() => {
                                setFitMode('manual');
                                setZoom(z => Math.max(0.4, Math.round((z - 0.15) * 100) / 100));
                            }}
                            className="px-2.5 py-1 rounded hover:bg-gray-700 font-bold"
                            title="تصغير"
                        >
                            −
                        </button>
                        <span className="px-2 tabular-nums text-gray-200 min-w-[52px] text-center">
                            {formatArabicPercent(zoomPct, 0)}
                        </span>
                        <button
                            type="button"
                            onClick={() => {
                                setFitMode('manual');
                                setZoom(z => Math.min(2, Math.round((z + 0.15) * 100) / 100));
                            }}
                            className="px-2.5 py-1 rounded hover:bg-gray-700 font-bold"
                            title="تكبير"
                        >
                            +
                        </button>
                    </div>

                    <div className="inline-flex items-center bg-gray-800 border border-gray-700 rounded-lg p-0.5 text-xs">
                        <button
                            type="button"
                            onClick={() => setFitMode('fit-width')}
                            className={`px-2.5 py-1 rounded transition-colors ${
                                fitMode === 'fit-width' ? 'bg-indigo-600 text-white' : 'text-gray-300 hover:bg-gray-700'
                            }`}
                        >
                            بعرض الشاشة
                        </button>
                        <button
                            type="button"
                            onClick={() => setFitMode('fit-page')}
                            className={`px-2.5 py-1 rounded transition-colors ${
                                fitMode === 'fit-page' ? 'bg-indigo-600 text-white' : 'text-gray-300 hover:bg-gray-700'
                            }`}
                        >
                            الصفحة كاملة
                        </button>
                    </div>

                    <button
                        type="button"
                        onClick={handleExportPdf}
                        disabled={isExportingPdf}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        {isExportingPdf ? 'جاري التصدير...' : 'تصدير PDF'}
                    </button>
                    <button
                        type="button"
                        onClick={handleExecutePrint}
                        disabled={isPrinting}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                    >
                        <PrinterIcon className="w-4 h-4" />
                        {isPrinting ? 'جاري التجهيز...' : 'تنفيذ الطباعة'}
                    </button>
                </div>
            </header>

            {statusFeedback && (
                <div
                    className={`px-4 py-2.5 text-xs border-b flex items-center justify-between gap-3 ${
                        statusFeedback.type === 'error'
                            ? 'bg-red-950/70 border-red-500/40 text-red-200'
                            : 'bg-emerald-950/60 border-emerald-500/40 text-emerald-200'
                    }`}
                >
                    <div className="flex items-center gap-2">
                        <CheckCircleIcon className="w-4 h-4 shrink-0" />
                        <span>{statusFeedback.text}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setStatusFeedback(null)}
                        className="text-gray-300 hover:text-white"
                    >
                        ✕
                    </button>
                </div>
            )}

            {/* Body: Settings Sidebar + Live Scaled Preview Area */}
            <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
                {/* Print Controls Sidebar */}
                <aside className="w-full lg:w-80 bg-gray-900 border-b lg:border-b-0 lg:border-l border-gray-800 p-4 overflow-y-auto space-y-4 shrink-0">
                    <div>
                        <label className="block text-xs font-semibold text-gray-300 mb-1.5">
                            نموذج / قالب الطباعة
                        </label>
                        <select
                            value={selectedTemplateId}
                            onChange={e => handleSelectTemplate(e.target.value as PrintTemplateId)}
                            className="w-full bg-gray-800 text-white text-xs px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        >
                            {availableTemplates.map(tpl => (
                                <option key={tpl.id} value={tpl.id}>
                                    {tpl.label}
                                </option>
                            ))}
                        </select>
                        <p className="text-[11px] text-gray-400 mt-1.5 leading-relaxed">
                            {availableTemplates.find(t => t.id === selectedTemplateId)?.description}
                        </p>
                    </div>

                    <div>
                        <label className="block text-xs font-semibold text-gray-300 mb-1.5">
                            ملف الطابعة / وجهة الإخراج
                        </label>
                        <select
                            value={selectedPrinterId}
                            onChange={e => handleSelectPrinter(e.target.value)}
                            className="w-full bg-gray-800 text-white text-xs px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        >
                            {printerProfiles.map(prof => (
                                <option key={prof.id} value={prof.id}>
                                    {prof.name}
                                </option>
                            ))}
                        </select>
                        <p className="text-[11px] text-gray-400 mt-1 leading-relaxed">
                            {printerProfiles.find(p => p.id === selectedPrinterId)?.description}
                        </p>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-xs font-semibold text-gray-300 mb-1.5">حجم الورق</label>
                            <select
                                value={paperSize}
                                onChange={e => handlePaperSizeChange(e.target.value as PrintPaperSize)}
                                className="w-full bg-gray-800 text-white text-xs px-2.5 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {(Object.keys(PAPER_DIMENSIONS_MM) as PrintPaperSize[]).map(sz => (
                                    <option key={sz} value={sz}>
                                        {PAPER_DIMENSIONS_MM[sz].label}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div>
                            <label className="block text-xs font-semibold text-gray-300 mb-1.5">الاتجاه</label>
                            <select
                                value={orientation}
                                disabled={paperSize === '80mm'}
                                onChange={e => setOrientation(e.target.value as PrintOrientation)}
                                className="w-full bg-gray-800 disabled:opacity-50 text-white text-xs px-2.5 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                <option value="portrait">عمودي (Portrait)</option>
                                <option value="landscape">أفقي (Landscape)</option>
                            </select>
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-xs font-semibold text-gray-300 mb-1.5">الهوامش</label>
                            <select
                                value={margins}
                                onChange={e => setMargins(e.target.value as PrintMarginsPreset)}
                                className="w-full bg-gray-800 text-white text-xs px-2.5 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {(Object.keys(MARGIN_PRESETS_MM) as PrintMarginsPreset[]).map(m => (
                                    <option key={m} value={m}>
                                        {MARGIN_PRESETS_MM[m].label}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div>
                            <label className="block text-xs font-semibold text-gray-300 mb-1.5">عدد النسخ</label>
                            <ArabicNumberInput
                                allowDecimal={false}
                                min={1}
                                max={50}
                                value={copies}
                                onValueChange={v => setCopies(Math.max(1, Math.min(50, Math.round(v || 1))))}
                                className="w-full bg-gray-800 text-white text-xs px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="p-3 rounded-lg bg-gray-800/70 border border-gray-700/70 text-[11px] text-gray-300 space-y-1.5">
                        <p className="font-semibold text-indigo-300">حول اختيار طابعات Windows:</p>
                        <p className="text-gray-400 leading-relaxed">
                            عند الضغط على «تنفيذ الطباعة» سيتم فتح مربع حوار النظام لاختيار أي طابعة محلية أو شبكية مثبتة على Windows أو طابعة Microsoft Print to PDF مع الحفاظ التام على إعدادات المقاس والهوامش.
                        </p>
                    </div>
                </aside>

                {/* Scrollable Centered Paper Viewport */}
                <main
                    ref={viewportRef}
                    onScroll={handleViewportScroll}
                    className="flex-1 overflow-auto bg-gray-800/95 p-6 flex flex-col items-center gap-6"
                >
                    <div
                        ref={previewPagesHostRef}
                        className="flex flex-col items-center gap-6"
                    >
                        <ScaledPageWrapperGroup
                            pageWidthPx={pageWpx}
                            pageHeightPx={pageHpx}
                            zoom={zoom}
                            isThermal={paperSize === '80mm'}
                        >
                            <PrintableDocumentPages
                                payload={payload}
                                templateId={selectedTemplateId}
                                paperSize={paperSize}
                                orientation={orientation}
                                margins={margins}
                                isReprint={isReprint}
                                showCompanyBanner={printDefaults.showCompanyBanner}
                                showReprintBadge={printDefaults.showReprintBadge}
                            />
                        </ScaledPageWrapperGroup>
                    </div>
                </main>
            </div>

            {/* Unscaled Native-Resolution Offscreen Source Container for Exact Printing & PDF Capture */}
            <div
                ref={rawExportHostRef}
                aria-hidden="true"
                style={{
                    position: 'fixed',
                    left: '-30000px',
                    right: 'auto',
                    top: 0,
                    width: 'max-content',
                    opacity: 1,
                    pointerEvents: 'none',
                    background: '#ffffff',
                }}
            >
                <PrintableDocumentPages
                    payload={payload}
                    templateId={selectedTemplateId}
                    paperSize={paperSize}
                    orientation={orientation}
                    margins={margins}
                    isReprint={isReprint}
                    showCompanyBanner={printDefaults.showCompanyBanner}
                    showReprintBadge={printDefaults.showReprintBadge}
                />
            </div>
        </div>
    );
};

/**
 * Applies proportional visual scaling around each PageSheet so scrollbars and
 * page-by-page navigation remain crisp at any zoom factor (40% - 200%).
 */
const ScaledPageWrapperGroup: React.FC<{
    pageWidthPx: number;
    pageHeightPx: number;
    zoom: number;
    isThermal: boolean;
    children: React.ReactNode;
}> = ({ pageWidthPx, zoom, isThermal, children }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [measuredHeights, setMeasuredHeights] = useState<number[]>([]);

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const measure = () => {
            const pages = Array.from(el.querySelectorAll('[data-print-page="true"]')) as HTMLElement[];
            setMeasuredHeights(pages.map(p => p.offsetHeight));
        };
        const raf = requestAnimationFrame(measure);
        return () => cancelAnimationFrame(raf);
    }, [children, zoom, pageWidthPx, isThermal]);

    // If Zoom == 1, render cleanly without extra wrapper offset
    const scaledWidth = Math.round(pageWidthPx * zoom);

    const totalGap = Math.max(0, measuredHeights.length - 1) * 24;
    const totalUnscaledHeight = measuredHeights.reduce((s, h) => s + h, 0) + totalGap;

    return (
        <div
            ref={containerRef}
            data-preview-page-wrapper="true"
            style={{
                width: `${scaledWidth}px`,
                minHeight:
                    measuredHeights.length > 0
                        ? `${Math.round(totalUnscaledHeight * zoom)}px`
                        : undefined,
                position: 'relative',
            }}
        >
            <div
                style={{
                    width: `${pageWidthPx}px`,
                    transform: `scale(${zoom})`,
                    transformOrigin: 'top right',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '24px',
                }}
            >
                {children}
            </div>
        </div>
    );
};

export default PrintPreviewModal;

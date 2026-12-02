import React, { useEffect, useId } from 'react';
import { XMarkIcon } from '../icons/Icons.tsx';

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl';

interface ModalProps {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    subtitle?: string;
    children: React.ReactNode;
    footer?: React.ReactNode;
    headerActions?: React.ReactNode;
    size?: ModalSize;
    closeOnBackdrop?: boolean;
    fullscreen?: boolean;
}

const sizeClasses: Record<ModalSize, string> = {
    sm: 'max-w-md',
    md: 'max-w-2xl',
    lg: 'max-w-4xl',
    xl: 'max-w-6xl',
    '2xl': 'max-w-7xl',
};

const Modal: React.FC<ModalProps> = ({
    isOpen,
    onClose,
    title,
    subtitle,
    children,
    footer,
    headerActions,
    size = 'md',
    closeOnBackdrop = true,
    fullscreen = false,
}) => {
    const titleId = useId();

    useEffect(() => {
        if (!isOpen) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onClose();
            }
        };

        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        window.addEventListener('keydown', handleKeyDown);

        return () => {
            document.body.style.overflow = previousOverflow;
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    return (
        <div
            className={`fixed inset-0 bg-black/75 z-50 flex justify-center items-center backdrop-blur-sm transition-opacity duration-150 ${
                fullscreen ? 'p-0' : 'p-4'
            }`}
            onClick={closeOnBackdrop ? onClose : undefined}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
        >
            <div
                className={`bg-gray-800 shadow-2xl flex flex-col border border-gray-700/80 overflow-hidden ${
                    fullscreen
                        ? 'w-screen h-screen max-w-none max-h-none rounded-none border-0'
                        : `w-full rounded-xl ${sizeClasses[size]} max-h-[92vh]`
                }`}
                onClick={e => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex justify-between items-start gap-4 px-6 py-4 border-b border-gray-700/80 bg-gray-900/40 shrink-0">
                    <div className="min-w-0">
                        <h3 id={titleId} className="text-lg font-bold text-white leading-snug">
                            {title}
                        </h3>
                        {subtitle && (
                            <p className="text-xs text-gray-400 mt-1">{subtitle}</p>
                        )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                        {headerActions}
                        <button
                            type="button"
                            onClick={onClose}
                            className="text-gray-400 hover:text-white hover:bg-gray-700/80 rounded-lg p-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 shrink-0"
                            aria-label="إغلاق النافذة"
                        >
                            <XMarkIcon className="w-5 h-5" />
                        </button>
                    </div>
                </div>

                {/* Body */}
                <div className="p-6 overflow-y-auto flex-1">
                    {children}
                </div>

                {/* Optional Sticky Footer */}
                {footer && (
                    <div className="px-6 py-4 border-t border-gray-700/80 bg-gray-900/40 shrink-0">
                        {footer}
                    </div>
                )}
            </div>
        </div>
    );
};

interface ConfirmModalProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void;
    title: string;
    message: string;
    details?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    variant?: 'danger' | 'primary';
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
    isOpen,
    onClose,
    onConfirm,
    title,
    message,
    details,
    confirmLabel = 'تأكيد',
    cancelLabel = 'إلغاء',
    variant = 'danger',
}) => {
    return (
        <Modal isOpen={isOpen} onClose={onClose} title={title} size="sm">
            <div className="space-y-4">
                <p className="text-sm text-gray-200 leading-relaxed">{message}</p>
                {details && (
                    <div className="p-3 rounded-lg bg-gray-900/60 border border-gray-700/80 text-xs text-gray-400 leading-relaxed">
                        {details}
                    </div>
                )}
                <div className="flex justify-end gap-3 pt-4 border-t border-gray-700/80">
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium transition-colors"
                    >
                        {cancelLabel}
                    </button>
                    <button
                        type="button"
                        onClick={onConfirm}
                        className={`px-5 py-2 rounded-lg text-white text-sm font-semibold transition-colors ${
                            variant === 'danger'
                                ? 'bg-red-600 hover:bg-red-700'
                                : 'bg-indigo-600 hover:bg-indigo-700'
                        }`}
                    >
                        {confirmLabel}
                    </button>
                </div>
            </div>
        </Modal>
    );
};

export default Modal;
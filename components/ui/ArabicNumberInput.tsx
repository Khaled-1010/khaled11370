import React, { useEffect, useRef, useState } from 'react';
import {
    normalizeNumericBounds,
    parseArabicNumber,
    sanitizeWesternNumericDraft,
    toArabicDigits,
} from '../../utils/arabicNumbers.ts';

export interface ArabicNumberInputProps {
    value: number | string;
    onValueChange?: (num: number) => void;
    onTextChange?: (westernNormalized: string) => void;
    min?: number;
    max?: number;
    step?: number;
    allowDecimal?: boolean;
    allowNegative?: boolean;
    allowEmpty?: boolean;
    selectOnFocus?: boolean;
    id?: string;
    name?: string;
    placeholder?: string;
    disabled?: boolean;
    required?: boolean;
    readOnly?: boolean;
    className?: string;
    'aria-label'?: string;
    onFocus?: (e: React.FocusEvent<HTMLInputElement>) => void;
    onBlur?: (e: React.FocusEvent<HTMLInputElement>) => void;
    onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}

const ArabicNumberInput: React.FC<ArabicNumberInputProps> = ({
    value,
    onValueChange,
    onTextChange,
    min,
    max,
    step = 1,
    allowDecimal = true,
    allowNegative = false,
    allowEmpty = false,
    selectOnFocus = true,
    id,
    name,
    placeholder,
    disabled = false,
    required = false,
    readOnly = false,
    className = '',
    'aria-label': ariaLabel,
    onFocus,
    onBlur,
    onKeyDown,
}) => {
    const normalizeExternal = (val: number | string): string => {
        if (val === '' || val === null || val === undefined) return '';
        if (typeof val === 'number') {
            if (!Number.isFinite(val)) return '';
            return allowDecimal ? String(val) : String(Math.round(val));
        }
        return sanitizeWesternNumericDraft(String(val), { allowDecimal, allowNegative });
    };

    const [draftWestern, setDraftWestern] = useState<string>(() => normalizeExternal(value));
    const inputRef = useRef<HTMLInputElement | null>(null);
    const isFocusedRef = useRef(false);
    const justFocusedRef = useRef(false);

    useEffect(() => {
        if (!isFocusedRef.current) {
            setDraftWestern(normalizeExternal(value));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value, allowDecimal, allowNegative]);

    const emitChange = (nextWestern: string) => {
        onTextChange?.(nextWestern);
        if (onValueChange) {
            if (nextWestern === '' || nextWestern === '-' || nextWestern === '.' || nextWestern === '-.') {
                onValueChange(min !== undefined && min > 0 && !allowEmpty ? min : 0);
            } else {
                const parsed = parseArabicNumber(nextWestern, 0);
                onValueChange(allowDecimal ? parsed : Math.round(parsed));
            }
        }
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const raw = e.target.value;
        const selStart = e.target.selectionStart ?? raw.length;
        const sanitizedPrefix = sanitizeWesternNumericDraft(raw.slice(0, selStart), {
            allowDecimal,
            allowNegative,
        });
        const nextWestern = sanitizeWesternNumericDraft(raw, {
            allowDecimal,
            allowNegative,
        });
        const nextCaret = Math.min(sanitizedPrefix.length, nextWestern.length);

        setDraftWestern(nextWestern);
        emitChange(nextWestern);

        requestAnimationFrame(() => {
            if (inputRef.current && isFocusedRef.current) {
                try {
                    inputRef.current.setSelectionRange(nextCaret, nextCaret);
                } catch {
                    // Ignore selection errors on unsupported input states
                }
            }
        });
    };

    const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
        isFocusedRef.current = true;
        if (selectOnFocus && !readOnly && !disabled) {
            justFocusedRef.current = true;
            const el = e.currentTarget;
            requestAnimationFrame(() => {
                if (document.activeElement === el) {
                    el.select();
                }
            });
        }
        onFocus?.(e);
    };

    const handleMouseUp = (e: React.MouseEvent<HTMLInputElement>) => {
        if (justFocusedRef.current) {
            justFocusedRef.current = false;
            e.preventDefault();
        }
    };

    const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
        isFocusedRef.current = false;
        justFocusedRef.current = false;

        const trimmed = draftWestern.trim();
        const isIncomplete =
            trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.';

        if (isIncomplete) {
            if (allowEmpty) {
                setDraftWestern('');
                onTextChange?.('');
                onValueChange?.(0);
            } else {
                const fallback = normalizeNumericBounds(min !== undefined && min > 0 ? min : 0, {
                    min,
                    max,
                    allowDecimal,
                });
                const fallbackStr = String(fallback);
                setDraftWestern(fallbackStr);
                onTextChange?.(fallbackStr);
                onValueChange?.(fallback);
            }
        } else {
            const parsed = parseArabicNumber(trimmed, min ?? 0);
            const bounded = normalizeNumericBounds(parsed, { min, max, allowDecimal });
            const nextStr = String(bounded);
            setDraftWestern(nextStr);
            onTextChange?.(nextStr);
            onValueChange?.(bounded);
        }

        onBlur?.(e);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        justFocusedRef.current = false;

        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !readOnly && !disabled) {
            e.preventDefault();
            const current = parseArabicNumber(draftWestern, min ?? 0);
            const delta = (e.key === 'ArrowUp' ? 1 : -1) * step;
            const next = normalizeNumericBounds(current + delta, { min, max, allowDecimal });
            const nextStr = String(next);
            setDraftWestern(nextStr);
            onTextChange?.(nextStr);
            onValueChange?.(next);
        }

        onKeyDown?.(e);
    };

    const displayValue = toArabicDigits(draftWestern);
    const displayPlaceholder = placeholder ? toArabicDigits(placeholder) : undefined;

    return (
        <input
            ref={inputRef}
            id={id}
            name={name}
            type="text"
            dir="rtl"
            lang="ar-EG"
            inputMode={allowDecimal ? 'decimal' : 'numeric'}
            autoComplete="off"
            value={displayValue}
            placeholder={displayPlaceholder}
            disabled={disabled}
            required={required}
            readOnly={readOnly}
            aria-label={ariaLabel}
            onChange={handleChange}
            onFocus={handleFocus}
            onMouseUp={handleMouseUp}
            onBlur={handleBlur}
            onKeyDown={handleKeyDown}
            className={`text-right tabular-nums ${className}`}
        />
    );
};

export default ArabicNumberInput;

import React from 'react';

interface ErrorBoundaryProps {
    children: React.ReactNode;
}

interface ErrorBoundaryState {
    hasError: boolean;
    message?: string;
}

/**
 * Last line of defence for the React tree. Without it a render-time exception
 * leaves the user with a blank screen and no way to recover.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
    declare props: Readonly<ErrorBoundaryProps>;
    state: ErrorBoundaryState = { hasError: false };

    static getDerivedStateFromError(error: Error): ErrorBoundaryState {
        return { hasError: true, message: error?.message };
    }

    componentDidCatch(error: Error, info: React.ErrorInfo): void {
        console.error('Unhandled UI error:', error, info.componentStack);
        try {
            window.dispatchEvent(
                new CustomEvent('erp:ui-error', {
                    detail: { message: error?.message || 'unknown' },
                })
            );
        } catch {
            // Non-browser environment: nothing else to do.
        }
    }

    private handleReload = (): void => {
        window.location.reload();
    };

    render(): React.ReactNode {
        if (!this.state.hasError) return this.props.children;

        return (
            <div className="min-h-screen bg-gray-900 text-gray-200 flex items-center justify-center p-6" dir="rtl">
                <div className="w-full max-w-xl rounded-2xl border border-gray-700 bg-gray-800/80 p-8 text-center shadow-2xl">
                    <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-red-500/15 text-2xl text-red-400">
                        !
                    </div>
                    <h1 className="text-xl font-bold text-white">حدث خطأ غير متوقع في الواجهة</h1>
                    <p className="mt-3 text-sm leading-7 text-gray-400">
                        تم إيقاف عرض هذه الشاشة لحماية البيانات. أعد تحميل التطبيق للمتابعة، وإذا تكرر الخطأ
                        فأبلغ مدير النظام مع الخطوات التي سبقته.
                    </p>
                    {this.state.message ? (
                        <p className="mt-4 break-words rounded-lg bg-gray-900/70 px-3 py-2 text-xs text-gray-500">
                            {this.state.message}
                        </p>
                    ) : null}
                    <button
                        type="button"
                        onClick={this.handleReload}
                        className="mt-6 inline-flex items-center justify-center rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700"
                    >
                        إعادة تحميل التطبيق
                    </button>
                </div>
            </div>
        );
    }
}

export default ErrorBoundary;

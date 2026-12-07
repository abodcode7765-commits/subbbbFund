import React, { useEffect, useState } from 'react';
import { useGlobalLoading } from '../contexts/GlobalLoadingContext';

export function GlobalLoadingOverlay() {
  const { isLoading, progress, hasCompletedInitialLoad } = useGlobalLoading();
  const [showContent, setShowContent] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    if (isLoading) {
      timer = setTimeout(() => setShowContent(true), 100);
    } else {
      setShowContent(false);
    }
    return () => clearTimeout(timer);
  }, [isLoading]);

  if (hasCompletedInitialLoad) return null;
  if (!showContent) return null;

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-[#123B70]/40 backdrop-blur-sm animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="جاري تحميل البيانات"
    >
      <div className="w-full max-w-sm sm:max-w-md bg-white rounded-2xl border border-slate-200/80 shadow-[0_25px_50px_-12px_rgba(18,59,112,0.25)] animate-slide-up">
        <div className="p-5 sm:p-6 space-y-4">
          <div className="text-center">
            <p className="text-sm sm:text-base font-bold text-[#172B45]">جاري تحميل بيانات الصندوق...</p>
            <p className="text-xs text-[#5A687A] mt-1">يرجى الانتظار لحظات</p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#4A5568]">التقدم</span>
              <span className="text-[#2878C8] font-bold tabular-nums">{progress}%</span>
            </div>
            <div className="h-2.5 w-full bg-[#EAF3FC] rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-l from-[#2878C8] to-[#123B70] rounded-full transition-all duration-300 ease-out"
                style={{ width: `${progress}%` }}
                role="progressbar"
                aria-valuenow={progress}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`تقدم التحميل: ${progress}%`}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}